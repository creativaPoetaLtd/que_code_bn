import { Op } from "sequelize";
import { Application } from "express";
import database_models, { sequelizeConnection } from "../database/config/db.config";
import { notifyPaymentRequestExpired, notifyPaymentRequestExpiring } from "./notificationHelpers";
import { findOrCreateDMChat } from "../services/chatService";
import { postMoneyChatMessage } from "../services/moneyChatMessageService";

/** A pending request this old can no longer be paid; the expiry job marks it "expired". */
export const PAYMENT_REQUEST_TTL_DAYS = 30;

/** The requester can nudge the payer at most this often. */
export const PAYMENT_REQUEST_REMIND_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const paymentRequestExpiryCutoff = (now = new Date()) =>
  new Date(now.getTime() - PAYMENT_REQUEST_TTL_DAYS * 24 * 60 * 60 * 1000);

/** True for a still-pending request that is past its expiry, even before the job has run. */
export const isPaymentRequestExpired = (request: { status: string; createdAt?: Date }) =>
  request.status === "pending" &&
  !!request.createdAt &&
  new Date(request.createdAt) < paymentRequestExpiryCutoff();

/**
 * Mirrors a request's new state onto its money-request card in a chat (if it was sent in
 * one), so the chat shows the same status after a reload. Best effort: a failure here never
 * fails the action.
 */
export const updateRequestChatCard = async (
  chatId: string | undefined | null,
  requestId: string,
  patch: Record<string, unknown>,
) => {
  try {
    // Acting from the Requests page there is no chatId; find the card by its request id.
    const messages = await (database_models.ChatMessage as any).findAll({
      where: chatId
        ? { chatId, messageType: "money" }
        : { messageType: "money", content: { [Op.like]: `%${requestId}%` } },
    });
    for (const message of messages) {
      try {
        const parsed = JSON.parse(message.content);
        if (parsed?.type === "money_request" && parsed?.requestId === requestId) {
          // Every card for this ask: the original and any reminder cards.
          await message.update({ content: JSON.stringify({ ...parsed, ...patch }) });
        }
      } catch {
        // Not a JSON card.
      }
    }
  } catch (error) {
    console.error("Failed to update money-request chat card:", error);
  }
};

interface ExpiredRequestRow {
  id: string;
  senderId: string;
  recipientId: string;
  amount: string;
  currency: string;
}

/**
 * Marks every pending request past its expiry as expired, then for each one updates its
 * chat card, tells both people's open screens, and notifies the requester.
 * UPDATE ... RETURNING hands each row to exactly one caller, so overlapping runs (the hourly
 * job, a list request, several instances) never double-notify. Returns how many expired.
 */
export const expireStalePaymentRequests = async (app?: Application): Promise<number> => {
  const [rows] = (await sequelizeConnection.query(
    `UPDATE "PaymentRequests" SET status = 'expired', "updatedAt" = now()
      WHERE status = 'pending' AND "createdAt" < :cutoff
      RETURNING id, "senderId", "recipientId", amount, currency`,
    { replacements: { cutoff: paymentRequestExpiryCutoff() } },
  )) as [ExpiredRequestRow[], unknown];

  for (const row of rows) {
    try {
      await updateRequestChatCard(null, row.id, { status: "expired" });

      const io = app?.get("io");
      if (io) {
        const eventData = { requestId: row.id, status: "expired" };
        io.to(`user_${row.senderId}`).emit("payment_request_updated", eventData);
        io.to(`user_${row.recipientId}`).emit("payment_request_updated", eventData);
      }

      if (app) {
        const payer = await database_models.User.findByPk(row.recipientId, { attributes: ["firstName", "lastName"] });
        const payerName = payer ? `${payer.firstName} ${payer.lastName}` : "they";
        await notifyPaymentRequestExpired(app, row.senderId, row.id, Number(row.amount), row.currency || "RWF", payerName);
      }
    } catch (error) {
      console.error(`[payment-requests] Expired ${row.id}, but its follow-ups failed:`, error);
    }
  }
  return rows.length;
};

