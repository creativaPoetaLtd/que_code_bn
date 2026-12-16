import cron from "node-cron";
import { Application } from "express";
import {
  expireStalePaymentRequests,
  warnSoonExpiringPaymentRequests,
  PAYMENT_REQUEST_TTL_DAYS,
} from "../utils/paymentRequests";

const runExpiry = async (app: Application): Promise<void> => {
  try {
    const warned = await warnSoonExpiringPaymentRequests(app);
    if (warned > 0) console.log(`[payment-requests] Warned payers about ${warned} request(s) expiring within a day`);
    const expired = await expireStalePaymentRequests(app);
    if (expired > 0) console.log(`[payment-requests] Expired ${expired} request(s) older than ${PAYMENT_REQUEST_TTL_DAYS} days`);
  } catch (error) {
    console.error("[payment-requests] Expiry run failed:", error);
  }
};

/**
 * Hourly: warns payers a day before a request expires, then expires pending requests older
 * than PAYMENT_REQUEST_TTL_DAYS (chat cards, live updates, requester notified). Both steps
 * claim rows in a single UPDATE, so several instances never double-notify. The request list
 * endpoints also expire before answering, and payment paths refuse an overdue request on their
 * own, so the hourly cadence only bounds how late a notification goes out.
 */
export const initPaymentRequestJobs = (app: Application): void => {
  void runExpiry(app);
  cron.schedule("15 * * * *", () => {
    void runExpiry(app);
  });

  console.log("✅ Payment request jobs initialized (expiry warnings + expiry: hourly)");
};
