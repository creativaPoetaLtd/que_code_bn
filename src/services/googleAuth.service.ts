import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { Op, UniqueConstraintError } from "sequelize";
import database_models, { sequelizeConnection } from "../database/config/db.config";
import { validatePassword, validatePhone } from "../utils/validation";
import { createUserAccount, provisionUserAccount } from "./accountProvisioning.service";

const { User, Organization, DeviceSession } = database_models as any;

const SIGNUP_TOKEN_PURPOSE = "google_signup";
const SIGNUP_TOKEN_TTL = "30m";

export interface GoogleIdentity {
  googleId: string;
  email: string;
  emailVerified: boolean;
  firstName: string;
  lastName: string;
}

export type GoogleAuthErrorCode =
  | "not_configured"
  | "cancelled"
  | "failed"
  | "email_not_verified"
  | "organization_account"
  | "different_google_account"
  | "signup_expired"
  | "already_registered"
  | "invalid_details"
  | "phone_taken";

export class GoogleAuthError extends Error {
  constructor(
    public code: GoogleAuthErrorCode,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const jwtSecret = (): string => {
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is not defined");
  return process.env.JWT_SECRET;
};

/** The QC account this Google identity belongs to: by linked Google id first, then by email. */
const findAccount = async (identity: Pick<GoogleIdentity, "googleId" | "email">): Promise<any> => {
  const linked = await User.findOne({ where: { googleId: identity.googleId } });
  if (linked) return linked;

  const user = await User.findOne({ where: { email: identity.email } });
  if (user) {
    if (user.googleId) {
      throw new GoogleAuthError(
        "different_google_account",
        "This email is linked to a different Google account. Please log in with your password.",
        409,
      );
    }
    return user;
  }

  if (await Organization.findOne({ where: { email: identity.email }, attributes: ["id"] })) {
    throw new GoogleAuthError(
      "organization_account",
      "This is an organization account. Please log in with your password.",
      409,
    );
  }
  return null;
};

export type GoogleSignInResult =
  | { status: "login"; userId: string }
  | { status: "needs_profile"; signupToken: string; email: string; firstName: string; lastName: string };

/**
 * Decides what a Google sign-in means. A verified account logs in (and is linked). Anyone
 * else - new, or registered but never verified - still has to finish their account; nothing
 * is saved for them yet, the signed token carries what Google told us.
 */
export const resolveGoogleSignIn = async (raw: GoogleIdentity): Promise<GoogleSignInResult> => {
  const identity = { ...raw, email: raw.email.trim().toLowerCase() };
  if (!identity.email || !identity.emailVerified) {
    throw new GoogleAuthError("email_not_verified", "Google has not verified this email address.", 403);
  }

  const user = await findAccount(identity);
  if (user?.isVerified) {
    if (!user.googleId) await user.update({ googleId: identity.googleId });
    return { status: "login", userId: user.id };
  }

  const { googleId, email, firstName, lastName } = identity;
  const signupToken = jwt.sign({ purpose: SIGNUP_TOKEN_PURPOSE, googleId, email }, jwtSecret(), {
    expiresIn: SIGNUP_TOKEN_TTL,
    algorithm: "HS256",
  });
  return { status: "needs_profile", signupToken, email, firstName, lastName };
};

const readSignupToken = (token: unknown): { googleId: string; email: string } => {
  try {
    const payload = jwt.verify(String(token), jwtSecret(), { algorithms: ["HS256"] }) as any;
    if (payload.purpose === SIGNUP_TOKEN_PURPOSE && payload.googleId && payload.email) return payload;
  } catch {
    // fall through
  }
  throw new GoogleAuthError("signup_expired", "Your Google sign-in has expired. Please start again.", 401);
};

export interface GoogleSignupDetails {
  signupToken?: unknown;
  firstName?: unknown;
  lastName?: unknown;
  phone?: unknown;
  password?: unknown;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Creates the account, or takes over an unverified one registered with the same email. */
export const completeGoogleSignup = async (
  input: GoogleSignupDetails,
): Promise<{ user: any; walletId: string | null }> => {
  const { googleId, email } = readSignupToken(input.signupToken);

  const firstName = text(input.firstName);
  const lastName = text(input.lastName);
  if (!firstName || !lastName) {
    throw new GoogleAuthError("invalid_details", "First name and last name are required.");
  }
  // Stored the way the signup form sends it: country code and digits, no "+".
  if (!validatePhone(text(input.phone))) {
    throw new GoogleAuthError("invalid_details", "Enter a valid phone number.");
  }
  const phone = text(input.phone).replace(/\D/g, "");
  const password = typeof input.password === "string" ? input.password : "";
  if (!validatePassword(password)) {
    throw new GoogleAuthError(
      "invalid_details",
      "Password must contain at least 8 characters, one letter, and one number.",
    );
  }

  const existing = await findAccount({ googleId, email });
  if (existing?.isVerified) {
    throw new GoogleAuthError("already_registered", "This account already exists. Please sign in.", 409);
  }

  const phoneTaken = await User.findOne({
    where: {
      phone: { [Op.in]: [phone, `+${phone}`] },
      ...(existing && { id: { [Op.ne]: existing.id } }),
    },
    attributes: ["id"],
  });
  if (phoneTaken) {
    throw new GoogleAuthError("phone_taken", "User with this phone number already exists", 409);
  }

  const account = {
    firstName,
    lastName,
    phone,
    password: await bcrypt.hash(password, 10),
    googleId,
    isVerified: true,
    otp: null,
    otpExpires: null,
  };

  try {
    if (!existing) return await createUserAccount({ ...account, email });

    // Whoever registered this email never proved it was theirs. Google just did, so nothing
    // they set (password, PIN, sessions) may keep working.
    return await sequelizeConnection.transaction(async (transaction) => {
      await existing.update(
        { ...account, transactionPin: null, hasPinSet: false, pinResetOtp: null, pinResetOtpExpires: null },
        { transaction },
      );
      await DeviceSession.update(
        { isActive: false, revokedAt: new Date() },
        { where: { userId: existing.id, isActive: true }, transaction },
      );
      return { user: existing, walletId: await provisionUserAccount(existing.id, transaction) };
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      const onPhone = error.errors?.some((e) => e.path === "phone");
      throw onPhone
        ? new GoogleAuthError("phone_taken", "User with this phone number already exists", 409)
        : new GoogleAuthError("already_registered", "This account already exists. Please sign in.", 409);
    }
    throw error;
  }
};
