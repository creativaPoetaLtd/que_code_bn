import { PRIVATE_ACCOUNT_FIELDS } from "../utils/publicAccount";
import { Request, Response, RequestHandler } from 'express';
import { AuthenticatedRequest } from '../types/requests';
import crypto from 'crypto';
import { Op, fn, col, literal, where as sqlWhere } from 'sequelize';
import * as bcrypt from 'bcrypt';
import database_models from '../database/config/db.config';
import {
  notifyPaymentReceived,
  notifyPaymentSent,
  notifyPaymentFailed,
  notifyTransactionCompleted,
  notifyLargeTransaction,
  notifyPaymentRequestReceived,
  notifyPaymentRequestDeclined,
  notifyPaymentRequestAccepted,
  notifyPaymentRequestCancelled,
  notifyPaymentRequestReminder,
  notifyPaymentRequestThanks,
} from '../utils/notificationHelpers';
import { AuthRequest } from '../middleware/auth.unified.middleware';
import { getAvailableBalance } from '../utils/walletBalance';
import { buildBillHistoryPlan, shapeBillHistoryRow } from '../utils/billHistory';
import { creditPlatformFee, quoteOutgoing, sendTierError } from '../services/accountTier.service';
import { FeatureKey } from '../utils/accountTiers';
import {
  PAYMENT_REQUEST_REMIND_COOLDOWN_MS,
  expireStalePaymentRequests,
  isPaymentRequestExpired,
  postToRequestChat,
  formatRwf,
  updateRequestChatCard,
} from '../utils/paymentRequests';

const {
  Wallet,
  Transaction: TransactionModel,
  Category,
  WalletRestriction,
  WalletIncomingRule,
  User,
  Organization,
  Profile,
  PaymentRequest,
  Action,
  SubAction,
  Group,
  PublicContribution,
} = database_models;

// Transfer money between users and/or organizations
const transferMoney = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  const transaction = await TransactionModel.sequelize?.transaction();

  try {
    const {
      senderUserId,
      senderOrganizationId,
      senderSubActionId,
      receiverUserId,
      receiverOrganizationId,
      receiverWalletId,
      amount,
      description = "",
      categoryId,
      type = "transfer",
      applyConstraints = false, // New parameter to control constraint application
      pin, // PIN for verification
      paymentRequestId, // ID of the request being fulfilled
    } = req.body;

    // Validation - exactly one sender target and one receiver target must be provided
    const senderTargets = [
      senderUserId,
      senderOrganizationId,
      senderSubActionId,
    ].filter(Boolean).length;
    const receiverTargets = [
      receiverUserId,
      receiverOrganizationId,
      receiverWalletId,
    ].filter(Boolean).length;

    if (senderTargets !== 1 || receiverTargets !== 1 || !amount) {
      res.status(400).json({
        success: false,
        message:
          "Exactly one sender (user, organization, or sub-action), one receiver (user, organization, or wallet), and amount are required",
      });
      return;
    }

    // Cannot send to self
    if (
      (senderUserId && receiverUserId && senderUserId === receiverUserId) ||
      (senderOrganizationId &&
        receiverOrganizationId &&
        senderOrganizationId === receiverOrganizationId)
    ) {
      res.status(400).json({
        success: false,
        message: "Cannot transfer to yourself",
      });
      return;
    }

    if (amount <= 0) {
      res.status(400).json({
        success: false,
        message: "Amount must be greater than 0",
      });
      return;
    }

    // SECURITY FIX: Authenticated user must be the sender
    const authenticatedUserId = req.user.id;
    const authUser = (req as unknown as AuthRequest).user;
    const requesterOrganizationId =
      authUser?.accountType === "organization"
        ? authUser.id
        : authUser?.organizationId || null;

    // For user-to-user transfers, authenticated user must be the sender
    if (senderUserId && senderUserId !== authenticatedUserId) {
      res.status(403).json({
        success: false,
        message: "You can only send money from your own account",
      });
      return;
    }

    // For organization transfers, authenticated identity must belong to the sender organization
    if (senderOrganizationId) {
      if (!requesterOrganizationId || senderOrganizationId !== requesterOrganizationId) {
        res.status(403).json({
          success: false,
          message: "You are not authorized to send money from this organization",
        });
        return;
      }
    }

    // For sub-action transfers, authenticated identity must belong to the owning organization
    if (senderSubActionId) {
      if (!requesterOrganizationId) {
        res.status(403).json({
          success: false,
          message: "Organization context is required to send from a sub-action wallet",
        });
        return;
      }

      const subActionRecord: any = await SubAction.findByPk(senderSubActionId, {
        include: [
          {
            model: Action,
            as: "action",
            attributes: ["id", "organizationId"],
          },
        ],
      });

      if (!subActionRecord) {
        res.status(404).json({
          success: false,
          message: "Sender sub-action not found",
        });
        return;
      }

      const ownerOrganizationId = subActionRecord.action?.organizationId;
      if (!ownerOrganizationId || ownerOrganizationId !== requesterOrganizationId) {
        res.status(403).json({
          success: false,
          message: "You are not authorized to send money from this sub-action wallet",
        });
        return;
      }
    }

    // PIN check for authenticated user senders (organizations don't require PIN)
    if (senderUserId) {
      const authenticatedUser = await User.findByPk(authenticatedUserId);
      if (!authenticatedUser) {
        res.status(404).json({
          success: false,
          message: "Authenticated user not found",
        });
        return;
      }

      if (!authenticatedUser.hasPinSet) {
        res.status(403).json({
          success: false,
          message:
            "PIN not set up. Please set up your transaction PIN before making transfers.",
          requiresPinSetup: true,
        });
        return;
      }
    }

    // PIN verification for authenticated user senders
    if (senderUserId) {
      if (!pin) {
        res.status(400).json({
          success: false,
          message: "PIN is required for transactions",
        });
        return;
      }

      // Validate PIN format
      if (!/^\d{4}$/.test(pin)) {
        res.status(400).json({
          success: false,
          message: "PIN must be exactly 4 digits",
        });
        return;
      }

      // Get the authenticated user (we already verified they exist and have PIN set)
      const authenticatedUser = await User.findByPk(authenticatedUserId);

      // Check if user is currently locked out
      if (
        authenticatedUser!.pinLockedUntil &&
        authenticatedUser!.pinLockedUntil > new Date()
      ) {
        const remainingTime = Math.ceil(
          (authenticatedUser!.pinLockedUntil.getTime() - Date.now()) / 60000,
        );
        res.status(429).json({
          success: false,
          message: `PIN is temporarily locked. Try again in ${remainingTime} minutes.`,
          lockedUntil: authenticatedUser!.pinLockedUntil,
          remainingMinutes: remainingTime,
        });
        return;
      }

      // Verify PIN for authenticated user
      const isValidPin = await bcrypt.compare(
        pin,
        authenticatedUser!.transactionPin!,
      );

      if (!isValidPin) {
        // Failed verification - increment attempts
        const newAttempts = (authenticatedUser!.pinAttempts || 0) + 1;
        const maxAttempts = 3;
        const lockoutMinutes = 15;

        let updateData: any = { pinAttempts: newAttempts };

        // Check if max attempts reached
        if (newAttempts >= maxAttempts) {
          const lockedUntil = new Date(Date.now() + lockoutMinutes * 60000);
          updateData.pinLockedUntil = lockedUntil;

          await authenticatedUser!.update(updateData);

          // Send account blocked email notification
          try {
            const sendEmailFn = require("../helpers/email").default;
            await sendEmailFn({
              to: authenticatedUser!.email,
              subject: "Account Locked - PIN Reset Required",
              type: "account_blocked",
              data: {
                name: authenticatedUser!.firstName,
                lockoutMinutes: lockoutMinutes.toString(),
                resetUrl: `${process.env.FRONTEND_URL || "http://localhost:3000"}/settings/security?tab=pin-reset`,
              },
            });
          } catch (emailError) {
            console.error("Failed to send account blocked email:", emailError);
          }

          res.status(429).json({
            success: false,
            message: `Account locked due to too many failed PIN attempts. Please reset your PIN to regain access.`,
            attemptsRemaining: 0,
            lockedUntil: lockedUntil,
            remainingMinutes: lockoutMinutes,
          });
        } else {
          await authenticatedUser!.update(updateData);

          const attemptsRemaining = maxAttempts - newAttempts;
          res.status(400).json({
            success: false,
            message: `Invalid PIN. ${attemptsRemaining} attempts remaining.`,
            attemptsRemaining: attemptsRemaining,
          });
        }
        return;
      } else {
        // Successful verification - reset attempts and clear lockout
        await authenticatedUser!.update({
          pinAttempts: 0,
          pinLockedUntil: null,
        });
      }
    }

    // Check for duplicate transactions in the last 30 seconds
    const now = new Date();
    const thirtySecondsAgo = new Date(now.getTime() - 30000);

    // Build wallet search conditions for sender and receiver
    const senderWhere = senderUserId
      ? { userId: senderUserId, isActive: true }
      : senderOrganizationId
        ? { organizationId: senderOrganizationId, isActive: true }
        : { subActionId: senderSubActionId, isActive: true };

    const receiverWhere = receiverUserId
      ? { userId: receiverUserId, isActive: true }
      : receiverOrganizationId
        ? { organizationId: receiverOrganizationId, isActive: true }
        : { id: receiverWalletId, isActive: true };

    // First find the wallets to get their IDs
    const [checkSenderWallet, checkReceiverWallet] = await Promise.all([
      Wallet.findOne({ where: senderWhere }),
      Wallet.findOne({ where: receiverWhere }),
    ]);

    if (checkSenderWallet && checkReceiverWallet) {
      const recentTransaction = await TransactionModel.findOne({
        where: {
          senderWalletId: checkSenderWallet.id,
          receiverWalletId: checkReceiverWallet.id,
          amount: parseFloat(amount),
          createdAt: {
            [Op.gte]: thirtySecondsAgo,
          },
          status: "completed",
        },
        order: [["createdAt", "DESC"]],
      });

      if (recentTransaction) {
        await transaction?.rollback();
        res.status(400).json({
          success: false,
          message:
            "Duplicate transaction detected. Please wait before making another similar transfer.",
        });
        return;
      }
    }

    const transferAmount = parseFloat(amount);

    // Paying a money request: check it before any money moves and lock it, so it can only be
    // paid once and only as asked. It is marked paid in this same transaction below.
    let fulfilledRequest: any = null;
    if (paymentRequestId) {
      fulfilledRequest = await PaymentRequest.findByPk(String(paymentRequestId), {
        transaction,
        lock: transaction?.LOCK.UPDATE,
      });
      const requestProblem = !fulfilledRequest
        ? "Payment request not found"
        : fulfilledRequest.recipientId !== authenticatedUserId
          ? "This request wasn't sent to you"
          : fulfilledRequest.status !== "pending"
            ? `This request is already ${fulfilledRequest.status}`
            : isPaymentRequestExpired(fulfilledRequest)
              ? "This request has expired"
              : receiverUserId !== fulfilledRequest.senderId
              ? "A request can only be paid to the person who sent it"
              : !fulfilledRequest.allowEditAmount &&
                  Math.abs(transferAmount - Number(fulfilledRequest.amount)) > 0.005
                ? `This request is for exactly ${Number(fulfilledRequest.amount).toLocaleString()} ${fulfilledRequest.currency || "RWF"}`
                : null;
      if (requestProblem) {
        await transaction?.rollback();
        res.status(400).json({ success: false, message: requestProblem });
        return;
      }
    }

    // Find wallets for both sender and receiver (users or organizations)
    const [senderWallet, receiverWallet] = await Promise.all([
      Wallet.findOne({
        where: senderWhere,
        lock: transaction?.LOCK.UPDATE,
        transaction,
      }),
      Wallet.findOne({
        where: receiverWhere,
        lock: transaction?.LOCK.UPDATE,
        transaction,
      }),
    ]);

    // Check if wallets exist
    if (!senderWallet) {
      await transaction?.rollback();
      res.status(404).json({
        success: false,
        message: "Sender wallet not found or inactive",
      });
      return;
    }

    if (!receiverWallet) {
      await transaction?.rollback();
      res.status(404).json({
        success: false,
        message: "Receiver wallet not found or inactive",
      });
      return;
    }

    if (senderWallet.id === receiverWallet.id) {
      await transaction?.rollback();
      res.status(400).json({
        success: false,
        message: "Cannot transfer to the same wallet",
      });
      return;
    }

    // Account type rules: feature gates, per-use fees and the daily transfer limit
    const tierFeatures: FeatureKey[] = [];
    if (applyConstraints && categoryId) tierFeatures.push("personalizedTransfer");
    if (typeof description === "string" && description.trim()) tierFeatures.push("comment");
    const { fee } = await quoteOutgoing({
      senderWallet,
      amount: transferAmount,
      features: tierFeatures,
      transaction,
    });
    const totalAmount = transferAmount + fee;

    const receiverIsUser = !!receiverWallet.userId;

    // Check sufficient balance (excluding funds already reserved by scheduled transfers)
    if (getAvailableBalance(senderWallet) < totalAmount) {
      await transaction?.rollback();
      res.status(400).json({
        success: false,
        message: "Insufficient balance",
      });
      return;
    }

    // Check wallet restrictions and calculate available amounts
    const restrictions = await WalletRestriction.findAll({
      where: { walletId: senderWallet.id },
      include: [
        {
          model: Category,
          as: "category",
          required: true,
        },
      ],
      transaction,
    });

    // Calculate total restricted amount
    const totalRestrictedAmount = restrictions.reduce(
      (sum, restriction) => sum + parseFloat(restriction.amount.toString()),
      0,
    );

    // Calculate available unrestricted amount (balance minus funds held by scheduled transfers)
    const totalBalance = getAvailableBalance(senderWallet);
    // Prevent negative unrestricted amount when restrictions exceed total balance
    const availableUnrestrictedAmount = Math.max(
      0,
      totalBalance - totalRestrictedAmount,
    );

    // Rule: When sending to an individual user, only unrestricted funds can be used
    if (receiverIsUser) {
      if (availableUnrestrictedAmount < transferAmount) {
        await transaction?.rollback();
        res.status(400).json({
          success: false,
          message: `Insufficient unrestricted balance for transfer to a user. Available: ${availableUnrestrictedAmount}, Required: ${transferAmount}`,
          availableUnrestrictedAmount,
          requiredAmount: transferAmount,
        });
        return;
      }
      // If spending on a specific category, check constraints
    } else if (categoryId) {
      const matchingRestriction = restrictions.find(
        (restriction) => restriction.categoryId === categoryId,
      );

      if (matchingRestriction) {
        // Allow mixing: use restricted up to available, then top-up from unrestricted
        const restrictedAvailable = parseFloat(
          matchingRestriction.amount.toString(),
        );
        if (restrictedAvailable < transferAmount) {
          const remainderNeededFromUnrestricted =
            transferAmount - restrictedAvailable;
          if (availableUnrestrictedAmount < remainderNeededFromUnrestricted) {
            await transaction?.rollback();
            res.status(400).json({
              success: false,
              message: `Insufficient funds. Restricted available: ${restrictedAvailable}, Unrestricted available: ${availableUnrestrictedAmount}, Required: ${transferAmount}`,
              restrictedAvailable,
              unrestrictedAvailable: availableUnrestrictedAmount,
              requiredAmount: transferAmount,
            });
            return;
          }
        }
      } else {
        // Spending on a different category - check if enough unrestricted funds
        if (availableUnrestrictedAmount < transferAmount) {
          await transaction?.rollback();
          const allowedCategories = restrictions
            .map((r) => (r as any).category?.name)
            .join(", ");
          res.status(400).json({
            success: false,
            message: `Insufficient unrestricted balance. Available: ${availableUnrestrictedAmount}, Required: ${transferAmount}. You can spend restricted funds on: ${allowedCategories}`,
            availableUnrestrictedAmount,
            requiredAmount: transferAmount,
            allowedCategories: restrictions.map((r) => ({
              categoryId: r.categoryId,
              categoryName: (r as any).category?.name,
              availableAmount: parseFloat(r.amount.toString()),
            })),
          });
          return;
        }
      }
    } else {
      // No category specified - check if enough unrestricted funds
      if (availableUnrestrictedAmount < transferAmount) {
        await transaction?.rollback();
        const allowedCategories = restrictions
          .map((r) => (r as any).category?.name)
          .join(", ");
        res.status(400).json({
          success: false,
          message: `Insufficient unrestricted balance. Available: ${availableUnrestrictedAmount}, Required: ${transferAmount}. You can spend restricted funds on: ${allowedCategories}`,
          availableUnrestrictedAmount,
          requiredAmount: transferAmount,
          allowedCategories: restrictions.map((r) => ({
            categoryId: r.categoryId,
            categoryName: (r as any).category?.name,
            availableAmount: parseFloat(r.amount.toString()),
          })),
        });
        return;
      }
    }

    // Verify category if provided
    if (categoryId) {
      const category = await Category.findByPk(categoryId);
      if (!category) {
        await transaction?.rollback();
        res.status(400).json({
          success: false,
          message: "Invalid category ID",
        });
        return;
      }
    }

    // Generate reference ID
    const referenceId = `TXN${Date.now()}${Math.floor(Math.random() * 1000)}`;

    // Store original balances before updates for response
    const originalSenderBalance = parseFloat(senderWallet.balance.toString());
    const originalReceiverBalance = parseFloat(
      receiverWallet.balance.toString(),
    );

    // Update wallet balances
    await senderWallet.update(
      {
        balance: originalSenderBalance - totalAmount,
      },
      { transaction },
    );

    const hey = await receiverWallet.update(
      {
        balance: originalReceiverBalance + transferAmount,
      },
      { transaction },
    );

    await creditPlatformFee(fee, transaction);

    // Refresh the wallet instances to get updated values
    await senderWallet.reload({ transaction });
    await receiverWallet.reload({ transaction });

    // Determine constraint type
    const spendConstraintType =
      applyConstraints && categoryId ? "category" : "none";
    const constraintCategoryId =
      applyConstraints && categoryId ? categoryId : null;

    // Create transaction record
    const newTransaction = await TransactionModel.create(
      {
        referenceId,
        senderWalletId: senderWallet.id,
        receiverWalletId: receiverWallet.id,
        amount: transferAmount,
        fee,
        totalAmount,
        currency: senderWallet.currency,
        status: "completed",
        type,
        description,
        categoryId,
        spendConstraintType,
        constraintCategoryId,
        hasAccount: true,
      } as any,
      { transaction },
    );

    // Auto-file the received money into a category envelope on the receiver's
    // wallet. Precedence: the sender's explicit category wins; otherwise the
    // receiver's own incoming rule for this sender (if any) decides.
    let receiverCategoryId: string | null = null;
    let restrictedPortion = 0;
    let ruleToAdvance: any = null;

    if (applyConstraints && categoryId) {
      receiverCategoryId = categoryId;
      restrictedPortion = transferAmount;
    } else {
      const incomingRule = await WalletIncomingRule.findOne({
        where: {
          walletId: receiverWallet.id,
          senderWalletId: senderWallet.id,
          isActive: true,
        },
        transaction,
      });

      if (incomingRule) {
        receiverCategoryId = incomingRule.categoryId;
        // Per-payment cap: file at most `cap` of THIS payment; the rest stays
        // free. No cap → file the whole payment. Applies on every transfer.
        if (incomingRule.cap == null) {
          restrictedPortion = transferAmount;
        } else {
          restrictedPortion = Math.min(
            transferAmount,
            parseFloat(incomingRule.cap.toString()),
          );
        }
        ruleToAdvance = incomingRule;
      }
    }

    if (receiverCategoryId && restrictedPortion > 0) {
      const existingRestriction = await WalletRestriction.findOne({
        where: { walletId: receiverWallet.id, categoryId: receiverCategoryId },
        transaction,
      });

      if (existingRestriction) {
        await existingRestriction.update(
          {
            amount:
              parseFloat(existingRestriction.amount.toString()) +
              restrictedPortion,
          },
          { transaction },
        );
      } else {
        await WalletRestriction.create(
          {
            walletId: receiverWallet.id,
            categoryId: receiverCategoryId,
            amount: restrictedPortion,
          },
          { transaction },
        );
      }

      // Advance the rule's lifetime total so a cap is honoured across payments.
      if (ruleToAdvance) {
        await ruleToAdvance.update(
          {
            restrictedTotal:
              parseFloat(ruleToAdvance.restrictedTotal.toString()) +
              restrictedPortion,
          },
          { transaction },
        );
      }
    }

    // Update wallet restrictions for sender based on spending source
    // Do NOT reduce restricted funds when sending to a user (unrestricted-only rule)
    if (categoryId && !receiverIsUser) {
      const matchingRestriction = restrictions.find(
        (restriction) => restriction.categoryId === categoryId,
      );

      if (matchingRestriction) {
        // Reduce restriction only up to available restricted funds; remainder comes from unrestricted
        const restrictedAvailable = parseFloat(
          matchingRestriction.amount.toString(),
        );
        const reduceBy = Math.min(restrictedAvailable, transferAmount);
        const newAmount = restrictedAvailable - reduceBy;
        if (newAmount <= 0) {
          // Remove restriction if amount is zero or negative
          await matchingRestriction.destroy({ transaction });
        } else {
          // Update restriction amount
          await matchingRestriction.update(
            { amount: newAmount },
            { transaction },
          );
        }
      }
      // If no matching restriction, we're spending from unrestricted funds - no restriction updates needed
    } else {
      // No category specified - spending from unrestricted funds - no restriction updates needed
    }

    // A fulfilled request turns paid together with the money moving, never separately.
    if (fulfilledRequest) {
      await fulfilledRequest.update({ status: "paid", transactionId: newTransaction.id }, { transaction });
    }

    // Commit the transaction
    await transaction?.commit();

    if (fulfilledRequest) {
      try {
        await updateRequestChatCard(null, fulfilledRequest.id, { status: "paid", amount: transferAmount });
        const io = req.app.get("io");
        if (io) {
          const eventData = {
            requestId: fulfilledRequest.id,
            status: "paid",
            transactionId: newTransaction.id,
            amount: transferAmount,
            currency: fulfilledRequest.currency || "RWF",
          };
          io.to(`user_${fulfilledRequest.recipientId}`).emit("payment_request_updated", eventData);
          io.to(`user_${fulfilledRequest.senderId}`).emit("payment_request_updated", eventData);
        }
      } catch (followUpError) {
        console.error("Transfer: request paid, but updating its chat card failed:", followUpError);
      }
    }

    // Send notifications to both sender and receiver
    try {
      // Get sender and receiver names for notification
      let senderName = 'A user';
      let receiverName = 'A user';

      if (senderUserId) {
        const sender = await User.findByPk(senderUserId);
        senderName = sender ? `${sender.firstName} ${sender.lastName}` : senderName;
      } else if (senderOrganizationId) {
        const senderOrg = await Organization.findByPk(senderOrganizationId);
        senderName = senderOrg ? senderOrg.name : senderName;
      }

      if (receiverUserId) {
        const receiver = await User.findByPk(receiverUserId);
        receiverName = receiver ? `${receiver.firstName} ${receiver.lastName}` : receiverName;
      } else if (receiverOrganizationId) {
        const receiverOrg = await Organization.findByPk(receiverOrganizationId);
        receiverName = receiverOrg ? receiverOrg.name : receiverName;
      }

      // Notify receiver about payment received
      if (receiverUserId) {
        await notifyPaymentReceived(
          req.app,
          receiverUserId,
          newTransaction.id,
          transferAmount,
          senderWallet.currency || 'RWF',
          senderName
        );
      }

      // Notify sender about payment sent
      if (senderUserId) {
        await notifyPaymentSent(
          req.app,
          senderUserId,
          newTransaction.id,
          transferAmount,
          senderWallet.currency || 'RWF',
          receiverName
        );
      }

      // Notify sender about transaction completion
      if (senderUserId) {
        await notifyTransactionCompleted(
          req.app,
          senderUserId,
          newTransaction.id,
          transferAmount,
          senderWallet.currency || 'RWF',
          type || 'transfer',
          receiverName
        );
      }

      // Large transaction alert (threshold: 100,000 RWF or equivalent)
      const largeTransactionThreshold = 100000;
      if (transferAmount >= largeTransactionThreshold) {
        if (senderUserId) {
          await notifyLargeTransaction(
            req.app,
            senderUserId,
            newTransaction.id,
            transferAmount,
            senderWallet.currency || 'RWF',
            type || 'transfer',
            largeTransactionThreshold
          );
        }
        if (receiverUserId) {
          await notifyLargeTransaction(
            req.app,
            receiverUserId,
            newTransaction.id,
            transferAmount,
            senderWallet.currency || 'RWF',
            type || 'transfer',
            largeTransactionThreshold
          );
        }
      }
    } catch (notificationError) {
      // Log notification error but don't fail the transaction
      console.error('Notification error:', notificationError);
    }

    // Return success response
    res.status(200).json({
      success: true,
      message: "Transfer completed successfully",
      data: {
        transactionId: newTransaction.id,
        referenceId: newTransaction.referenceId,
        amount: transferAmount,
        fee,
        totalAmount,
        senderBalance: senderWallet.balance,
        senderUserId: senderUserId || null,
        senderOrganizationId: senderOrganizationId || null,
        senderSubActionId: senderSubActionId || null,
        receiverUserId: receiverUserId || null,
        receiverOrganizationId: receiverOrganizationId || null,
        receiverWalletId: receiverWalletId || null,
        resolvedReceiverWalletId: receiverWallet.id,
        description,
        categoryId,
        spendConstraintType,
        constraintCategoryId,
        constraintsApplied: applyConstraints,
        status: "completed",
      },
    });
  } catch (error) {
    // Roll back only if it is still open; after commit a second rollback would throw and
    // the client would never get a response.
    if (transaction && !(transaction as any).finished) {
      await transaction.rollback();
    }

    if (sendTierError(res, error)) return;

    console.error("Transfer error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error during transfer",
    });
  }
};

