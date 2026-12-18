import { NextFunction, Request, Response } from "express";
import Models from "../database/models";
import { notifyNewAccount } from "../services/accountProvisioning.service";
import {
  buildAccessToken,
  createDeviceSession,
  getAccountForSession,
} from "../services/authSession.service";
import {
  completeGoogleSignup,
  GoogleAuthError,
  GoogleIdentity,
  resolveGoogleSignIn,
} from "../services/googleAuth.service";
import passport, {
  clearGoogleContext,
  googleSignInEnabled,
  GoogleRequestContext,
  readGoogleContext,
} from "./passport";

const frontendUrl = (): string =>
  (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");

/** Logs the user in on this device: the same tokens a password login returns. */
const startSession = async (req: Request, userId: string) => {
  const models = req.app.get("models") as ReturnType<typeof Models>;
  const account = await getAccountForSession(models, { accountType: "user", userId });
  if (!account) throw new Error("Account not found");

  const { refreshToken, expiresAt } = await createDeviceSession(models, {
    accountId: userId,
    accountType: "user",
    userAgent: req.header("user-agent") || null,
    ipAddress: req.ip || null,
  });
  return {
    token: buildAccessToken(account.get({ plain: true }), "user"),
    refreshToken,
    refreshExpiresAt: expiresAt,
  };
};

/**
 * Hands the outcome to the web app. A popup posts it to the window that opened it. Without
 * one (installed app, or the browser cut the link) it goes to /auth/google in the URL
 * fragment, which browsers never send to a server.
 */
const sendToApp = (
  res: Response,
  context: GoogleRequestContext | null,
  outcome: Record<string, unknown>,
): void => {
  const payload = { source: "qc-google-auth", nonce: context?.nonce || "", ...outcome };
  const fallbackUrl = `${frontendUrl()}/auth/google/#${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");

  if (context?.mode === "redirect") {
    res.redirect(fallbackUrl);
    return;
  }

  // "<" is escaped so a name from Google can never close the script tag.
  const js = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
  res.type("html").send(`<!DOCTYPE html>
<title>Signing in…</title>
<script>
  if (window.opener && !window.opener.closed) {
    window.opener.postMessage(${js(payload)}, ${js(new URL(frontendUrl()).origin)});
    window.close();
  } else {
    window.location.replace(${js(fallbackUrl)});
  }
</script>`);
};

const toOutcome = (error: unknown) => {
  if (error instanceof GoogleAuthError) {
    return { status: "error", code: error.code, message: error.message };
  }
  console.error("Google sign-in failed:", error);
  return { status: "error", code: "failed", message: "Google sign-in failed. Please try again." };
};

/** GET /auth/google?mode=popup|redirect&nonce=... */
export const startGoogleSignIn = (req: Request, res: Response, next: NextFunction): void => {
  if (!googleSignInEnabled) {
    const nonce = typeof req.query.nonce === "string" ? req.query.nonce : "";
    const mode = req.query.mode === "redirect" ? "redirect" : "popup";
    sendToApp(res, { state: "", mode, nonce }, {
      status: "error",
      code: "not_configured",
      message: "Google sign-in is not available right now.",
    });
    return;
  }
  passport.authenticate("google", {
    scope: ["profile", "email"],
    prompt: "select_account",
    session: false,
  })(req, res, next);
};

/** GET /auth/google/callback - Google sends the browser back here. */
export const finishGoogleSignIn = (req: Request, res: Response, next: NextFunction): void => {
  const context = readGoogleContext(req);
  clearGoogleContext(req);

  const onResult = async (error: unknown, identity?: GoogleIdentity | false): Promise<void> => {
    try {
      if (error) throw error;
      if (!identity) {
        throw req.query.error
          ? new GoogleAuthError("cancelled", "Google sign-in was cancelled.")
          : new GoogleAuthError("failed", "Google sign-in expired. Please try again.");
      }
      const result = await resolveGoogleSignIn(identity);
      sendToApp(
        res,
        context,
        result.status === "login"
          ? { status: "login", ...(await startSession(req, result.userId)) }
          : { ...result },
      );
    } catch (caught) {
      sendToApp(res, context, toOutcome(caught));
    }
  };

  if (!googleSignInEnabled) {
    void onResult(new GoogleAuthError("not_configured", "Google sign-in is not available right now."));
    return;
  }
  passport.authenticate("google", { session: false }, onResult as any)(req, res, next);
};

/** POST /auth/google/complete - "Finish your account": saves the account and logs in. */
export const completeGoogleSignIn = async (req: Request, res: Response): Promise<void> => {
  try {
    const { user, walletId } = await completeGoogleSignup(req.body || {});
    const session = await startSession(req, user.id);
    res.status(201).json({ message: "Account created", accountType: "user", ...session });
    void notifyNewAccount(req.app, user, walletId);
  } catch (error) {
    const { code, message } = toOutcome(error);
    res.status(error instanceof GoogleAuthError ? error.status : 500).json({ code, message });
  }
};