/** How long before expiry the payer gets their last-chance warning. */
export const PAYMENT_REQUEST_EXPIRY_WARNING_MS = 24 * 60 * 60 * 1000;

interface ExpiringRequestRow extends ExpiredRequestRow {
  createdAt: Date;
}

/**
 * Warns payers about pending requests that expire within a day: "Aline's request for
 * RWF 25,000 expires tomorrow". Claims each row by setting expiryWarningSentAt in the same
 * UPDATE, so every request is warned exactly once. Returns how many were warned.
 */
export const warnSoonExpiringPaymentRequests = async (app: Application): Promise<number> => {
  const now = new Date();
  const cutoff = paymentRequestExpiryCutoff(now);
  const warnFrom = new Date(cutoff.getTime() + PAYMENT_REQUEST_EXPIRY_WARNING_MS);
  const [rows] = (await sequelizeConnection.query(
    `UPDATE "PaymentRequests" SET "expiryWarningSentAt" = now()
      WHERE status = 'pending' AND "expiryWarningSentAt" IS NULL
        AND "createdAt" >= :cutoff AND "createdAt" < :warnFrom
      RETURNING id, "senderId", "recipientId", amount, currency, "createdAt"`,
    { replacements: { cutoff, warnFrom } },
  )) as [ExpiringRequestRow[], unknown];

  for (const row of rows) {
    try {
      const expiresAt = new Date(row.createdAt).getTime() + PAYMENT_REQUEST_TTL_DAYS * 24 * 60 * 60 * 1000;
      const hoursLeft = Math.max(1, Math.round((expiresAt - now.getTime()) / 3_600_000));
      const whenLabel = hoursLeft > 12 ? "tomorrow" : `in ${hoursLeft} hour${hoursLeft === 1 ? "" : "s"}`;
      const requester = await database_models.User.findByPk(row.senderId, { attributes: ["firstName", "lastName"] });
      const requesterName = requester ? `${requester.firstName} ${requester.lastName}` : "Someone";
      await notifyPaymentRequestExpiring(app, row.recipientId, row.id, Number(row.amount), row.currency || "RWF", requesterName, whenLabel);
    } catch (error) {
      console.error(`[payment-requests] Warning for ${row.id} failed:`, error);
    }
  }
  return rows.length;
};

/**
 * Posts into the chat between the two people of a request, opening it if needed: either the
 * request's money card, or a short text message from `fromUserId` (a reminder, a thank-you,
 * a "not now" reply). Chats only exist between contacts, so for anyone else this quietly does
 * nothing; the notification still goes out. Best effort: never fails the action.
 */
export const postToRequestChat = async (
  app: Application,
  fromUserId: string,
  toUserId: string,
  message: { kind: "card"; payload: Record<string, unknown> } | { kind: "text"; text: string },
): Promise<string | null> => {
  try {
    const chat = await findOrCreateDMChat(database_models, fromUserId, toUserId);
    const io = app.get("io");
    if (message.kind === "card") {
      await postMoneyChatMessage(io, database_models, chat.id, fromUserId, message.payload);
      return chat.id;
    }
    const created = await (database_models.ChatMessage as any).create({
      chatId: chat.id,
      senderId: fromUserId,
      content: message.text,
      // Written server-side as plain text, the same route money cards take, so it reads
      // the same in secure and legacy chats.
      messageType: "text",
      isEncrypted: false,
      encryptionIv: "",
      status: "sent",
    });
    const withSender = await (database_models.ChatMessage as any).findByPk(created.id, {
      include: [{ model: database_models.User, as: "sender", attributes: ["id", "firstName", "lastName"] }],
    });
    if (io && withSender) {
      for (const userId of [fromUserId, toUserId]) io.to(`user_${userId}`).emit("new_message", withSender.toJSON());
    }
    return chat.id;
  } catch (error: any) {
    // "Users are not contacts" is expected for asks outside your contacts.
    if (!/not contacts/i.test(error?.message || "")) console.error("Posting to the request chat failed:", error);
    return null;
  }
};

export const formatRwf = (amount: number, currency = "RWF") =>
  `${currency} ${Number(amount).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