// Get wallet balance
const getWalletBalance = async (req: Request, res: Response): Promise<void> => {
  try {
    const { walletId } = req.params;

    // Validate walletId
    if (!walletId || walletId === "undefined" || walletId === "null") {
      res.status(400).json({
        success: false,
        message: "Valid walletId is required",
      });
      return;
    }

    const wallet = await Wallet.findByPk(walletId as string);

    if (!wallet) {
      res.status(404).json({
        success: false,
        message: "Wallet not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: {
        walletId: wallet.id,
        balance: parseFloat(wallet.balance.toString()),
        heldBalance: parseFloat(wallet.heldBalance.toString()),
        availableBalance: getAvailableBalance(wallet),
        currency: wallet.currency,
        isActive: wallet.isActive,
      },
    });
  } catch (error) {
    console.error("Get balance error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_KINDS = ["sent", "received", "contribution", "topup", "withdrawal", "split"];
const HISTORY_STATUSES = ["pending", "completed", "failed", "cancelled"];
const HISTORY_DB_TYPES = ["transfer", "payment", "donation", "vote", "topup", "withdrawal"];
const MAX_HISTORY_LIMIT = 500;

/**
 * Loads a wallet for history-style reads. Only its owner (the user, or a member of the
 * owning organization) or an admin may read it. Anyone else gets null, which callers answer
 * with 404 so wallet ids can't be probed.
 */
const findReadableWallet = async (req: Request, walletId: string) => {
  const user = (req as AuthRequest).user;
  if (!user || !UUID_PATTERN.test(walletId)) return null;
  const wallet = await Wallet.findByPk(walletId, { attributes: ["id", "userId", "organizationId"] });
  if (!wallet) return null;
  const canRead =
    user.isAdmin ||
    (!!wallet.userId && wallet.userId === user.id) ||
    (!!wallet.organizationId &&
      !!user.organizationId &&
      wallet.organizationId === user.organizationId);
  return canRead ? wallet : null;
};

/**
 * Parses a history date bound. A bare YYYY-MM-DD end date means "through the end of that
 * day", so it becomes an exclusive bound at the next midnight.
 */
const parseHistoryDate = (
  value: unknown,
  isEnd: boolean,
): { date: Date; exclusive: boolean } | null | "invalid" => {
  if (value === undefined || value === null || value === "") return null;
  const raw = String(value);
  const date = new Date(raw);
  if (isNaN(date.getTime())) return "invalid";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  if (isEnd && dateOnly) {
    date.setUTCDate(date.getUTCDate() + 1);
    return { date, exclusive: true };
  }
  return { date, exclusive: false };
};

const counterpartyIncludes = (withAttributes: boolean) =>
  ["senderWallet", "receiverWallet"].map((as) => ({
    model: Wallet,
    as,
    attributes: withAttributes ? ["id", "userId", "organizationId", "currency"] : [],
    required: false,
    include: [
      {
        model: User,
        as: "user",
        attributes: withAttributes ? ["id", "firstName", "lastName", "email"] : [],
        include: withAttributes
          ? [{ model: Profile, as: "profile", attributes: ["profileImage"] }]
          : [],
        required: false,
      },
      {
        model: Organization,
        as: "organization",
        attributes: withAttributes ? ["id", "name", "email"] : [],
        required: false,
      },
      {
        model: Group,
        as: "group",
        attributes: withAttributes ? ["id", "name", "profilePictureUrl"] : [],
        required: false,
      },
      {
        model: PublicContribution,
        as: "publicContribution",
        attributes: withAttributes ? ["id", "title"] : [],
        required: false,
      },
    ],
  }));

/** Matches the search term against references, notes and either side's display name. */
const historySearchWhere = (term: string) => {
  const like = { [Op.iLike]: `%${term.replace(/[\\%_]/g, "\\$&")}%` };
  const sides = ["senderWallet", "receiverWallet"];
  return {
    [Op.or]: [
      { referenceId: like },
      { description: like },
      { externalSenderName: like },
      ...sides.map((side) =>
        sqlWhere(fn("concat", col(`${side}->user.firstName`), " ", col(`${side}->user.lastName`)), like),
      ),
      ...sides.flatMap((side) => [
        { [`$${side}.organization.name$`]: like },
        { [`$${side}.group.name$`]: like },
        { [`$${side}.publicContribution.title$`]: like },
      ]),
    ],
  };
};

// Get transaction history for a wallet
const getTransactionHistory = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { walletId } = req.params;

    const wallet = walletId ? await findReadableWallet(req, walletId) : null;
    if (!wallet) {
      res.status(404).json({ success: false, message: "Wallet not found" });
      return;
    }

    const { type, kind, status, startDate, endDate, contactId, search } = req.query;

    const page = Math.max(1, parseInt(String(req.query.page ?? 1), 10) || 1);
    const limit = Math.min(
      MAX_HISTORY_LIMIT,
      Math.max(1, parseInt(String(req.query.limit ?? 10), 10) || 10),
    );
    const offset = (page - 1) * limit;

    const start = parseHistoryDate(startDate, false);
    const end = parseHistoryDate(endDate, true);
    if (start === "invalid" || end === "invalid") {
      res.status(400).json({ success: false, message: "Invalid date filter" });
      return;
    }
    if (start && end && start.date > end.date) {
      res.status(400).json({ success: false, message: "Start date must be before end date" });
      return;
    }
    if (kind && !HISTORY_KINDS.includes(String(kind))) {
      res.status(400).json({ success: false, message: `Unknown kind "${kind}"` });
      return;
    }
    if (status && !HISTORY_STATUSES.includes(String(status))) {
      res.status(400).json({ success: false, message: `Unknown status "${status}"` });
      return;
    }

    const contactIdStr = contactId ? String(contactId) : undefined;
    const searchTerm = typeof search === "string" ? search.trim() : "";

    const emptyResponse = () =>
      res.status(200).json({
        success: true,
        data: {
          transactions: [],
          pagination: { page, limit, total: 0, totalPages: 1 },
          summary: { count: 0, totalIn: 0, totalOut: 0 },
        },
      });

    // Split bills: fold incoming split payments into one row per split, and pull in payments
    // others made to cover this wallet owner's share. A contact filter shows the raw rows.
    const billPlan = await buildBillHistoryPlan(database_models, wallet, { groupIncoming: !contactIdStr });

    const filters: any[] = [
      {
        [Op.or]: [
          { senderWalletId: wallet.id },
          { receiverWalletId: wallet.id },
          ...(billPlan.coveredIds.length > 0 ? [{ id: { [Op.in]: billPlan.coveredIds } }] : []),
        ],
      },
    ];

    if (contactIdStr) {
      // A contact can hold more than one wallet; any of them counts.
      const contactWallets = await Wallet.findAll({ where: { userId: contactIdStr }, attributes: ["id"] });
      if (contactWallets.length === 0) {
        emptyResponse();
        return;
      }
      const contactWalletIds = contactWallets.map((w: any) => w.id);
      filters.push({
        [Op.or]: [
          { senderWalletId: { [Op.in]: contactWalletIds } },
          { receiverWalletId: { [Op.in]: contactWalletIds } },
        ],
      });
    }

    // Kinds don't overlap: every row lands in exactly one of them.
    const notSplit = {
      billShareId: null,
      ...(billPlan.coveredIds.length > 0 ? { id: { [Op.notIn]: billPlan.coveredIds } } : {}),
    };
    const toPersonalWallet = literal(
      `"Transaction"."receiverWalletId" IN (SELECT "id" FROM "Wallets" WHERE "userId" IS NOT NULL OR "organizationId" IS NOT NULL)`,
    );
    const toSharedWallet = literal(
      `"Transaction"."receiverWalletId" NOT IN (SELECT "id" FROM "Wallets" WHERE "userId" IS NOT NULL OR "organizationId" IS NOT NULL)`,
    );
    if (kind === "sent") {
      // Money to a person or an organization.
      filters.push({ senderWalletId: wallet.id, type: { [Op.in]: ["transfer", "payment"] }, ...notSplit }, toPersonalWallet);
    }
    if (kind === "contribution") {
      // Money into a group, campaign or other shared wallet, plus donations and votes.
      filters.push({
        senderWalletId: wallet.id,
        ...notSplit,
        [Op.or]: [
          { type: { [Op.in]: ["donation", "vote"] } },
          { [Op.and]: [{ type: { [Op.in]: ["transfer", "payment"] } }, toSharedWallet] },
        ],
      });
    }
    if (kind === "received") {
      filters.push({ receiverWalletId: wallet.id, type: { [Op.in]: ["transfer", "payment", "donation", "vote"] }, ...notSplit });
    }
    // Withdrawals are payouts from a shared or group wallet to a member.
    if (kind === "topup" || kind === "withdrawal") filters.push({ type: kind });
    if (kind === "split") {
      filters.push({
        [Op.or]: [
          { billShareId: { [Op.ne]: null } },
          ...(billPlan.coveredIds.length > 0 ? [{ id: { [Op.in]: billPlan.coveredIds } }] : []),
        ],
      });
    }
    // Raw database type, kept for older callers.
    if (type && HISTORY_DB_TYPES.includes(String(type))) filters.push({ type: String(type) });
    if (status) filters.push({ status: String(status) });
    if (start) filters.push({ createdAt: { [Op.gte]: start.date } });
    if (end) filters.push({ createdAt: { [end.exclusive ? Op.lt : Op.lte]: end.date } });
    if (searchTerm) filters.push(historySearchWhere(searchTerm));

    const listWhere = {
      [Op.and]: [
        ...filters,
        ...(billPlan.hiddenIds.length > 0 ? [{ id: { [Op.notIn]: billPlan.hiddenIds } }] : []),
      ],
    };

    const { count, rows: transactions } = await TransactionModel.findAndCountAll({
      where: listWhere,
      order: [["createdAt", "DESC"]],
      limit,
      offset,
      subQuery: false,
      distinct: true,
      include: [
        { model: Category, as: "category", required: false },
        ...counterpartyIncludes(true),
      ],
    });

    // Totals cover every matching row, not just this page. Folded split payments still count
    // as money in; covered shares never touched this wallet, so neither CASE picks them up.
    const walletLiteral = TransactionModel.sequelize!.escape(wallet.id);
    const [totals]: any = await TransactionModel.findAll({
      where: { [Op.and]: filters },
      attributes: [
        [
          literal(
            `COALESCE(SUM(CASE WHEN "Transaction"."receiverWalletId" = ${walletLiteral} AND "Transaction"."status" = 'completed' THEN "Transaction"."amount" ELSE 0 END), 0)`,
          ),
          "totalIn",
        ],
        [
          literal(
            `COALESCE(SUM(CASE WHEN "Transaction"."senderWalletId" = ${walletLiteral} AND "Transaction"."status" = 'completed' THEN "Transaction"."totalAmount" ELSE 0 END), 0)`,
          ),
          "totalOut",
        ],
      ],
      include: searchTerm ? counterpartyIncludes(false) : [],
      raw: true,
    });

    const shapedTransactions = transactions.map((tx: any) => shapeBillHistoryRow(tx.toJSON(), billPlan));

    res.status(200).json({
      success: true,
      data: {
        transactions: shapedTransactions,
        pagination: {
          page,
          limit,
          total: count,
          totalPages: Math.max(1, Math.ceil(count / limit)),
        },
        summary: {
          count,
          totalIn: Number(totals?.totalIn || 0),
          totalOut: Number(totals?.totalOut || 0),
        },
      },
    });
  } catch (error) {
    console.error("Get transaction history error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Get single transaction details
const getTransactionDetails = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params;

    const transaction = await TransactionModel.findByPk(id as string, {
      include: [
        {
          model: Category,
          as: "category",
          required: false,
        },
        {
          model: Wallet,
          as: "senderWallet",
          attributes: ["id", "userId", "organizationId", "currency"],
          include: [
            {
              model: User,
              as: "user",
              attributes: ["id", "firstName", "lastName", "email"],
              include: [
                {
                  model: Profile,
                  as: "profile",
                  attributes: ["profileImage"],
                },
              ],
              required: false,
            },
            {
              model: Organization,
              as: "organization",
              attributes: ["id", "name", "email"],
              required: false,
            },
          ],
        },
        {
          model: Wallet,
          as: "receiverWallet",
          attributes: ["id", "userId", "organizationId", "currency"],
          include: [
            {
              model: User,
              as: "user",
              attributes: ["id", "firstName", "lastName", "email"],
              include: [
                {
                  model: Profile,
                  as: "profile",
                  attributes: ["profileImage"],
                },
              ],
              required: false,
            },
            {
              model: Organization,
              as: "organization",
              attributes: ["id", "name", "email"],
              required: false,
            },
          ],
        },
      ],
    });

    if (!transaction) {
      res.status(404).json({
        success: false,
        message: "Transaction not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: transaction,
    });
  } catch (error) {
    console.error("Get transaction details error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Get all categories
const getTransactionCategories = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const categories = await Category.findAll({
      where: {
        isActive: true,
      },
      order: [["name", "ASC"]],
    });

    res.status(200).json({
      success: true,
      data: categories,
    });
  } catch (error) {
    console.error("Get categories error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Get user's wallet information
const getUserWallet = async (req: Request, res: Response): Promise<void> => {
  try {
    const { userId } = req.params;

    const wallet = await Wallet.findOne({
      where: { userId, isActive: true },
    });

    if (!wallet) {
      res.status(404).json({
        success: false,
        message: "Active wallet not found for this user",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: {
        walletId: wallet.id,
        userId: wallet.userId,
        balance: parseFloat(wallet.balance.toString()),
        currency: wallet.currency,
        isActive: wallet.isActive,
      },
    });
  } catch (error) {
    console.error("Get user wallet error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Get organization's wallet information
const getOrganizationWallet = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { organizationId } = req.params;

    const wallet = await Wallet.findOne({
      where: { organizationId, isActive: true },
    });

    if (!wallet) {
      res.status(404).json({
        success: false,
        message: "Active wallet not found for this organization",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: {
        walletId: wallet.id,
        organizationId: wallet.organizationId,
        balance: parseFloat(wallet.balance.toString()),
        currency: wallet.currency,
        isActive: wallet.isActive,
      },
    });
  } catch (error) {
    console.error("Get organization wallet error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Get wallet restrictions
const getWalletRestrictions = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { walletId } = req.params;

    // Validate walletId
    if (!walletId || walletId === "undefined" || walletId === "null") {
      res.status(400).json({
        success: false,
        message: "Valid walletId is required",
      });
      return;
    }

    const restrictions = await WalletRestriction.findAll({
      where: { walletId },
      include: [
        {
          model: Category,
          as: "category",
          required: true,
        },
      ],
      order: [["createdAt", "DESC"]],
    });

    res.status(200).json({
      success: true,
      data: restrictions.map((restriction) => ({
        id: restriction.id,
        walletId: restriction.walletId,
        categoryId: restriction.categoryId,
        categoryName: (restriction as any).category?.name,
        categoryDescription: (restriction as any).category?.description,
        amount: parseFloat(restriction.amount.toString()),
        createdAt: (restriction as any).createdAt,
        updatedAt: (restriction as any).updatedAt,
      })),
    });
  } catch (error) {
    console.error("Get wallet restrictions error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Get wallet balance breakdown (restricted vs unrestricted)
const getWalletBalanceBreakdown = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { walletId } = req.params;

    // Validate walletId
    if (!walletId || walletId === "undefined" || walletId === "null") {
      res.status(400).json({
        success: false,
        message: "Valid walletId is required",
      });
      return;
    }

    const wallet = await Wallet.findByPk(walletId as string);
    if (!wallet) {
      res.status(404).json({
        success: false,
        message: "Wallet not found",
      });
      return;
    }

    const restrictions = await WalletRestriction.findAll({
      where: { walletId },
      include: [
        {
          model: Category,
          as: "category",
          required: true,
        },
      ],
      order: [["createdAt", "DESC"]],
    });

    const totalBalance = parseFloat(wallet.balance.toString());
    const totalRestrictedAmount = restrictions.reduce(
      (sum, restriction) => sum + parseFloat(restriction.amount.toString()),
      0,
    );
    const availableUnrestrictedAmount = totalBalance - totalRestrictedAmount;

    res.status(200).json({
      success: true,
      data: {
        walletId: wallet.id,
        totalBalance,
        availableUnrestrictedAmount,
        totalRestrictedAmount,
        restrictions: restrictions.map((restriction) => ({
          id: restriction.id,
          categoryId: restriction.categoryId,
          categoryName: (restriction as any).category?.name,
          categoryDescription: (restriction as any).category?.description,
          amount: parseFloat(restriction.amount.toString()),
        })),
      },
    });
  } catch (error) {
    console.error("Get wallet balance breakdown error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

/**
 * Unified endpoint to list all wallets for admin usage
 * Supports user, organization, and action wallet types in one response
 */
const getAllWallets = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user?.isAdmin) {
      res.status(403).json({
        success: false,
        message: "Only admins can access all wallets",
      });
      return;
    }

    const {
      page = 1,
      limit = 20,
      search = "",
      ownerType = "all",
      status = "all",
      sortBy = "updatedAt",
      sortDirection = "desc",
    } = req.query;

    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.max(1, Number(limit) || 20);
    const normalizedOwnerType = String(ownerType).toLowerCase();
    const normalizedStatus = String(status).toLowerCase();
    const normalizedSortBy = String(sortBy);
    const normalizedSortDirection =
      String(sortDirection).toLowerCase() === "asc" ? "asc" : "desc";

    const whereClause: any = {};
    if (normalizedStatus === "active") {
      whereClause.isActive = true;
    } else if (normalizedStatus === "inactive") {
      whereClause.isActive = false;
    }

    const models = req.app.get("models") as typeof database_models;

    const wallets = await models.Wallet.findAll({
      where: whereClause,
      include: [
        {
          model: models.User,
          as: "user",
          attributes: ["id", "firstName", "lastName", "email"],
          required: false,
        },
        {
          model: models.Organization,
          as: "organization",
          attributes: ["id", "name", "email"],
          required: false,
        },
        {
          model: models.Group,
          as: "group",
          attributes: ["id", "name"],
          required: false,
        },
      ],
      order: [["updatedAt", "DESC"]],
    });

    const walletIds = wallets.map((wallet) => wallet.id);

    const [restrictionRows, transactionRows] = await Promise.all([
      walletIds.length > 0
        ? models.WalletRestriction.findAll({
          where: {
            walletId: {
              [Op.in]: walletIds,
            },
          },
          attributes: [
            "walletId",
            [fn("COUNT", col("id")), "restrictionsCount"],
            [fn("COALESCE", fn("SUM", col("amount")), 0), "totalRestricted"],
          ],
          group: ["walletId"],
          raw: true,
        })
        : [],
      walletIds.length > 0
        ? models.Transaction.findAll({
          where: {
            [Op.or]: [
              {
                senderWalletId: {
                  [Op.in]: walletIds,
                },
              },
              {
                receiverWalletId: {
                  [Op.in]: walletIds,
                },
              },
            ],
          },
          attributes: ["senderWalletId", "receiverWalletId", "createdAt"],
          raw: true,
        })
        : [],
    ]);

    const restrictionMap = new Map<
      string,
      { restrictionsCount: number; totalRestricted: number }
    >();

    (restrictionRows as any[]).forEach((row) => {
      restrictionMap.set(row.walletId, {
        restrictionsCount: Number(row.restrictionsCount || 0),
        totalRestricted: Number(row.totalRestricted || 0),
      });
    });

    const transactionStatsMap = new Map<
      string,
      { transactionCount: number; lastTransaction: Date | null }
    >();

    walletIds.forEach((walletId) => {
      transactionStatsMap.set(walletId, {
        transactionCount: 0,
        lastTransaction: null,
      });
    });

    (transactionRows as any[]).forEach((transaction) => {
      const createdAt = new Date(transaction.createdAt);

      const senderStats = transactionStatsMap.get(transaction.senderWalletId);
      if (senderStats) {
        senderStats.transactionCount += 1;
        if (
          !senderStats.lastTransaction ||
          createdAt > senderStats.lastTransaction
        ) {
          senderStats.lastTransaction = createdAt;
        }
      }

      const receiverStats = transactionStatsMap.get(
        transaction.receiverWalletId,
      );
      if (receiverStats) {
        receiverStats.transactionCount += 1;
        if (
          !receiverStats.lastTransaction ||
          createdAt > receiverStats.lastTransaction
        ) {
          receiverStats.lastTransaction = createdAt;
        }
      }
    });

    const normalizedWallets = wallets.map((wallet: any) => {
      const restrictionStats = restrictionMap.get(wallet.id) || {
        restrictionsCount: 0,
        totalRestricted: 0,
      };

      const transactionStats = transactionStatsMap.get(wallet.id) || {
        transactionCount: 0,
        lastTransaction: null,
      };

      let resolvedOwnerType: "user" | "organization" | "action" = "action";
      let ownerName = "Action Wallet";

      if (wallet.userId) {
        resolvedOwnerType = "user";
        ownerName =
          `${wallet.user?.firstName || ""} ${wallet.user?.lastName || ""}`.trim();
        if (!ownerName) ownerName = wallet.user?.email || "User Wallet";
      } else if (wallet.organizationId) {
        resolvedOwnerType = "organization";
        ownerName =
          wallet.organization?.name ||
          wallet.organization?.email ||
          "Organization Wallet";
      } else if (wallet.groupId) {
        resolvedOwnerType = "action";
        ownerName = wallet.group?.name || "Action Wallet";
      }

      const balance = Number(wallet.balance || 0);
      const availableBalance = Math.max(
        0,
        balance - restrictionStats.totalRestricted,
      );

      return {
        id: wallet.id,
        userId: wallet.userId || null,
        organizationId: wallet.organizationId || null,
        groupId: wallet.groupId || null,
        ownerName,
        ownerType: resolvedOwnerType,
        balance,
        currency: wallet.currency,
        isActive: wallet.isActive,
        restrictionsCount: restrictionStats.restrictionsCount,
        totalRestricted: restrictionStats.totalRestricted,
        availableBalance,
        transactionCount: transactionStats.transactionCount,
        lastTransaction: transactionStats.lastTransaction,
        createdAt: wallet.createdAt,
        updatedAt: wallet.updatedAt,
      };
    });

    const searchQuery = String(search).trim().toLowerCase();

    let filteredWallets = normalizedWallets.filter((wallet) => {
      if (
        normalizedOwnerType !== "all" &&
        wallet.ownerType !== normalizedOwnerType
      ) {
        return false;
      }

      if (!searchQuery) {
        return true;
      }

      return (
        wallet.id.toLowerCase().includes(searchQuery) ||
        wallet.ownerName.toLowerCase().includes(searchQuery) ||
        wallet.currency.toLowerCase().includes(searchQuery)
      );
    });

    filteredWallets = filteredWallets.sort((first, second) => {
      const firstValue = (first as any)[normalizedSortBy];
      const secondValue = (second as any)[normalizedSortBy];

      if (firstValue == null && secondValue == null) return 0;
      if (firstValue == null) return normalizedSortDirection === "asc" ? -1 : 1;
      if (secondValue == null)
        return normalizedSortDirection === "asc" ? 1 : -1;

      const firstComparable =
        firstValue instanceof Date ? firstValue.getTime() : firstValue;
      const secondComparable =
        secondValue instanceof Date ? secondValue.getTime() : secondValue;

      if (firstComparable < secondComparable) {
        return normalizedSortDirection === "asc" ? -1 : 1;
      }
      if (firstComparable > secondComparable) {
        return normalizedSortDirection === "asc" ? 1 : -1;
      }
      return 0;
    });

    const total = filteredWallets.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const startIndex = (pageNumber - 1) * pageSize;
    const paginatedData = filteredWallets.slice(
      startIndex,
      startIndex + pageSize,
    );

    res.status(200).json({
      success: true,
      data: paginatedData,
      statistics: {
        total,
        active: filteredWallets.filter((wallet) => wallet.isActive).length,
        inactive: filteredWallets.filter((wallet) => !wallet.isActive).length,
        users: filteredWallets.filter((wallet) => wallet.ownerType === "user")
          .length,
        organizations: filteredWallets.filter(
          (wallet) => wallet.ownerType === "organization",
        ).length,
        actions: filteredWallets.filter(
          (wallet) => wallet.ownerType === "action",
        ).length,
      },
      pagination: {
        total,
        page: pageNumber,
        limit: pageSize,
        totalPages,
      },
    });
  } catch (error: any) {
    console.error("Get all wallets error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching wallets",
      error: error.message,
    });
  }
};

/**
 * Unified endpoint to get all transactions with role-based filtering
 * - Admins see ALL transactions
 * - Regular users see only their own transactions (sent or received)
 * - Organization admins see their organization's transactions
 */
const getAllTransactions = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  try {
    const {
      page = 1,
      limit = 20,
      search = "",
      status = "all",
      type = "all",
      startDate,
      endDate,
    } = req.query;
    const offset = (Number(page) - 1) * Number(limit);

    const whereClause: any = {};

    // Role-based filtering
    // Admin users (super_admin or admin) see ALL transactions
    // Regular users only see transactions they're involved in
    if (!req.user?.isAdmin) {
      // Regular user: only see their own transactions
      const userWallets = await Wallet.findAll({
        where: { userId: req.user?.id },
        attributes: ["id"],
      });
      const walletIds = userWallets.map((w) => w.id);

      whereClause[Op.or] = [
        { senderWalletId: { [Op.in]: walletIds } },
        { receiverWalletId: { [Op.in]: walletIds } },
      ];
    }
    // Admin users: no additional where clause - they see everything

    // Filter by status
    if (status !== "all") {
      whereClause.status = status;
    }

    // Filter by type
    if (type !== "all") {
      whereClause.type = type;
    }

    // Filter by date range
    if (startDate || endDate) {
      whereClause.createdAt = {};
      if (startDate) {
        whereClause.createdAt[Op.gte] = new Date(startDate as string);
      }
      if (endDate) {
        whereClause.createdAt[Op.lte] = new Date(endDate as string);
      }
    }

    // Search by reference ID or description
    if (search) {
      whereClause[Op.or] = [
        ...(whereClause[Op.or] || []),
        { referenceId: { [Op.iLike]: `%${search}%` } },
        { description: { [Op.iLike]: `%${search}%` } },
        { externalSenderName: { [Op.iLike]: `%${search}%` } },
        { senderNames: { [Op.iLike]: `%${search}%` } },
      ];
    }

    const models = req.app.get("models") as typeof database_models;
    const { count, rows: transactions } =
      await models.Transaction.findAndCountAll({
        where: whereClause,
        include: [
          {
            model: models.Wallet,
            as: "senderWallet",
            attributes: ["id", "balance", "currency"],
            include: [
              {
                model: models.User,
                as: "user",
                attributes: ["id", "firstName", "lastName", "email", "phone"],
                include: [
                  {
                    model: models.Profile,
                    as: "profile",
                    attributes: ["profileImage"],
                  },
                ],
              },
              {
                model: models.Organization,
                as: "organization",
                attributes: ["id", "name", "email"],
              },
            ],
          },
          {
            model: models.Wallet,
            as: "receiverWallet",
            attributes: ["id", "balance", "currency"],
            include: [
              {
                model: models.User,
                as: "user",
                attributes: ["id", "firstName", "lastName", "email", "phone"],
                include: [
                  {
                    model: models.Profile,
                    as: "profile",
                    attributes: ["profileImage"],
                  },
                ],
              },
              {
                model: models.Organization,
                as: "organization",
                attributes: ["id", "name", "email"],
              },
            ],
          },
          {
            model: models.Category,
            as: "category",
            attributes: ["id", "name"],
          },
          {
            model: models.ActionPurchase,
            as: "actionPurchase",
            attributes: ["id", "quantity", "totalAmount"],
            include: [
              {
                model: models.Action,
                as: "action",
                attributes: ["id", "name", "type"],
              },
              {
                model: models.SubAction,
                as: "subAction",
                attributes: ["id", "name", "price"],
              },
            ],
          },
        ],
        limit: Number(limit),
        offset,
        order: [["createdAt", "DESC"]],
      });

    // Calculate statistics (only for data user can see)
    const stats = await models.Transaction.findAll({
      where: whereClause,
      attributes: [
        [fn("COUNT", col("id")), "total"],
        [fn("SUM", col("amount")), "totalAmount"],
        "status",
        "type",
      ],
      group: ["status", "type"],
      raw: true,
    });

    res.status(200).json({
      success: true,
      data: transactions,
      statistics: stats,
      pagination: {
        total: count,
        page: Number(page),
        limit: Number(limit),
        totalPages: Math.ceil(count / Number(limit)),
      },
    });
  } catch (error: any) {
    console.error("Get all transactions error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching transactions",
      error: error.message,
    });
  }
};

/**
 * Unified endpoint to get single transaction by ID with role-based access
 */
const getTransactionById = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params;

    const models = req.app.get("models") as typeof database_models;
    const transaction = await models.Transaction.findByPk(id as string, {
      include: [
        {
          model: models.Wallet,
          as: "senderWallet",
          include: [
            {
              model: models.User,
              as: "user",
              attributes: {
                exclude: [...PRIVATE_ACCOUNT_FIELDS],
              },
              include: [
                {
                  model: models.Profile,
                  as: "profile",
                  attributes: ["profileImage"],
                },
              ],
            },
            {
              model: models.Organization,
              as: "organization",
              attributes: { exclude: ["password"] },
            },
          ],
        },
        {
          model: models.Wallet,
          as: "receiverWallet",
          include: [
            {
              model: models.User,
              as: "user",
              attributes: {
                exclude: [...PRIVATE_ACCOUNT_FIELDS],
              },
              include: [
                {
                  model: models.Profile,
                  as: "profile",
                  attributes: ["profileImage"],
                },
              ],
            },
            {
              model: models.Organization,
              as: "organization",
              attributes: { exclude: ["password"] },
            },
          ],
        },
        {
          model: models.Category,
          as: "category",
        },
        {
          model: models.ActionPurchase,
          as: "actionPurchase",
          include: [
            {
              model: models.Action,
              as: "action",
            },
            {
              model: models.SubAction,
              as: "subAction",
            },
          ],
        },
      ],
    });

    if (!transaction) {
      res.status(404).json({
        success: false,
        message: "Transaction not found",
      });
      return;
    }

    // Role-based access control
    // Admin users can view any transaction
    // Regular users can only view transactions they're involved in
    if (!req.user?.isAdmin) {
      // Check if user is involved in this transaction
      const userWallets = await Wallet.findAll({
        where: { userId: req.user?.id },
        attributes: ["id"],
      });
      const walletIds = userWallets.map((w) => w.id);

      const isInvolved =
        walletIds.includes(transaction.senderWalletId) ||
        walletIds.includes(transaction.receiverWalletId);

      if (!isInvolved) {
        res.status(403).json({
          success: false,
          message: "You don't have permission to view this transaction",
        });
        return;
      }
    }

    res.status(200).json({
      success: true,
      data: transaction,
    });
  } catch (error: any) {
    console.error("Get transaction by ID error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching transaction",
      error: error.message,
    });
  }
};

// Get recent send recipients for authenticated user
const getRecentSends = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const authenticatedUserId = req.user.id;
    const { limit = 15 } = req.query;

    // Get authenticated user's wallet
    const userWallet = await Wallet.findOne({
      where: { userId: authenticatedUserId, isActive: true },
    });

    if (!userWallet) {
      res.status(404).json({
        success: false,
        message: "User wallet not found",
      });
      return;
    }

    // Get all completed transactions where user is the sender
    const transactions = await TransactionModel.findAll({
      where: {
        senderWalletId: userWallet.id,
        status: "completed",
        type: {
          [Op.in]: ["transfer", "payment", "donation"],
        },
      },
      include: [
        {
          model: Wallet,
          as: "receiverWallet",
          attributes: ["id", "userId", "organizationId", "currency"],
          include: [
            {
              model: User,
              as: "user",
              attributes: ["id", "firstName", "lastName", "email", "phone"],
              include: [
                {
                  model: Profile,
                  as: "profile",
                  attributes: ["profileImage"],
                },
              ],
              required: false,
            },
            {
              model: Organization,
              as: "organization",
              attributes: ["id", "name", "email", "contactPhone"],
              required: false,
            },
          ],
        },
      ],
      order: [["createdAt", "DESC"]],
    });

    // Group transactions by receiver and get the most recent one for each
    const receiverMap = new Map();

    for (const transaction of transactions) {
      const receiverWallet = (transaction as any).receiverWallet;
      if (!receiverWallet) continue;

      const receiverId = receiverWallet.userId || receiverWallet.organizationId;
      if (!receiverId) continue;

      // Only keep the first (most recent) transaction for each receiver
      if (!receiverMap.has(receiverId)) {
        const receiver = receiverWallet.user || receiverWallet.organization;
        if (!receiver) continue;

        const profileImage = receiver.profile?.profileImage ||
          (receiverWallet.userId ? null : receiver.profile?.logo) ||
          null;

        receiverMap.set(receiverId, {
          receiverId,
          receiverType: receiverWallet.userId ? "user" : "organization",
          receiverName: receiverWallet.userId
            ? `${receiver.firstName} ${receiver.lastName}`
            : receiver.name,
          receiverPhone: receiverWallet.userId
            ? receiver.phone
            : receiver.contactPhone || null,
          receiverEmail: receiver.email || null,
          receiverProfileImage: profileImage,
          lastTransactionId: transaction.id,
          lastTransactionDate: (transaction as any).createdAt,
          lastTransactionAmount: parseFloat(transaction.amount.toString()),
          lastTransactionDescription: (transaction as any).description || null,
          lastTransactionType: transaction.type,
        });
      }
    }

    // Convert map to array and limit results
    const recentSends = Array.from(receiverMap.values()).slice(
      0,
      parseInt(limit as string),
    );

    res.status(200).json({
      success: true,
      data: recentSends,
    });
  } catch (error) {
    console.error("Get recent sends error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Get contact transaction stats
const getContactStats = async (req: Request, res: Response): Promise<void> => {
  try {
    const { walletId } = req.params;
    const { contactId } = req.query;

    const wallet = walletId ? await findReadableWallet(req, walletId) : null;
    if (!wallet) {
      res.status(404).json({ success: false, message: 'Wallet not found' });
      return;
    }

    if (!contactId) {
      res.status(400).json({ success: false, message: 'Contact ID is required' });
      return;
    }

    // A contact can hold more than one wallet; any of them counts.
    const contactWallets = await Wallet.findAll({ where: { userId: String(contactId) }, attributes: ['id'] });
    const contactWalletIds = contactWallets.map((w: any) => w.id);

    if (contactWalletIds.length === 0) {
      res.status(200).json({
        success: true,
        data: {
          totalSent: 0,
          totalReceived: 0
        }
      });
      return;
    }

    // Calculate total sent to contact
    const totalSent = await TransactionModel.sum('amount', {
      where: {
        senderWalletId: wallet.id,
        receiverWalletId: { [Op.in]: contactWalletIds },
        status: 'completed'
      }
    });

    // Calculate total received from contact
    const totalReceived = await TransactionModel.sum('amount', {
      where: {
        senderWalletId: { [Op.in]: contactWalletIds },
        receiverWalletId: wallet.id,
        status: 'completed'
      }
    });

    res.status(200).json({
      success: true,
      data: {
        totalSent: totalSent || 0,
        totalReceived: totalReceived || 0
      }
    });

  } catch (error) {
    console.error('Get contact stats error:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
};

// Get all wallet restrictions (admin only)
const getAllRestrictions = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user?.isAdmin) {
      res.status(403).json({
        success: false,
        message: "Only admins can access all restrictions",
      });
      return;
    }

    const {
      page = 1,
      limit = 20,
      search = "",
      categoryId = "",
      sortBy = "updatedAt",
      sortDirection = "desc",
    } = req.query;

    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.max(1, Number(limit) || 20);
    const normalizedSortBy = String(sortBy);
    const normalizedSortDirection =
      String(sortDirection).toLowerCase() === "asc" ? "asc" : "desc";

    const models = req.app.get("models") as typeof database_models;
    const whereClause: any = {};

    if (categoryId && categoryId !== "all") {
      whereClause.categoryId = categoryId;
    }

    // Get all restrictions with wallet and category info
    const restrictions = await models.WalletRestriction.findAll({
      where: whereClause,
      include: [
        {
          model: models.Category,
          as: "category",
          attributes: ["id", "name", "description"],
          required: true,
        },
        {
          model: models.Wallet,
          as: "wallet",
          attributes: ["id", "userId", "organizationId", "groupId"],
          include: [
            {
              model: models.User,
              as: "user",
              attributes: ["id", "firstName", "lastName", "email"],
              required: false,
            },
            {
              model: models.Organization,
              as: "organization",
              attributes: ["id", "name", "email"],
              required: false,
            },
            {
              model: models.Group,
              as: "group",
              attributes: ["id", "name"],
              required: false,
            },
          ],
          required: true,
        },
      ],
      order: [[normalizedSortBy, normalizedSortDirection]],
    });

    // Get usage statistics for each restriction
    const restrictionIds = restrictions.map((r) => r.id);
    const transactionUsage = await models.Transaction.findAll({
      where: {
        categoryId: {
          [Op.in]: restrictions.map((r) => r.categoryId),
        },
        status: "completed",
      },
      attributes: [
        [fn("COUNT", col("id")), "transactionCount"],
        [col("categoryId"), "categoryId"],
      ],
      group: ["categoryId"],
      raw: true,
    });

    const usageMap = new Map<string, number>();
    (transactionUsage as any[]).forEach((usage) => {
      usageMap.set(usage.categoryId, Number(usage.transactionCount || 0));
    });

    // Normalize restrictions with wallet owner info
    const normalizedRestrictions = restrictions.map((restriction: any) => {
      const wallet = restriction.wallet;
      let ownerName = "Unknown";
      let walletOwnerType: "user" | "organization" | "action" = "action";

      if (wallet.userId && wallet.user) {
        walletOwnerType = "user";
        ownerName =
          `${wallet.user.firstName || ""} ${wallet.user.lastName || ""}`.trim();
        if (!ownerName) ownerName = wallet.user.email || "User";
      } else if (wallet.organizationId && wallet.organization) {
        walletOwnerType = "organization";
        ownerName =
          wallet.organization.name ||
          wallet.organization.email ||
          "Organization";
      } else if (wallet.groupId && wallet.group) {
        walletOwnerType = "action";
        ownerName = wallet.group.name || "Action";
      }

      const amount = Number(restriction.amount || 0);
      const usedAmount = 0; // TODO: Calculate from transactions
      const remainingAmount = Math.max(0, amount - usedAmount);
      const transactionCount = usageMap.get(restriction.categoryId) || 0;

      return {
        id: restriction.id,
        walletId: restriction.walletId,
        walletOwner: ownerName,
        walletOwnerType,
        categoryId: restriction.categoryId,
        categoryName: restriction.category?.name || "Unknown",
        categoryDescription: restriction.category?.description || "",
        amount,
        usedAmount,
        remainingAmount,
        transactionCount,
        createdAt: restriction.createdAt,
        updatedAt: restriction.updatedAt,
      };
    });

    // Apply search filter
    const searchQuery = String(search).trim().toLowerCase();
    let filteredRestrictions = normalizedRestrictions;

    if (searchQuery) {
      filteredRestrictions = normalizedRestrictions.filter((restriction) => {
        return (
          restriction.walletOwner.toLowerCase().includes(searchQuery) ||
          restriction.categoryName.toLowerCase().includes(searchQuery) ||
          restriction.categoryDescription.toLowerCase().includes(searchQuery) ||
          restriction.id.toLowerCase().includes(searchQuery)
        );
      });
    }

    // Pagination
    const total = filteredRestrictions.length;
    const totalPages = Math.ceil(total / pageSize);
    const startIndex = (pageNumber - 1) * pageSize;
    const paginatedRestrictions = filteredRestrictions.slice(
      startIndex,
      startIndex + pageSize,
    );

    // Statistics
    const totalRestrictions = filteredRestrictions.length;
    const activeRestrictions = filteredRestrictions.filter(
      (r) => r.remainingAmount > 0,
    ).length;
    const exhaustedRestrictions = filteredRestrictions.filter(
      (r) => r.remainingAmount === 0,
    ).length;
    const unusedRestrictions = filteredRestrictions.filter(
      (r) => r.usedAmount === 0,
    ).length;
    const totalAllocated = filteredRestrictions.reduce(
      (sum, r) => sum + r.amount,
      0,
    );
    const totalUsed = filteredRestrictions.reduce(
      (sum, r) => sum + r.usedAmount,
      0,
    );
    const totalRemaining = filteredRestrictions.reduce(
      (sum, r) => sum + r.remainingAmount,
      0,
    );

    res.status(200).json({
      success: true,
      data: paginatedRestrictions,
      statistics: {
        total: totalRestrictions,
        active: activeRestrictions,
        exhausted: exhaustedRestrictions,
        unused: unusedRestrictions,
        totalAllocated,
        totalUsed,
        totalRemaining,
      },
      pagination: {
        total,
        page: pageNumber,
        limit: pageSize,
        totalPages,
      },
    });
  } catch (error) {
    console.error("Get all restrictions error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

/**
 * Ownership guard for wallet restrictions (self-service).
 * A user may manage restrictions on a wallet they own — their personal wallet
 * or a wallet belonging to their organization. Admins bypass the check.
 * Returns true when access is allowed; otherwise writes a 403 and returns false.
 */
const canManageWalletRestrictions = (
  req: Request,
  res: Response,
  wallet: { userId?: string | null; organizationId?: string | null },
): boolean => {
  const user = (req as AuthRequest).user;
  if (!user) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return false;
  }
  const ownsWallet =
    user.isAdmin ||
    (!!wallet.userId && wallet.userId === user.id) ||
    (!!wallet.organizationId &&
      !!user.organizationId &&
      wallet.organizationId === user.organizationId);

  if (!ownsWallet) {
    res.status(403).json({
      success: false,
      message: "You are not allowed to manage restrictions on this wallet",
    });
    return false;
  }
  return true;
};

/**
 * Create a new wallet restriction
 * POST /api/v1/transactions/restrictions
 */
export const createRestriction: RequestHandler = async (req, res) => {
  try {
    const { walletId, categoryId, amount } = req.body;

    // Validate required fields
    if (!walletId || !categoryId || amount === undefined) {
      res.status(400).json({
        success: false,
        message: "walletId, categoryId, and amount are required",
      });
      return;
    }

    // Validate amount
    const restrictionAmount = Number(amount);
    if (isNaN(restrictionAmount) || restrictionAmount <= 0) {
      res.status(400).json({
        success: false,
        message: "Amount must be a positive number",
      });
      return;
    }

    const models = req.app.get("models") as typeof database_models;

    // Verify wallet exists
    const wallet = await models.Wallet.findByPk(walletId);
    if (!wallet) {
      res.status(404).json({
        success: false,
        message: "Wallet not found",
      });
      return;
    }

    // Only the wallet owner (or an admin) may add restrictions
    if (!canManageWalletRestrictions(req, res, wallet)) return;

    // Verify category exists
    const category = await models.Category.findByPk(categoryId);
    if (!category) {
      res.status(404).json({
        success: false,
        message: "Category not found",
      });
      return;
    }

    // Check if restriction already exists
    const existingRestriction = await models.WalletRestriction.findOne({
      where: { walletId, categoryId },
    });

    if (existingRestriction) {
      res.status(409).json({
        success: false,
        message: "Restriction already exists for this wallet and category",
      });
      return;
    }

    // Cap: reserved funds (existing restrictions + this one) may not exceed the balance
    const walletRestrictions = await models.WalletRestriction.findAll({
      where: { walletId },
    });
    const alreadyReserved = walletRestrictions.reduce(
      (sum, r) => sum + parseFloat(r.amount.toString()),
      0,
    );
    const walletBalance = parseFloat(wallet.balance.toString());
    if (alreadyReserved + restrictionAmount > walletBalance) {
      res.status(400).json({
        success: false,
        message: `Reserved funds would exceed your balance. Available to reserve: ${
          walletBalance - alreadyReserved
        }`,
        availableToReserve: walletBalance - alreadyReserved,
      });
      return;
    }

    // Create restriction
    const restriction = await models.WalletRestriction.create({
      walletId,
      categoryId,
      amount: restrictionAmount,
    });

    // Fetch with associations for response
    const createdRestriction = await models.WalletRestriction.findByPk(
      restriction.id,
      {
        include: [
          {
            model: models.Category,
            as: "category",
            attributes: ["id", "name", "description"],
          },
          {
            model: models.Wallet,
            as: "wallet",
            attributes: ["id", "userId", "organizationId", "groupId"],
            include: [
              {
                model: models.User,
                as: "user",
                attributes: ["id", "firstName", "lastName", "email"],
                required: false,
              },
              {
                model: models.Organization,
                as: "organization",
                attributes: ["id", "name", "email"],
                required: false,
              },
              {
                model: models.Group,
                as: "group",
                attributes: ["id", "name"],
                required: false,
              },
            ],
          },
        ],
      },
    );

    res.status(201).json({
      success: true,
      message: "Restriction created successfully",
      data: createdRestriction,
    });
  } catch (error: any) {
    console.error("Create restriction error:", error);
    console.error("Error details:", {
      message: error.message,
      stack: error.stack,
      name: error.name,
    });
    res.status(500).json({
      success: false,
      message: error.message || "Internal server error",
    });
  }
};

/**
 * Update a wallet restriction
 * PUT /api/v1/transactions/restrictions/:id
 */
export const updateRestriction: RequestHandler = async (req, res) => {
  try {
    const { id } = req.params;
    const { amount } = req.body;

    if (amount === undefined) {
      res.status(400).json({
        success: false,
        message: "Amount is required",
      });
      return;
    }

    const restrictionAmount = Number(amount);
    if (isNaN(restrictionAmount) || restrictionAmount <= 0) {
      res.status(400).json({
        success: false,
        message: "Amount must be a positive number",
      });
      return;
    }

    const models = req.app.get("models") as typeof database_models;

    const restriction = await models.WalletRestriction.findByPk(id as string);
    if (!restriction) {
      res.status(404).json({
        success: false,
        message: "Restriction not found",
      });
      return;
    }

    // Only the wallet owner (or an admin) may change restrictions
    const ownerWallet = await models.Wallet.findByPk(restriction.walletId);
    if (!ownerWallet) {
      res.status(404).json({ success: false, message: "Wallet not found" });
      return;
    }
    if (!canManageWalletRestrictions(req, res, ownerWallet)) return;

    // Increase-only: a reserved amount may be raised but never lowered by the owner.
    // (Spending within the category still reduces it automatically at transfer time.)
    const currentAmount = parseFloat(restriction.amount.toString());
    const isAdmin = !!(req as AuthRequest).user?.isAdmin;
    if (!isAdmin && restrictionAmount < currentAmount) {
      res.status(400).json({
        success: false,
        message: `Reserved funds can only be increased, not reduced. Currently reserved: ${currentAmount}`,
        currentAmount,
      });
      return;
    }

    // Cap: reserved funds across all restrictions (with this new amount) may not exceed the balance
    const siblingRestrictions = await models.WalletRestriction.findAll({
      where: { walletId: restriction.walletId },
    });
    const otherReserved = siblingRestrictions
      .filter((r) => r.id !== restriction.id)
      .reduce((sum, r) => sum + parseFloat(r.amount.toString()), 0);
    const ownerBalance = parseFloat(ownerWallet.balance.toString());
    if (otherReserved + restrictionAmount > ownerBalance) {
      res.status(400).json({
        success: false,
        message: `Reserved funds would exceed your balance. Available to reserve: ${
          ownerBalance - otherReserved
        }`,
        availableToReserve: ownerBalance - otherReserved,
      });
      return;
    }

    // Update restriction
    await restriction.update({ amount: restrictionAmount });

    // Fetch with associations for response
    const updatedRestriction = await models.WalletRestriction.findByPk(id as string, {
      include: [
        {
          model: models.Category,
          as: "category",
          attributes: ["id", "name", "description"],
        },
        {
          model: models.Wallet,
          as: "wallet",
          attributes: ["id", "userId", "organizationId", "groupId"],
          include: [
            {
              model: models.User,
              as: "user",
              attributes: ["id", "firstName", "lastName", "email"],
              required: false,
            },
            {
              model: models.Organization,
              as: "organization",
              attributes: ["id", "name", "email"],
              required: false,
            },
            {
              model: models.Group,
              as: "group",
              attributes: ["id", "name"],
              required: false,
            },
          ],
        },
      ],
    });

    res.status(200).json({
      success: true,
      message: "Restriction updated successfully",
      data: updatedRestriction,
    });
  } catch (error) {
    console.error("Update restriction error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

/**
 * Delete a wallet restriction
 * DELETE /api/v1/transactions/restrictions/:id
 */
export const deleteRestriction: RequestHandler = async (req, res) => {
  try {
    const { id } = req.params;

    const models = req.app.get("models") as typeof database_models;

    const restriction = await models.WalletRestriction.findByPk(id as string);
    if (!restriction) {
      res.status(404).json({
        success: false,
        message: "Restriction not found",
      });
      return;
    }

    // Only the wallet owner (or an admin) may delete restrictions
    const ownerWallet = await models.Wallet.findByPk(restriction.walletId);
    if (!ownerWallet) {
      res.status(404).json({ success: false, message: "Wallet not found" });
      return;
    }
    if (!canManageWalletRestrictions(req, res, ownerWallet)) return;

    // Reserved funds cannot be released by the owner — restrictions are increase-only.
    // Admins retain the ability to remove them for support/cleanup.
    if (!(req as AuthRequest).user?.isAdmin) {
      res.status(403).json({
        success: false,
        message: "Reserved funds cannot be released. Restrictions can only be increased.",
      });
      return;
    }

    // Check if restriction has been used in transactions
    const transactionCount = await models.Transaction.count({
      where: {
        [Op.or]: [
          { senderWalletId: restriction.walletId },
          { receiverWalletId: restriction.walletId },
        ],
        categoryId: restriction.categoryId,
        status: "completed",
      },
    });

    if (transactionCount > 0) {
      res.status(409).json({
        success: false,
        message: `Cannot delete restriction. It has been used in ${transactionCount} completed transaction(s).`,
      });
      return;
    }

    // Delete restriction
    await restriction.destroy();

    res.status(200).json({
      success: true,
      message: "Restriction deleted successfully",
    });
  } catch (error) {
    console.error("Delete restriction error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
    return;
  }
};

/**
 * Resolve a sender identity (wallet id, or user/org id) to an active wallet id.
 * Returns the wallet id, or null if it can't be resolved.
 */
const resolveSenderWalletId = async (
  models: typeof database_models,
  body: {
    senderWalletId?: string;
    senderUserId?: string;
    senderOrganizationId?: string;
  },
): Promise<string | null> => {
  if (body.senderWalletId) {
    const w = await models.Wallet.findByPk(body.senderWalletId);
    return w ? w.id : null;
  }
  const where = body.senderUserId
    ? { userId: body.senderUserId }
    : body.senderOrganizationId
      ? { organizationId: body.senderOrganizationId }
      : null;
  if (!where) return null;
  const wallet = await models.Wallet.findOne({ where });
  return wallet ? wallet.id : null;
};

const INCOMING_RULE_INCLUDE = [
  {
    model: Category,
    as: "category",
    attributes: ["id", "name", "description"],
  },
  {
    model: Wallet,
    as: "senderWallet",
    attributes: ["id", "userId", "organizationId"],
    include: [
      {
        model: User,
        as: "user",
        attributes: ["id", "firstName", "lastName", "email"],
        required: false,
      },
      {
        model: Organization,
        as: "organization",
        attributes: ["id", "name", "email"],
        required: false,
      },
    ],
  },
];

/**
 * List a wallet's incoming rules.
 * GET /api/v1/transactions/wallet/:walletId/incoming-rules
 */
export const getWalletIncomingRules: RequestHandler = async (req, res) => {
  try {
    const { walletId } = req.params;
    if (!walletId || walletId === "undefined" || walletId === "null") {
      res.status(400).json({ success: false, message: "Valid walletId is required" });
      return;
    }
    const models = req.app.get("models") as typeof database_models;

    const wallet = await models.Wallet.findByPk(walletId);
    if (!wallet) {
      res.status(404).json({ success: false, message: "Wallet not found" });
      return;
    }
    if (!canManageWalletRestrictions(req, res, wallet)) return;

    const rules = await models.WalletIncomingRule.findAll({
      where: { walletId },
      include: INCOMING_RULE_INCLUDE as any,
      order: [["createdAt", "DESC"]],
    });

    res.status(200).json({ success: true, data: rules });
  } catch (error: any) {
    console.error("Get incoming rules error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

/**
 * Distinct senders (users/orgs) that have sent money to this wallet — used to
 * populate the "Add rule" picker.
 * GET /api/v1/transactions/wallet/:walletId/incoming-senders
 */
export const getIncomingSenders: RequestHandler = async (req, res) => {
  try {
    const { walletId } = req.params;
    if (!walletId || walletId === "undefined" || walletId === "null") {
      res.status(400).json({ success: false, message: "Valid walletId is required" });
      return;
    }
    const models = req.app.get("models") as typeof database_models;

    const wallet = await models.Wallet.findByPk(walletId);
    if (!wallet) {
      res.status(404).json({ success: false, message: "Wallet not found" });
      return;
    }
    if (!canManageWalletRestrictions(req, res, wallet)) return;

    // Recent completed incoming transfers, newest first; de-duplicate by sender wallet.
    const incoming = await models.Transaction.findAll({
      where: { receiverWalletId: walletId, status: "completed" },
      attributes: ["senderWalletId", "createdAt"],
      order: [["createdAt", "DESC"]],
      limit: 200,
      include: [
        {
          model: models.Wallet,
          as: "senderWallet",
          attributes: ["id", "userId", "organizationId"],
          include: [
            {
              model: models.User,
              as: "user",
              attributes: ["id", "firstName", "lastName", "email"],
              required: false,
            },
            {
              model: models.Organization,
              as: "organization",
              attributes: ["id", "name", "email"],
              required: false,
            },
          ],
        },
      ],
    });

    const seen = new Set<string>();
    const senders: any[] = [];
    for (const tx of incoming as any[]) {
      const sw = tx.senderWallet;
      if (!sw || !sw.id || sw.id === walletId || seen.has(sw.id)) continue;
      // Account-to-account only: must be a real user or organization wallet
      if (!sw.userId && !sw.organizationId) continue;
      seen.add(sw.id);
      senders.push({
        senderWalletId: sw.id,
        type: sw.organizationId ? "organization" : "user",
        userId: sw.userId || null,
        organizationId: sw.organizationId || null,
        name: sw.organization
          ? sw.organization.name
          : `${sw.user?.firstName || ""} ${sw.user?.lastName || ""}`.trim() || "Unknown",
        source: "recent",
      });
    }

    // Also include the owner's contacts (users), so a rule can be pre-set before
    // that person has sent any money. Contacts are user-to-user in this app.
    if (wallet.userId) {
      const contacts = await models.Contact.findAll({
        where: {
          status: "active",
          [Op.or]: [{ userAId: wallet.userId }, { userBId: wallet.userId }],
        },
        include: [
          {
            model: models.User,
            as: "userA",
            attributes: ["id", "firstName", "lastName"],
            include: [{ model: models.Wallet, as: "wallet", attributes: ["id"], required: false }],
          },
          {
            model: models.User,
            as: "userB",
            attributes: ["id", "firstName", "lastName"],
            include: [{ model: models.Wallet, as: "wallet", attributes: ["id"], required: false }],
          },
        ],
      });

      for (const ct of contacts as any[]) {
        const other = ct.userAId === wallet.userId ? ct.userB : ct.userA;
        const sw = other?.wallet;
        if (!other || !sw?.id || sw.id === walletId || seen.has(sw.id)) continue;
        seen.add(sw.id);
        senders.push({
          senderWalletId: sw.id,
          type: "user",
          userId: other.id,
          organizationId: null,
          name: `${other.firstName || ""} ${other.lastName || ""}`.trim() || "Contact",
          source: "contact",
        });
      }
    }

    res.status(200).json({ success: true, data: senders });
  } catch (error: any) {
    console.error("Get incoming senders error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

/**
 * Create an incoming rule.
 * POST /api/v1/transactions/incoming-rules
 * body: { walletId, categoryId, cap?, senderWalletId | senderUserId | senderOrganizationId }
 */
export const createIncomingRule: RequestHandler = async (req, res) => {
  try {
    const { walletId, categoryId, cap } = req.body;
    if (!walletId || !categoryId) {
      res.status(400).json({ success: false, message: "walletId and categoryId are required" });
      return;
    }

    const models = req.app.get("models") as typeof database_models;

    const wallet = await models.Wallet.findByPk(walletId);
    if (!wallet) {
      res.status(404).json({ success: false, message: "Wallet not found" });
      return;
    }
    if (!canManageWalletRestrictions(req, res, wallet)) return;

    const senderWalletId = await resolveSenderWalletId(models, req.body);
    if (!senderWalletId) {
      res.status(400).json({ success: false, message: "Could not resolve the sender's wallet" });
      return;
    }
    if (senderWalletId === walletId) {
      res.status(400).json({ success: false, message: "You cannot create a rule for your own wallet" });
      return;
    }

    const category = await models.Category.findByPk(categoryId);
    if (!category) {
      res.status(404).json({ success: false, message: "Category not found" });
      return;
    }

    // Optional cap must be a positive number when provided
    let capValue: number | null = null;
    if (cap !== undefined && cap !== null && cap !== "") {
      capValue = Number(cap);
      if (isNaN(capValue) || capValue <= 0) {
        res.status(400).json({ success: false, message: "Cap must be a positive number" });
        return;
      }
    }

    const existing = await models.WalletIncomingRule.findOne({
      where: { walletId, senderWalletId },
    });
    if (existing) {
      res.status(409).json({
        success: false,
        message: "A rule for this sender already exists. Edit it instead.",
      });
      return;
    }

    const rule = await models.WalletIncomingRule.create({
      walletId,
      senderWalletId,
      categoryId,
      cap: capValue,
    });

    const created = await models.WalletIncomingRule.findByPk(rule.id, {
      include: INCOMING_RULE_INCLUDE as any,
    });

    res.status(201).json({
      success: true,
      message: "Incoming rule created",
      data: created,
    });
  } catch (error: any) {
    console.error("Create incoming rule error:", error);
    res.status(500).json({ success: false, message: error.message || "Internal server error" });
  }
};

/**
 * Update an incoming rule (category, cap, and/or active state).
 * PUT /api/v1/transactions/incoming-rules/:id
 */
export const updateIncomingRule: RequestHandler = async (req, res) => {
  try {
    const { id } = req.params;
    const { categoryId, cap, isActive } = req.body;

    const models = req.app.get("models") as typeof database_models;

    const rule = await models.WalletIncomingRule.findByPk(id as string);
    if (!rule) {
      res.status(404).json({ success: false, message: "Rule not found" });
      return;
    }

    const ownerWallet = await models.Wallet.findByPk(rule.walletId);
    if (!ownerWallet) {
      res.status(404).json({ success: false, message: "Wallet not found" });
      return;
    }
    if (!canManageWalletRestrictions(req, res, ownerWallet)) return;

    const updates: any = {};

    if (categoryId !== undefined) {
      const category = await models.Category.findByPk(categoryId);
      if (!category) {
        res.status(404).json({ success: false, message: "Category not found" });
        return;
      }
      updates.categoryId = categoryId;
    }

    if (cap !== undefined) {
      if (cap === null || cap === "") {
        updates.cap = null;
      } else {
        const capValue = Number(cap);
        if (isNaN(capValue) || capValue <= 0) {
          res.status(400).json({ success: false, message: "Cap must be a positive number" });
          return;
        }
        updates.cap = capValue;
      }
    }

    if (isActive !== undefined) updates.isActive = !!isActive;

    await rule.update(updates);

    const updated = await models.WalletIncomingRule.findByPk(id as string, {
      include: INCOMING_RULE_INCLUDE as any,
    });

    res.status(200).json({ success: true, message: "Incoming rule updated", data: updated });
  } catch (error: any) {
    console.error("Update incoming rule error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

/**
 * Delete an incoming rule. This only stops future auto-filing; money already
 * filed into category envelopes is untouched.
 * DELETE /api/v1/transactions/incoming-rules/:id
 */
export const deleteIncomingRule: RequestHandler = async (req, res) => {
  try {
    const { id } = req.params;
    const models = req.app.get("models") as typeof database_models;

    const rule = await models.WalletIncomingRule.findByPk(id as string);
    if (!rule) {
      res.status(404).json({ success: false, message: "Rule not found" });
      return;
    }

    const ownerWallet = await models.Wallet.findByPk(rule.walletId);
    if (!ownerWallet) {
      res.status(404).json({ success: false, message: "Wallet not found" });
      return;
    }
    if (!canManageWalletRestrictions(req, res, ownerWallet)) return;

    await rule.destroy();
    res.status(200).json({ success: true, message: "Incoming rule removed" });
  } catch (error: any) {
    console.error("Delete incoming rule error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

// Create a payment request
const createPaymentRequest = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const {
      recipientId,
      amount,
      note,
      allowEditAmount = false,
      currency = "RWF"
    } = req.body;

    const senderId = req.user.id;

    if (!recipientId || !amount) {
      res.status(400).json({
        success: false,
        message: "Recipient and amount are required",
      });
      return;
    }

    if (amount <= 0) {
      res.status(400).json({
        success: false,
        message: "Amount must be greater than 0",
      });
      return;
    }

    if (recipientId === senderId) {
      res.status(400).json({
        success: false,
        message: "You cannot request money from yourself",
      });
      return;
    }

    // Verify recipient exists
    const recipient = await User.findByPk(recipientId);
    if (!recipient) {
      res.status(404).json({
        success: false,
        message: "Recipient not found",
      });
      return;
    }

    // Check for duplicate requests in the last minute
    const oneMinuteAgo = new Date(Date.now() - 60000);
    const recentRequest = await PaymentRequest.findOne({
      where: {
        senderId,
        recipientId,
        amount: parseFloat(amount),
        createdAt: { [Op.gte]: oneMinuteAgo },
        status: "pending"
      }
    });

    if (recentRequest) {
      res.status(400).json({
        success: false,
        message: "A similar request was recently sent. Please wait.",
      });
      return;
    }

    // Create the request
    const paymentRequest = await PaymentRequest.create({
      senderId,
      recipientId,
      amount: parseFloat(amount),
      currency,
      note,
      allowEditAmount,
      status: "pending"
    });

    // Notify the recipient
    const sender = await User.findByPk(senderId);
    const senderName = sender ? `${sender.firstName} ${sender.lastName}` : "Someone";

    await notifyPaymentRequestReceived(
      req.app,
      recipientId,
      paymentRequest.id,
      paymentRequest.amount,
      paymentRequest.currency,
      senderName,
      note
    );

    res.status(201).json({
      success: true,
      message: "Payment request sent successfully",
      data: paymentRequest
    });
  } catch (error) {
    console.error("Create payment request error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

const MAX_REQUEST_RECIPIENTS = 20;

/**
 * Asks several people for money at once, all or nothing: every request is created in one
 * transaction, so a failure never leaves half the group asked and a retry can't double-ask.
 * Each recipient carries their own amount (the client splits a total into whole francs).
 * Requests made together share a groupId so the Requests page can show them as one row.
 */
const createPaymentRequestBatch = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const senderId = req.user.id;
    const { recipients, note, allowEditAmount = false, currency = "RWF" } = req.body || {};

    if (!Array.isArray(recipients) || recipients.length === 0) {
      res.status(400).json({ success: false, message: "Choose at least one person to ask" });
      return;
    }
    if (recipients.length > MAX_REQUEST_RECIPIENTS) {
      res.status(400).json({ success: false, message: `You can ask up to ${MAX_REQUEST_RECIPIENTS} people at once` });
      return;
    }

    const items = recipients.map((r: any) => ({ recipientId: String(r?.recipientId || ""), amount: Number(r?.amount) }));
    const ids = items.map((i: { recipientId: string }) => i.recipientId);
    if (ids.some((id: string) => !id) || new Set(ids).size !== ids.length) {
      res.status(400).json({ success: false, message: "Each person can only be asked once per request" });
      return;
    }
    if (ids.includes(senderId)) {
      res.status(400).json({ success: false, message: "You cannot request money from yourself" });
      return;
    }

    const people = await User.findAll({ where: { id: { [Op.in]: ids } }, attributes: ["id", "firstName", "lastName"] });
    const nameOf = new Map(people.map((p: any) => [p.id, `${p.firstName} ${p.lastName}`.trim()]));
    if (people.length !== ids.length) {
      res.status(404).json({ success: false, message: "One of the people you chose can no longer be found" });
      return;
    }

    for (const item of items) {
      const valid = Number.isFinite(item.amount) && item.amount > 0 && Math.round(item.amount * 100) === item.amount * 100;
      if (!valid) {
        res.status(400).json({ success: false, message: `Enter a valid amount for ${nameOf.get(item.recipientId)}` });
        return;
      }
    }

    // Same guard as single requests: an identical pending request in the last minute.
    const recent = await PaymentRequest.findAll({
      where: {
        senderId,
        recipientId: { [Op.in]: ids },
        status: "pending",
        createdAt: { [Op.gte]: new Date(Date.now() - 60000) },
      },
      attributes: ["recipientId", "amount"],
    });
    const duplicate = items.find((item: { recipientId: string; amount: number }) =>
      recent.some((r: any) => r.recipientId === item.recipientId && Number(r.amount) === item.amount),
    );
    if (duplicate) {
      res.status(400).json({
        success: false,
        message: `You just asked ${nameOf.get(duplicate.recipientId)} for this. Please wait a minute before asking again.`,
      });
      return;
    }

    const groupId = items.length > 1 ? crypto.randomUUID() : null;
    const created = await TransactionModel.sequelize!.transaction(async (t) =>
      PaymentRequest.bulkCreate(
        items.map((item: { recipientId: string; amount: number }) => ({
          senderId,
          recipientId: item.recipientId,
          amount: item.amount,
          currency,
          note: note || null,
          allowEditAmount: !!allowEditAmount,
          status: "pending" as const,
          groupId,
        })),
        { transaction: t, returning: true },
      ),
    );

    // Notifications only after every request exists; one failing never undoes the others.
    const sender = await User.findByPk(senderId, { attributes: ["firstName", "lastName"] });
    const senderName = sender ? `${sender.firstName} ${sender.lastName}` : "Someone";
    await Promise.allSettled(
      created.map((request: any) =>
        notifyPaymentRequestReceived(req.app, request.recipientId, request.id, Number(request.amount), request.currency, senderName, note),
      ),
    );

    // Put each ask in the chat with that person, the same card an ask made inside a chat gets.
    await Promise.allSettled(
      created.map((request: any) =>
        postToRequestChat(req.app, senderId, request.recipientId, {
          kind: "card",
          payload: {
            type: "money_request",
            requestId: request.id,
            amount: Number(request.amount),
            currency: request.currency,
            note: note || "",
            status: "pending",
            allowEditAmount: !!allowEditAmount,
            senderId,
            recipientId: request.recipientId,
            senderName,
            recipientName: nameOf.get(request.recipientId),
            timestamp: new Date(request.createdAt || Date.now()).toISOString(),
          },
        }),
      ),
    );

    res.status(201).json({
      success: true,
      message: items.length === 1 ? "Payment request sent" : `Payment requests sent to ${items.length} people`,
      data: { groupId, requests: created },
    });
  } catch (error) {
    console.error("Create payment request batch error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

/**
 * Expires overdue requests before a read, so lists and links never show a request as
 * payable once its 30 days are up, even between runs of the hourly job. Never fails the read.
 */
const expireOverdueBeforeRead = async (req: Request) => {
  try {
    await expireStalePaymentRequests(req.app);
  } catch (error) {
    console.error("Expiring overdue payment requests failed:", error);
  }
};

// Get payment requests for the authenticated user
const getUserPaymentRequests = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const userId = req.user.id;
    const { type = "received", tab } = req.query; // legacy: type=sent|received; new: tab
    await expireOverdueBeforeRead(req);
    const people = ["sender", "recipient"].map((as) => ({
      model: User,
      as,
      attributes: ["id", "firstName", "lastName", "email"],
      include: [{ model: Profile, as: "profile", attributes: ["profileImage"] }],
    }));

    if (!tab) {
      const requests = await PaymentRequest.findAll({
        where: type === "sent" ? { senderId: userId } : { recipientId: userId },
        include: people,
        order: [["createdAt", "DESC"]],
      });
      res.status(200).json({ success: true, data: requests });
      return;
    }

    // to_pay: waiting on me. requested: I'm waiting on someone. history: everything settled.
    const tabWhere: Record<string, any> = {
      to_pay: { recipientId: userId, status: "pending" },
      requested: { senderId: userId, status: "pending" },
      history: {
        [Op.or]: [{ senderId: userId }, { recipientId: userId }],
        status: { [Op.ne]: "pending" },
      },
    };
    const where = tabWhere[String(tab)];
    if (!where) {
      res.status(400).json({ success: false, message: `Unknown tab "${tab}"` });
      return;
    }

    const page = Math.max(1, parseInt(String(req.query.page ?? 1), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? 10), 10) || 10));

    const [{ count, rows }, toPay, requested, toPayAmount, requestedAmount] = await Promise.all([
      PaymentRequest.findAndCountAll({
        where,
        include: people,
        // Settled requests sort by when they were settled.
        order: [[tab === "history" ? "updatedAt" : "createdAt", "DESC"]],
        limit,
        offset: (page - 1) * limit,
        distinct: true,
      }),
      PaymentRequest.count({ where: tabWhere.to_pay }),
      PaymentRequest.count({ where: tabWhere.requested }),
      PaymentRequest.sum("amount", { where: tabWhere.to_pay }),
      PaymentRequest.sum("amount", { where: tabWhere.requested }),
    ]);

    res.status(200).json({
      success: true,
      data: rows,
      pagination: { page, limit, total: count, totalPages: Math.max(1, Math.ceil(count / limit)) },
      counts: { toPay, requested },
      // Sums of everything waiting, across all pages (amounts in the requests' currency).
      totals: { toPay: Number(toPayAmount) || 0, requested: Number(requestedAmount) || 0 },
    });
  } catch (error) {
    console.error("Get payment requests error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Get a single payment request by ID
const getPaymentRequestById = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params;
    const userId = req.user.id;
    await expireOverdueBeforeRead(req);

    const request = await PaymentRequest.findByPk(id as string, {
      include: [
        { 
          model: User, 
          as: "sender", 
          attributes: ["id", "firstName", "lastName", "email"],
          include: [{ model: Profile, as: "profile", attributes: ["profileImage"] }] 
        },
        { 
          model: User, 
          as: "recipient", 
          attributes: ["id", "firstName", "lastName", "email"],
          include: [{ model: Profile, as: "profile", attributes: ["profileImage"] }]
        }
      ]
    });

    if (!request) {
      res.status(404).json({
        success: false,
        message: "Payment request not found"
      });
      return;
    }

    // Verify user is either sender or recipient
    if (request.senderId !== userId && request.recipientId !== userId) {
      res.status(403).json({
        success: false,
        message: "You do not have permission to view this request"
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: request
    });
  } catch (error) {
    console.error("Get payment request by ID error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error"
    });
  }
};

// Accept a received payment request and process the payment
const acceptPaymentRequest = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  const dbTransaction = await TransactionModel.sequelize!.transaction();

  try {
    const { id } = req.params;
    const { pin, chatId, customAmount } = req.body;
    const userId = req.user.id; // The payer (recipient of the request)

    if (!pin) {
      await dbTransaction.rollback();
      res.status(400).json({ success: false, message: "PIN is required" });
      return;
    }

    if (!/^\d{4}$/.test(pin)) {
      await dbTransaction.rollback();
      res.status(400).json({ success: false, message: "PIN must be exactly 4 digits" });
      return;
    }

    // Lock the request for the whole payment so two accepts (double tap, two devices)
    // can't both see "pending" and pay it twice.
    const request = await PaymentRequest.findByPk(id as string, {
      transaction: dbTransaction,
      lock: dbTransaction.LOCK.UPDATE,
    });
    if (!request) {
      await dbTransaction.rollback();
      res.status(404).json({ success: false, message: "Payment request not found" });
      return;
    }

    if (request.recipientId !== userId) {
      await dbTransaction.rollback();
      res.status(403).json({ success: false, message: "Only the recipient can accept this request" });
      return;
    }

    if (request.status !== "pending") {
      await dbTransaction.rollback();
      res.status(400).json({ success: false, message: "Only pending requests can be accepted" });
      return;
    }

    if (isPaymentRequestExpired(request)) {
      await dbTransaction.rollback();
      res.status(400).json({ success: false, message: "This request has expired" });
      return;
    }

    // Verify payer's PIN
    const payer = await User.findByPk(userId, { transaction: dbTransaction });
    if (!payer) {
      await dbTransaction.rollback();
      res.status(404).json({ success: false, message: "User not found" });
      return;
    }

    if (!payer.hasPinSet || !payer.transactionPin) {
      await dbTransaction.rollback();
      res.status(403).json({
        success: false,
        message: "PIN not set up. Please set up your transaction PIN before making payments.",
        requiresPinSetup: true,
      });
      return;
    }

    if (payer.pinLockedUntil && payer.pinLockedUntil > new Date()) {
      const remainingTime = Math.ceil((payer.pinLockedUntil.getTime() - Date.now()) / 60000);
      await dbTransaction.rollback();
      res.status(429).json({
        success: false,
        message: `PIN is temporarily locked. Try again in ${remainingTime} minutes.`,
        lockedUntil: payer.pinLockedUntil,
        remainingMinutes: remainingTime,
      });
      return;
    }

    const isValidPin = await bcrypt.compare(pin, payer.transactionPin);
    if (!isValidPin) {
      const newAttempts = (payer.pinAttempts || 0) + 1;
      const maxAttempts = 5;
      const lockoutMinutes = 15;

      if (newAttempts >= maxAttempts) {
        const lockedUntil = new Date(Date.now() + lockoutMinutes * 60000);
        // Roll back first, then record the attempt on its own so the lockout actually sticks.
        await dbTransaction.rollback();
        await payer.update({ pinAttempts: newAttempts, pinLockedUntil: lockedUntil });
        res.status(429).json({
          success: false,
          message: `PIN verification failed. Account locked for ${lockoutMinutes} minutes due to too many failed attempts.`,
          attemptsRemaining: 0,
          lockedUntil,
          remainingMinutes: lockoutMinutes,
        });
        return;
      }

      await dbTransaction.rollback();
      await payer.update({ pinAttempts: newAttempts });
      res.status(400).json({
        success: false,
        message: `Invalid PIN. ${maxAttempts - newAttempts} attempts remaining.`,
        attemptsRemaining: maxAttempts - newAttempts,
      });
      return;
    }

    // Reset PIN attempts on success
    await payer.update({ pinAttempts: 0, pinLockedUntil: null }, { transaction: dbTransaction });

    // Use customAmount if the request allows it, otherwise use the original amount
    let amount = Number(request.amount);
    if (request.allowEditAmount && customAmount && Number(customAmount) > 0) {
      amount = Number(customAmount);
    }

    // Lock and fetch payer wallet (debit)
    const payerWallet = await Wallet.findOne({
      where: { userId, isActive: true },
      lock: dbTransaction.LOCK.UPDATE,
      transaction: dbTransaction,
    });

    if (!payerWallet) {
      await dbTransaction.rollback();
      res.status(404).json({ success: false, message: "Your wallet not found or inactive" });
      return;
    }

    // Account type rules: daily transfer limit (paying a request uses no paid feature)
    const { fee } = await quoteOutgoing({ senderWallet: payerWallet, amount, transaction: dbTransaction });
    const totalAmount = amount + fee;

    if (getAvailableBalance(payerWallet) < totalAmount) {
      await dbTransaction.rollback();
      res.status(400).json({
        success: false,
        message: `Insufficient balance. You have ${payerWallet.balance} RWF but need ${totalAmount} RWF`,
      });
      return;
    }

    // Lock and fetch requester wallet (credit)
    const requesterWallet = await Wallet.findOne({
      where: { userId: request.senderId, isActive: true },
      lock: dbTransaction.LOCK.UPDATE,
      transaction: dbTransaction,
    });

    if (!requesterWallet) {
      await dbTransaction.rollback();
      res.status(404).json({ success: false, message: "Requester wallet not found or inactive" });
      return;
    }

    // Create transaction record
    const referenceId = `REQ-${(id as string).substring(0, 8)}-${Date.now()}`;
    const transactionRecord = await TransactionModel.create({
      senderWalletId: payerWallet.id,
      receiverWalletId: requesterWallet.id,
      amount,
      fee,
      totalAmount,
      currency: request.currency || "RWF",
      referenceId,
      type: "payment",
      description: request.note || "Payment for money request",
      status: "completed",
    } as any, { transaction: dbTransaction });

    // Update wallet balances
    await payerWallet.update({
      balance: Number(payerWallet.balance) - totalAmount,
    }, { transaction: dbTransaction });

    await requesterWallet.update({
      balance: Number(requesterWallet.balance) + amount,
    }, { transaction: dbTransaction });

    // Mark request as paid
    await request.update({ status: "paid", transactionId: transactionRecord.id }, { transaction: dbTransaction });

    await dbTransaction.commit();

    // The money has moved. Nothing below may fail the response, or the payer would see an
    // error for a payment that went through.
    const payerName = `${payer.firstName} ${payer.lastName}`;
    try {
      await updateRequestChatCard(chatId, request.id, { status: "paid", amount });

      const requester = await User.findByPk(request.senderId);
      const requesterName = requester ? `${requester.firstName} ${requester.lastName}` : "Requester";

      // Send in-app notification to the requester
      await notifyPaymentRequestAccepted(
        req.app,
        request.senderId,
        request.id,
        amount,
        request.currency || "RWF",
        payerName,
      );

    // Emit real-time socket events so both parties' message cards update instantly
    const io = req.app.get("io");
    if (io) {
      const eventData = {
        requestId: request.id,
        status: "paid",
        transactionId: transactionRecord.id,
        referenceId,
        amount,
        currency: request.currency || "RWF",
        chatId: chatId || null,
        payerName,
        requesterName,
      };

      io.to(`user_${userId}`).emit("payment_request_updated", eventData);
      io.to(`user_${request.senderId}`).emit("payment_request_updated", eventData);

      // Also emit money_received so the requester gets a push notification
      io.to(`user_${request.senderId}`).emit("money_received", {
        amount,
        currency: request.currency || "RWF",
        from: payerName,
        transactionId: transactionRecord.id,
        referenceId,
        chatId: chatId || null,
      });
    }
    } catch (followUpError) {
      console.error("Accept payment request: paid, but follow-up notifications failed:", followUpError);
    }

    res.status(200).json({
      success: true,
      message: "Payment request accepted and paid successfully",
      data: {
        requestId: request.id,
        transactionId: transactionRecord.id,
        referenceId,
        amount,
        currency: request.currency || "RWF",
      },
    });
  } catch (error) {
    if (!(dbTransaction as any).finished) await dbTransaction.rollback();
    if (sendTierError(res, error)) return;
    console.error("Accept payment request error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

// Decline a received payment request
const declinePaymentRequest = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params;
    const { chatId } = req.body;
    const userId = req.user.id;

    const request = await PaymentRequest.findByPk(id as string);
    if (!request) {
      res.status(404).json({
        success: false,
        message: "Payment request not found",
      });
      return;
    }

    if (request.recipientId !== userId) {
      res.status(403).json({
        success: false,
        message: "Only the recipient can decline this request",
      });
      return;
    }

    // Only flips a request that is still pending, so it can't overwrite a payment that
    // landed a moment earlier.
    const [declined] = await PaymentRequest.update(
      { status: "declined" },
      { where: { id: request.id, status: "pending" } },
    );
    if (declined === 0) {
      res.status(400).json({
        success: false,
        message: "Only pending requests can be declined",
      });
      return;
    }

    await updateRequestChatCard(chatId, request.id, { status: "declined" });

    // Notify sender that recipient declined
    const recipient = await User.findByPk(userId);
    const recipientName = recipient
      ? `${recipient.firstName} ${recipient.lastName}`
      : "Recipient";

    // An optional short reply ("I'll send it on payday") softens the no.
    const reply = typeof req.body?.message === "string" ? req.body.message.trim().slice(0, 280) : "";

    await notifyPaymentRequestDeclined(
      req.app,
      request.senderId,
      request.id,
      Number(request.amount),
      request.currency,
      recipientName,
      reply || undefined,
    );

    if (reply) {
      await postToRequestChat(req.app, userId, request.senderId, { kind: "text", text: reply });
    }

    // Emit real-time socket event so both parties' cards update instantly
    const io = req.app.get("io");
    if (io) {
      const eventData = {
        requestId: request.id,
        status: "declined",
        chatId: chatId || null,
        recipientName,
      };
      io.to(`user_${userId}`).emit("payment_request_updated", eventData);
      io.to(`user_${request.senderId}`).emit("payment_request_updated", eventData);
    }

    res.status(200).json({
      success: true,
      message: "Payment request declined successfully",
      data: { ...request.toJSON(), status: "declined" },
    });
  } catch (error) {
    console.error("Decline payment request error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Say thank you after a supporter sent the money (once per request)
const thankPaymentRequest = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params;
    const userId = req.user.id;
    const custom = typeof req.body?.message === "string" ? req.body.message.trim().slice(0, 280) : "";

    const request = await PaymentRequest.findByPk(id as string);
    if (!request) {
      res.status(404).json({ success: false, message: "Payment request not found" });
      return;
    }
    if (request.senderId !== userId) {
      res.status(403).json({ success: false, message: "Only the person who asked can say thanks" });
      return;
    }

    // Claim in one statement so a double tap sends one thank-you.
    const [claimed] = await PaymentRequest.update(
      { thankedAt: new Date() },
      { where: { id: request.id, status: "paid", thankedAt: null } },
    );
    if (claimed === 0) {
      res.status(400).json({
        success: false,
        message: request.status !== "paid" ? "You can say thanks once the money has arrived" : "You already said thanks",
      });
      return;
    }

    const text = custom || `Thank you so much for the ${formatRwf(Number(request.amount), request.currency)}!`;
    await postToRequestChat(req.app, userId, request.recipientId, { kind: "text", text });

    const requester = await User.findByPk(userId, { attributes: ["firstName", "lastName"] });
    const requesterName = requester ? `${requester.firstName} ${requester.lastName}` : "Someone";
    await notifyPaymentRequestThanks(req.app, request.recipientId, request.id, requesterName, text);

    res.status(200).json({ success: true, message: "Thank-you sent", data: { requestId: request.id, thankedAt: new Date() } });
  } catch (error) {
    console.error("Thank payment request error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

// Cancel a payment request you sent (the requester withdraws it)
const cancelPaymentRequest = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params;
    const { chatId } = req.body || {};
    const userId = req.user.id;

    const request = await PaymentRequest.findByPk(id as string);
    if (!request) {
      res.status(404).json({ success: false, message: "Payment request not found" });
      return;
    }
    if (request.senderId !== userId) {
      res.status(403).json({ success: false, message: "Only the person who sent this request can cancel it" });
      return;
    }

    // Same guard as decline: never overwrite a payment that just landed.
    const [cancelled] = await PaymentRequest.update(
      { status: "cancelled" },
      { where: { id: request.id, status: "pending" } },
    );
    if (cancelled === 0) {
      res.status(400).json({ success: false, message: "Only pending requests can be cancelled" });
      return;
    }

    await updateRequestChatCard(chatId, request.id, { status: "cancelled" });

    const requester = await User.findByPk(userId);
    const requesterName = requester ? `${requester.firstName} ${requester.lastName}` : "Someone";
    await notifyPaymentRequestCancelled(
      req.app,
      request.recipientId,
      request.id,
      Number(request.amount),
      request.currency,
      requesterName,
    );

    const io = req.app.get("io");
    if (io) {
      const eventData = { requestId: request.id, status: "cancelled", chatId: chatId || null };
      io.to(`user_${userId}`).emit("payment_request_updated", eventData);
      io.to(`user_${request.recipientId}`).emit("payment_request_updated", eventData);
    }

    res.status(200).json({
      success: true,
      message: "Payment request cancelled",
      data: { ...request.toJSON(), status: "cancelled" },
    });
  } catch (error) {
    console.error("Cancel payment request error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

// Remind the payer about a request you sent, at most once a day
const remindPaymentRequest = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    const request = await PaymentRequest.findByPk(id as string);
    if (!request) {
      res.status(404).json({ success: false, message: "Payment request not found" });
      return;
    }
    if (request.senderId !== userId) {
      res.status(403).json({ success: false, message: "Only the person who sent this request can send a reminder" });
      return;
    }
    if (request.status !== "pending" || isPaymentRequestExpired(request)) {
      res.status(400).json({ success: false, message: "Only pending requests can be reminded" });
      return;
    }

    // Claim the reminder slot in one statement, so two quick taps send one reminder.
    const now = new Date();
    const cooldownStart = new Date(now.getTime() - PAYMENT_REQUEST_REMIND_COOLDOWN_MS);
    const [claimed] = await PaymentRequest.update(
      { lastRemindedAt: now },
      {
        where: {
          id: request.id,
          status: "pending",
          [Op.or]: [{ lastRemindedAt: null }, { lastRemindedAt: { [Op.lt]: cooldownStart } }],
        },
      },
    );
    if (claimed === 0) {
      const nextAt = new Date(
        new Date(request.lastRemindedAt || now).getTime() + PAYMENT_REQUEST_REMIND_COOLDOWN_MS,
      );
      const hours = Math.max(1, Math.ceil((nextAt.getTime() - now.getTime()) / 3_600_000));
      res.status(429).json({
        success: false,
        message: `You already sent a reminder. You can remind them again in ${hours} hour${hours === 1 ? "" : "s"}.`,
        nextReminderAt: nextAt,
      });
      return;
    }

    // The asker writes their own reminder; an empty one falls back to a short default.
    const custom = typeof req.body?.message === "string" ? req.body.message.trim().slice(0, 280) : "";
    const reason = request.note ? ` for “${request.note}”` : "";
    const text =
      custom ||
      `Just a gentle reminder about my ask${reason}: ${formatRwf(Number(request.amount), request.currency)}. No pressure, whenever you can.`;

    const requester = await User.findByPk(userId);
    const requesterName = requester ? `${requester.firstName} ${requester.lastName}` : "Someone";
    await notifyPaymentRequestReminder(
      req.app,
      request.recipientId,
      request.id,
      Number(request.amount),
      request.currency,
      requesterName,
      request.note,
      custom || undefined,
    );

    // The reminder lands in their chat as the ask's card with the message on it, so the
    // supporter can send money (or change the amount) right from it, not just read it.
    const payer = await User.findByPk(request.recipientId, { attributes: ["firstName", "lastName"] });
    await postToRequestChat(req.app, userId, request.recipientId, {
      kind: "card",
      payload: {
        type: "money_request",
        requestId: request.id,
        amount: Number(request.amount),
        currency: request.currency,
        note: request.note || "",
        status: "pending",
        allowEditAmount: !!request.allowEditAmount,
        senderId: userId,
        recipientId: request.recipientId,
        senderName: requesterName,
        recipientName: payer ? `${payer.firstName} ${payer.lastName}` : undefined,
        // The ask's own creation time, so the card's countdown and expiry stay right.
        timestamp: new Date(request.createdAt || Date.now()).toISOString(),
        reminder: true,
        reminderMessage: text,
      },
    });

    res.status(200).json({
      success: true,
      message: "Reminder sent",
      data: { requestId: request.id, lastRemindedAt: now },
    });
  } catch (error) {
    console.error("Remind payment request error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

// Generate a QR code image for a payment request
const getPaymentRequestQR = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    const request = await PaymentRequest.findByPk(id as string, {
      include: [
        {
          model: User,
          as: "sender",
          attributes: ["id", "firstName", "lastName"],
        },
      ],
    });

    if (!request) {
      res.status(404).json({ success: false, message: "Payment request not found" });
      return;
    }

    if (request.senderId !== userId) {
      res.status(403).json({ success: false, message: "Only the requester can generate a QR code" });
      return;
    }

    if (request.status !== "pending") {
      res.status(400).json({ success: false, message: "QR code can only be generated for pending requests" });
      return;
    }

    const QRCode = await import("qrcode");
    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3001";
    const deepLink = `${frontendUrl}/home/transfer/amount?requestId=${id}`;

    const qrDataUrl = await QRCode.default.toDataURL(deepLink, {
      width: 300,
      margin: 2,
      color: { dark: "#000000", light: "#ffffff" },
    });

    const sender = (request as any).sender;
    res.status(200).json({
      success: true,
      data: {
        qrCode: qrDataUrl,
        deepLink,
        requestId: id,
        amount: request.amount,
        currency: request.currency,
        note: request.note,
        allowEditAmount: request.allowEditAmount,
        senderName: sender ? `${sender.firstName} ${sender.lastName}`.trim() : "Unknown",
      },
    });
  } catch (error) {
    console.error("Get payment request QR error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

export default {
  transferMoney,
  getWalletBalance,
  getTransactionHistory,
  getTransactionDetails,
  createPaymentRequest,
  createPaymentRequestBatch,
  getUserPaymentRequests,
  getPaymentRequestById,
  getPaymentRequestQR,
  acceptPaymentRequest,
  declinePaymentRequest,
  cancelPaymentRequest,
  remindPaymentRequest,
  thankPaymentRequest,
  getAllWallets,
  getAllRestrictions,
  createRestriction,
  updateRestriction,
  deleteRestriction,
  getWalletIncomingRules,
  getIncomingSenders,
  createIncomingRule,
  updateIncomingRule,
  deleteIncomingRule,
  getUserWallet,
  getOrganizationWallet,
  getTransactionCategories,
  getWalletRestrictions,
  getWalletBalanceBreakdown,
  getRecentSends,
  getContactStats,
  getAllTransactions,
  getTransactionById,
};
