import crypto from "crypto";
import { Request } from "express";
import jwt from "jsonwebtoken";
import passport from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { GoogleIdentity } from "../services/googleAuth.service";
import { GOOGLE_CALLBACK_URL, GOOGLE_CLIENT_ID, GOOGLE_SECRET_ID, JWT_SECRET } from "../utils/keys";

/** Without these three the server still runs; only Google sign-in is unavailable. */
export const googleSignInEnabled = Boolean(GOOGLE_CLIENT_ID && GOOGLE_SECRET_ID && GOOGLE_CALLBACK_URL);

const STATE_COOKIE = "qc_google_state";
const STATE_TTL_SECONDS = 10 * 60;
const stateCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: Boolean(GOOGLE_CALLBACK_URL?.startsWith("https://")),
  path: "/api/v1/auth/google",
};

export interface GoogleRequestContext {
  state: string;
  /** "popup" answers the window that opened it; "redirect" sends the browser back to the app. */
  mode: "popup" | "redirect";
  /** Random value made by the browser that started this, returned so it can recognise the answer. */
  nonce: string;
}

/** What the browser asked for when it started this sign-in (kept in a short-lived cookie). */
export const readGoogleContext = (req: Request): GoogleRequestContext | null => {
  try {
    return jwt.verify(req.cookies?.[STATE_COOKIE], JWT_SECRET, {
      algorithms: ["HS256"],
    }) as unknown as GoogleRequestContext;
  } catch {
    return null;
  }
};

export const clearGoogleContext = (req: Request): void => {
  req.res?.clearCookie(STATE_COOKIE, stateCookieOptions);
};

/**
 * OAuth `state` check that lives in the browser's cookie instead of a server session: the
 * callback only counts if it comes from the browser that started the sign-in.
 */
const cookieStateStore = {
  store(req: Request, _meta: unknown, done: (err: Error | null, state?: string) => void) {
    const state = crypto.randomBytes(24).toString("base64url");
    const context: GoogleRequestContext = {
      state,
      mode: req.query.mode === "redirect" ? "redirect" : "popup",
      nonce: typeof req.query.nonce === "string" ? req.query.nonce.slice(0, 100) : "",
    };
    req.res?.cookie(STATE_COOKIE, jwt.sign(context, JWT_SECRET, { expiresIn: STATE_TTL_SECONDS }), {
      ...stateCookieOptions,
      maxAge: STATE_TTL_SECONDS * 1000,
    });
    done(null, state);
  },
  verify(req: Request, state: string, done: (err: Error | null, ok: boolean, info?: unknown) => void) {
    const expected = readGoogleContext(req)?.state;
    if (expected && expected === state) done(null, true);
    else done(null, false, { message: "Invalid state" });
  },
};

if (googleSignInEnabled) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: GOOGLE_CLIENT_ID,
        clientSecret: GOOGLE_SECRET_ID,
        callbackURL: GOOGLE_CALLBACK_URL as string,
        store: cookieStateStore as any,
      },
      (_accessToken, _refreshToken, profile, done) => {
        const email = profile.emails?.[0];
        const identity: GoogleIdentity = {
          googleId: profile.id,
          email: email?.value || "",
          emailVerified: String(email?.verified) === "true",
          firstName: profile.name?.givenName || profile.displayName || "",
          lastName: profile.name?.familyName || "",
        };
        done(null, identity as any);
      },
    ),
  );
} else {
  console.warn(
    "⚠️ Google sign-in is off: set GOOGLE_CLIENT_ID, GOOGLE_SECRET_ID and GOOGLE_CALLBACK_URL to enable it",
  );
}

export default passport;
