import { Application } from "express";
import QRCode from "qrcode";
import { Transaction } from "sequelize";
import database_models, { sequelizeConnection } from "../database/config/db.config";
import { UserCreationAttributes } from "../types/model";
import { initialWalletBalance } from "../utils/walletBalance";
import { notifyWalletCreated, notifyWelcome } from "../utils/notificationHelpers";

const { User, Profile, Wallet, Role, UserRole } = database_models as any;

/**
 * Gives a user everything an account needs besides its own row: profile (with QR code),
 * wallet and the default role. Only creates what is missing, so it also repairs an
 * account that was left incomplete. Returns the wallet id if one was created.
 */
export const provisionUserAccount = async (
  userId: string,
  transaction: Transaction,
): Promise<string | null> => {
  if (!(await Profile.findOne({ where: { userId }, transaction }))) {
    const qrCode = await QRCode.toDataURL(`${process.env.FRONTEND_URL}/welcome/${userId}`);
    await Profile.create({ type: "individual", userId, qrCode }, { transaction });
  }

  let createdWalletId: string | null = null;
  if (!(await Wallet.findOne({ where: { userId }, transaction }))) {
    const wallet = await Wallet.create({ userId, balance: initialWalletBalance() }, { transaction });
    createdWalletId = wallet.id;
  }

  if (!(await UserRole.findOne({ where: { userId }, transaction }))) {
    const role = await Role.findOne({ where: { name: "user" }, transaction });
    if (role) await UserRole.create({ userId, roleId: role.id }, { transaction });
  }

  return createdWalletId;
};

/** Creates a user with profile, wallet and role. All of it is saved, or none of it. */
export const createUserAccount = async (
  data: UserCreationAttributes,
): Promise<{ user: any; walletId: string | null }> =>
  sequelizeConnection.transaction(async (transaction) => {
    const user = await User.create(data, { transaction });
    const walletId = await provisionUserAccount(user.id, transaction);
    return { user, walletId };
  });

/** Welcome and wallet notifications for a new account. Never fails the signup. */
export const notifyNewAccount = async (
  app: Application,
  user: { id: string; firstName: string; lastName: string },
  walletId: string | null,
): Promise<void> => {
  try {
    await notifyWelcome(app, user.id, `${user.firstName} ${user.lastName}`);
    if (walletId) await notifyWalletCreated(app, user.id, walletId, "RWF");
  } catch (error) {
    console.error("❌ Failed to send new-account notifications:", error);
  }
};
