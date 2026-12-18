/**
 * Columns of a User or Organization that must never leave the API: credentials, one-time
 * codes, PIN lockout state, device tokens and the linked Google account.
 */
export const PRIVATE_ACCOUNT_FIELDS = [
  "password",
  "transactionPin",
  "pinAttempts",
  "pinLockedUntil",
  "pinResetOtp",
  "pinResetOtpExpires",
  "otp",
  "otpExpires",
  "fcmToken",
  "googleId",
] as const;

/** Plain copy of an account (Sequelize instance or object) that is safe to send to a client. */
export const toPublicAccount = (account: any): any => {
  if (!account || typeof account !== "object") return account;
  const plain = typeof account.get === "function" ? account.get({ plain: true }) : { ...account };
  for (const field of PRIVATE_ACCOUNT_FIELDS) delete plain[field];
  return plain;
};
