import express from "express";
import {
    registerUser,
    loginUser,
    getCurrentUser,
    verifyOTP,
    resendOTP,
    forgotPassword,
    resetPassword,
    changePassword,
    getCustomerProfile,
    updateCustomerProfile,
    uploadCustomerProfileImage,
    updateFcmToken,
    deleteOwnAccount,
    logoutUser
} from "../controllers/authController.js";
import {
    verifyGoogleToken
} from "../controllers/oauthController.js";
import authMiddleware, { roleOnly } from "../middleware/authMiddleware.js";
import { uploadSingle, handleUploadError } from "../middleware/uploadMiddleware.js";
import { validateRegister, validateLogin } from "../middleware/validation.js";
import {
    authLoginLimiter,
    authRegisterLimiter,
    authOtpVerifyLimiter,
    authOtpResendLimiter,
    authPasswordResetLimiter,
    authGoogleLimiter,
    uploadLimiter
} from "../middleware/rateLimiters.js";

const router = express.Router();

router.post("/register", authRegisterLimiter, validateRegister, registerUser);
router.post("/login", authLoginLimiter, validateLogin, loginUser);
router.post("/verify-otp", authOtpVerifyLimiter, verifyOTP);
router.post("/resend-otp", authOtpResendLimiter, resendOTP);
router.post("/forgot-password", authOtpResendLimiter, forgotPassword);
router.post("/reset-password", authPasswordResetLimiter, resetPassword);
router.put("/change-password", authMiddleware, changePassword);
router.get("/me", authMiddleware, getCurrentUser);

router.get("/profile", authMiddleware, roleOnly("customer"), getCustomerProfile);
router.put("/profile", authMiddleware, roleOnly("customer"), updateCustomerProfile);
router.post(
    "/profile/image",
    authMiddleware,
    roleOnly("customer"),
    uploadLimiter,
    uploadSingle("profile_image"),
    uploadCustomerProfileImage,
    handleUploadError
);

router.put("/fcm-token", authMiddleware, updateFcmToken);
router.post("/logout", authMiddleware, logoutUser);

router.delete("/account", authMiddleware, deleteOwnAccount);

router.post("/google/verify", authGoogleLimiter, verifyGoogleToken);

export default router;
