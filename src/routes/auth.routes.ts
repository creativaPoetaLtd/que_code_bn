// routes/auth.ts
import express from "express";
import { completeGoogleSignIn, finishGoogleSignIn, startGoogleSignIn } from "../auth/google";
import login from "../auth/login";
import resetPassword from "../auth/reset_password";

const router = express.Router();

// Login endpoint
router.post("/login", login.login_user);
router.post("/refresh", login.refresh_session);
router.post("/unlock", login.unlock_session);
router.post("/logout", login.logout_session);
router.post("/forgot-password", resetPassword.forgotPassword);
router.post("/reset-password", resetPassword.resetPassword);
router.post("/set-account-password", resetPassword.setAccountPassword);

// Google sign-in
router.get("/google", startGoogleSignIn);
router.get("/google/callback", finishGoogleSignIn);
router.post("/google/complete", completeGoogleSignIn);

export default router;
