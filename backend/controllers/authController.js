import crypto from "crypto";
import db from "../config/db.js";
import bcrypt from "bcryptjs";
import { generateOTP, getOTPExpiry, sendOTPEmail, escapeHtml } from "../utils/otpService.js";
import { generateToken } from "../utils/jwt.js";
import {
    uploadToCloudinary,
    safeDeleteCloudinaryUrl,
    sanitizeFolderName
} from "../services/uploadService.js";

// Precomputed bcrypt hash used solely to equalize timing when a login targets a non-existent email.
const DUMMY_PASSWORD_HASH = "$2b$10$CwTycUXWue0Thq9StjUM0uJ8D6K5rF1yO/6v6X9V8H8uM7N0aP1eK";

// Track failed OTP / reset-code guesses per email; invalidate the stored code after MAX_OTP_ATTEMPTS.
const MAX_OTP_ATTEMPTS = 5;
const otpAttemptTracker = new Map();

function timingSafeOtpEqual(storedOtp, suppliedOtp) {
    if (typeof storedOtp !== "string" || typeof suppliedOtp !== "string") return false;
    const a = Buffer.from(storedOtp.trim(), "utf8");
    const b = Buffer.from(suppliedOtp.trim(), "utf8");
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

async function recordFailedOtpAttempt(normalizedEmail) {
    const count = (otpAttemptTracker.get(normalizedEmail) || 0) + 1;
    if (count >= MAX_OTP_ATTEMPTS) {
        otpAttemptTracker.delete(normalizedEmail);
        await db.promise().query(
            "UPDATE users SET otp_code = NULL, otp_expires_at = NULL WHERE email = ?",
            [normalizedEmail]
        );
        return true;
    }
    otpAttemptTracker.set(normalizedEmail, count);
    return false;
}

export const registerUser = async (req, res) => {
    try {
        const { full_name, email, phone, password, role } = req.body;

        if (!full_name || !email || !phone || !password || !role) {
            return res.status(400).json({ message: "All fields are required." });
        }

        if (!["customer", "cook"].includes(role)) {
            return res.status(400).json({ message: "Role must be customer or cook." });
        }

        const normalizedEmail = email.trim().toLowerCase();

        const [existingEmail] = await db.promise().query(
            "SELECT id FROM users WHERE email = ?",
            [normalizedEmail]
        );
        if (existingEmail.length > 0) {
            return res.status(400).json({ message: "Email already registered." });
        }

        const [existingPhone] = await db.promise().query(
            "SELECT id FROM users WHERE phone = ?",
            [phone]
        );
        if (existingPhone.length > 0) {
            return res.status(400).json({ message: "Phone already registered." });
        }

        const password_hash = await bcrypt.hash(password, 10);
        const otp = generateOTP();
        const otpExpiry = getOTPExpiry();
        otpAttemptTracker.delete(normalizedEmail);

        const [result] = await db.promise().query(
            `INSERT INTO users
             (full_name, email, phone, password_hash, role,
              otp_code, otp_expires_at, is_verified, auth_provider)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [full_name, normalizedEmail, phone, password_hash, role, otp, otpExpiry, false, "local"]
        );

        // Every cook needs a cook_profiles row; new kitchens start unapproved until vetted by admin.
        if (role === "cook") {
            await db.promise().query(
                `INSERT INTO cook_profiles (user_id, kitchen_name, is_approved)
                 VALUES (?, ?, FALSE)`,
                [result.insertId, `${full_name}'s Kitchen`]
            );
        }

        const emailResult = await sendOTPEmail(normalizedEmail, otp, full_name);

        if (!emailResult.success) {
            if (process.env.NODE_ENV === "production") {
                return res.status(500).json({
                    success: false,
                    message: "Account created, but verification email could not be sent. Please use Resend OTP."
                });
            }
            // Dev/demo fallback ONLY outside production when SMTP is unconfigured
            await db.promise().query(
                "UPDATE users SET is_verified = 1, otp_code = NULL, otp_expires_at = NULL WHERE id = ?",
                [result.insertId]
            );
            return res.status(201).json({
                success: true,
                message: "Registration successful! (Email verification skipped in dev mode)",
                email: normalizedEmail,
                userId: result.insertId,
                autoVerified: true
            });
        }

        return res.status(201).json({
            success: true,
            message: "OTP sent to your email. Please verify to complete registration.",
            email: normalizedEmail,
            userId: result.insertId
        });
    } catch (error) {
        console.error("registerUser error:", error);
        return res.status(500).json({ message: "Server error." });
    }
};

export const verifyOTP = async (req, res) => {
    try {
        const { email, otp } = req.body;

        if (!email || !otp) {
            return res.status(400).json({ message: "Email and OTP are required." });
        }

        const normalizedEmail = String(email).trim().toLowerCase();

        const [users] = await db.promise().query(
            "SELECT * FROM users WHERE email = ?",
            [normalizedEmail]
        );

        if (users.length === 0) {
            return res.status(400).json({ message: "Invalid or expired OTP." });
        }

        const user = users[0];

        if (user.is_verified) {
            return res.status(400).json({ message: "Email already verified." });
        }

        if (!user.otp_code || !user.otp_expires_at || new Date() > new Date(user.otp_expires_at)) {
            return res.status(400).json({ message: "OTP has expired. Please request a new one." });
        }

        if (!timingSafeOtpEqual(user.otp_code, String(otp))) {
            const lockedOut = await recordFailedOtpAttempt(normalizedEmail);
            return res.status(400).json({
                message: lockedOut
                    ? "Too many incorrect attempts. Please request a new OTP."
                    : "Invalid OTP."
            });
        }

        otpAttemptTracker.delete(normalizedEmail);
        await db.promise().query(
            `UPDATE users
             SET is_verified = true, otp_code = NULL, otp_expires_at = NULL
             WHERE email = ?`,
            [normalizedEmail]
        );

        const token = generateToken(user.id, user.role, user.password_hash);

        return res.status(200).json({
            success: true,
            message: "Email verified successfully!",
            token,
            user: {
                id: user.id,
                full_name: user.full_name,
                email: user.email,
                phone: user.phone,
                role: user.role,
                profile_image: user.profile_image
            }
        });
    } catch (error) {
        console.error("verifyOTP error:", error);
        return res.status(500).json({ message: "Server error." });
    }
};

export const resendOTP = async (req, res) => {
    try {
        const { email } = req.body;

        if (!email) {
            return res.status(400).json({ message: "Email is required." });
        }

        const normalizedEmail = String(email).trim().toLowerCase();

        const [users] = await db.promise().query(
            "SELECT * FROM users WHERE email = ?",
            [normalizedEmail]
        );

        if (users.length === 0) {
            // Avoid account enumeration
            return res.status(200).json({
                message: "If an unverified account exists for that email, a new OTP has been sent."
            });
        }

        const user = users[0];

        if (user.is_verified) {
            return res.status(400).json({ message: "Email already verified." });
        }

        const otp = generateOTP();
        const otpExpiry = getOTPExpiry();
        otpAttemptTracker.delete(normalizedEmail);

        await db.promise().query(
            "UPDATE users SET otp_code = ?, otp_expires_at = ? WHERE email = ?",
            [otp, otpExpiry, normalizedEmail]
        );

        const emailResult = await sendOTPEmail(normalizedEmail, otp, user.full_name);

        if (!emailResult.success) {
            return res.status(500).json({ message: "Failed to resend OTP." });
        }

        return res.status(200).json({
            message: "New OTP sent to your email."
        });
    } catch (error) {
        console.error("resendOTP error:", error);
        return res.status(500).json({ message: "Server error." });
    }
};

export const loginUser = async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ message: "Email and password are required." });
        }

        const normalizedEmail = String(email).trim().toLowerCase();

        const [users] = await db.promise().query(
            "SELECT * FROM users WHERE email = ?",
            [normalizedEmail]
        );

        if (users.length === 0) {
            await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
            return res.status(401).json({ message: "Invalid email or password." });
        }

        const user = users[0];

        if (user.password_hash === "OAUTH_NO_PASSWORD" || !user.password_hash) {
            await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
            return res.status(401).json({ message: "Invalid email or password." });
        }

        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ message: "Invalid email or password." });
        }

        if (!user.is_active) {
            return res.status(403).json({ message: "Account deactivated." });
        }

        if (!user.is_verified) {
            if (process.env.NODE_ENV === "production") {
                return res.status(403).json({
                    message: "Please verify your email address before logging in.",
                    needsVerification: true,
                    email: user.email
                });
            }
            // Non-production dev convenience only AFTER password verification succeeds
            await db.promise().query(
                "UPDATE users SET is_verified = 1 WHERE id = ?",
                [user.id]
            );
        }

        const token = generateToken(user.id, user.role, user.password_hash);

        return res.status(200).json({
            success: true,
            message: "Login successful.",
            token,
            user: {
                id: user.id,
                full_name: user.full_name,
                email: user.email,
                phone: user.phone,
                role: user.role,
                profile_image: user.profile_image
            }
        });
    } catch (error) {
        console.error("loginUser error:", error);
        return res.status(500).json({ message: "Server error." });
    }
};

export const getCurrentUser = async (req, res) => {
    try {
        const [users] = await db.promise().query(
            "SELECT id, full_name, email, phone, role, profile_image, created_at FROM users WHERE id = ?",
            [req.user.id]
        );

        if (users.length === 0) {
            return res.status(404).json({ message: "User not found." });
        }

        return res.status(200).json({
            success: true,
            user: users[0]
        });
    } catch (error) {
        console.error("getCurrentUser error:", error);
        return res.status(500).json({ message: "Server error." });
    }
};

export const forgotPassword = async (req, res) => {
    try {
        const { email } = req.body;

        if (!email) {
            return res.status(400).json({ message: "Email is required." });
        }

        const normalizedEmail = String(email).trim().toLowerCase();
        const genericResponse = {
            success: true,
            message: "If that email is registered, a reset code has been sent."
        };

        const [users] = await db.promise().query(
            "SELECT id, full_name, role, is_verified FROM users WHERE email = ?",
            [normalizedEmail]
        );

        if (users.length === 0) {
            return res.status(200).json(genericResponse);
        }

        const user = users[0];
        // Admin accounts cannot be reset via public 6-digit email OTP
        if (user.role === "admin") {
            console.warn(`⚠️  Blocked public OTP password-reset request for admin account: ${normalizedEmail}`);
            return res.status(200).json(genericResponse);
        }

        const resetToken = generateOTP();
        const resetExpiry = getOTPExpiry();
        otpAttemptTracker.delete(normalizedEmail);

        await db.promise().query(
            "UPDATE users SET otp_code = ?, otp_expires_at = ? WHERE email = ?",
            [resetToken, resetExpiry, normalizedEmail]
        );

        const { sendEmail } = await import("../utils/emailService.js");
        const safeName = escapeHtml(user.full_name || "there");
        const safeToken = escapeHtml(resetToken);

        const mailOptions = {
            from: `"${process.env.SMTP_FROM_NAME}" <${process.env.SMTP_FROM_EMAIL}>`,
            to: normalizedEmail,
            subject: "TiffinCraft — Password Reset Code",
            html: `
            <div style="font-family: Arial, sans-serif; max-width: 480px;
                        margin: auto; padding: 32px; border-radius: 12px;
                        border: 1px solid #eee; background: #ffffff;">
                <div style="text-align: center; margin-bottom: 24px;">
                    <h2 style="color: #2E7D32; font-size: 24px; margin: 0;">TiffinCraft</h2>
                    <p style="color: #888; font-size: 14px; margin-top: 4px;">
                        Homemade meals, crafted with love
                    </p>
                </div>
                <p style="color: #333; font-size: 16px;">
                    Hi <strong>${safeName}</strong>,
                </p>
                <p style="color: #555; font-size: 15px; line-height: 1.6;">
                    We received a request to reset your password. Use the code below:
                </p>
                <div style="text-align: center; margin: 32px 0;">
                    <div style="display: inline-block; background: #F1FFF1;
                                border: 2px dashed #4CAF50; border-radius: 12px;
                                padding: 20px 40px;">
                        <span style="font-size: 36px; font-weight: bold;
                                     letter-spacing: 12px; color: #2E7D32;">
                            ${safeToken}
                        </span>
                    </div>
                </div>
                <p style="color: #888; font-size: 13px; text-align: center;">
                    ⏱ This code expires in <strong>10 minutes</strong>
                </p>
                <p style="color: #888; font-size: 13px; text-align: center; margin-top: 24px;">
                    If you didn't request this, you can safely ignore this email.
                </p>
                <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;">
                <p style="color: #bbb; font-size: 12px; text-align: center;">
                    © 2025 TiffinCraft. All rights reserved.
                </p>
            </div>`
        };

        const result = await sendEmail(mailOptions);

        if (!result.success) {
            console.error("Email send failed:", result.error);
            return res.status(500).json({
                success: false,
                message: "We couldn't send the reset email just now. Please try again."
            });
        }

        return res.status(200).json(genericResponse);
    } catch (error) {
        console.error("forgotPassword error:", error);
        return res.status(500).json({ message: "Server error." });
    }
};

export const resetPassword = async (req, res) => {
    try {
        const { email, otp, newPassword } = req.body;

        if (!email || !otp || !newPassword) {
            return res.status(400).json({ message: "Email, OTP, and new password are required." });
        }

        if (typeof newPassword !== "string" || newPassword.length < 6) {
            return res.status(400).json({ message: "Password must be at least 6 characters." });
        }

        const normalizedEmail = String(email).trim().toLowerCase();

        const [users] = await db.promise().query(
            "SELECT * FROM users WHERE email = ?",
            [normalizedEmail]
        );

        if (users.length === 0) {
            return res.status(400).json({ message: "Invalid or expired reset code." });
        }

        const user = users[0];
        if (user.role === "admin") {
            return res.status(403).json({ message: "Admin passwords cannot be reset via OTP." });
        }

        if (!user.otp_code || !user.otp_expires_at || new Date() > new Date(user.otp_expires_at)) {
            return res.status(400).json({ message: "Reset code has expired. Please request a new one." });
        }

        if (!timingSafeOtpEqual(user.otp_code, String(otp))) {
            const lockedOut = await recordFailedOtpAttempt(normalizedEmail);
            return res.status(400).json({
                message: lockedOut
                    ? "Too many incorrect attempts. Please request a new reset code."
                    : "Invalid reset code."
            });
        }

        otpAttemptTracker.delete(normalizedEmail);
        const password_hash = await bcrypt.hash(newPassword, 10);

        await db.promise().query(
            "UPDATE users SET password_hash = ?, otp_code = NULL, otp_expires_at = NULL WHERE id = ?",
            [password_hash, user.id]
        );

        return res.status(200).json({ message: "Password reset successfully. You can now login." });
    } catch (error) {
        console.error("resetPassword error:", error);
        return res.status(500).json({ message: "Server error." });
    }
};

/**
 * PUT /api/auth/change-password
 * Change password for the logged-in user (requires current password).
 */
export const changePassword = async (req, res) => {
    try {
        const userId = req.user.id;
        const { currentPassword, newPassword } = req.body;

        if (!currentPassword || !newPassword) {
            return res.status(400).json({
                success: false,
                message: "Current password and new password are required."
            });
        }

        if (typeof newPassword !== "string" || newPassword.length < 6) {
            return res.status(400).json({
                success: false,
                message: "New password must be at least 6 characters."
            });
        }

        const [users] = await db.promise().query(
            "SELECT * FROM users WHERE id = ?",
            [userId]
        );

        if (users.length === 0) {
            return res.status(404).json({ success: false, message: "User not found." });
        }

        const user = users[0];
        const isMatch = await bcrypt.compare(currentPassword, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ success: false, message: "Current password is incorrect." });
        }

        const password_hash = await bcrypt.hash(newPassword, 10);

        await db.promise().query(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            [password_hash, userId]
        );

        const token = generateToken(userId, user.role, password_hash);
        return res.status(200).json({
            success: true,
            message: "Password changed successfully.",
            token
        });
    } catch (error) {
        console.error("changePassword error:", error);
        return res.status(500).json({ success: false, message: "Server error." });
    }
};

// Get customer profile
export const getCustomerProfile = async (req, res) => {
    try {
        const userId = req.user.id;

        const [users] = await db.promise().query(
            `SELECT id, full_name, email, phone, address, profile_image, created_at, role
             FROM users 
             WHERE id = ? AND role = 'customer'`,
            [userId]
        );

        if (users.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Customer profile not found."
            });
        }

        const [orderStats] = await db.promise().query(
            `SELECT 
                COUNT(*) as total_orders,
                COALESCE(SUM(total_amount), 0) as total_spent
             FROM orders 
             WHERE customer_id = ?`,
            [userId]
        );

        const profile = {
            ...users[0],
            total_orders: orderStats[0]?.total_orders || 0,
            total_spent: orderStats[0]?.total_spent || 0
        };

        return res.status(200).json({
            success: true,
            profile
        });
    } catch (error) {
        console.error("getCustomerProfile error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

// Update customer profile
export const updateCustomerProfile = async (req, res) => {
    try {
        const userId = req.user.id;
        const { full_name, phone, address } = req.body;

        const [users] = await db.promise().query(
            "SELECT role FROM users WHERE id = ?",
            [userId]
        );

        if (users.length === 0 || users[0].role !== "customer") {
            return res.status(403).json({
                success: false,
                message: "Access denied. Customer account required."
            });
        }

        const updates = [];
        const values = [];

        if (full_name !== undefined) {
            updates.push("full_name = ?");
            values.push(full_name);
        }

        if (phone !== undefined) {
            const [existingPhone] = await db.promise().query(
                "SELECT id FROM users WHERE phone = ? AND id != ?",
                [phone, userId]
            );

            if (existingPhone.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: "Phone number already in use by another account"
                });
            }

            updates.push("phone = ?");
            values.push(phone);
        }

        if (address !== undefined) {
            updates.push("address = ?");
            values.push(address);
        }

        if (updates.length === 0) {
            return res.status(400).json({
                success: false,
                message: "No fields to update."
            });
        }

        values.push(userId);

        await db.promise().query(
            `UPDATE users SET ${updates.join(", ")} WHERE id = ?`,
            values
        );

        return res.status(200).json({
            success: true,
            message: "Profile updated successfully."
        });
    } catch (error) {
        console.error("updateCustomerProfile error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

// Upload customer profile image
export const uploadCustomerProfileImage = async (req, res) => {
    try {
        const userId = req.user.id;

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "No image file provided."
            });
        }

        const [users] = await db.promise().query(
            "SELECT profile_image, full_name, email FROM users WHERE id = ?",
            [userId]
        );

        const username = sanitizeFolderName(users[0]?.full_name || users[0]?.email || String(userId));
        const folder = `tiffincraft/profiles/${username}`;

        if (users[0]?.profile_image) {
            await safeDeleteCloudinaryUrl(users[0].profile_image, [folder]).catch(() => {});
        }

        const result = await uploadToCloudinary(req.file.buffer, folder, {
            transformation: [
                { width: 400, height: 400, crop: "fill", gravity: "face" },
                { quality: "auto:good" },
                { fetch_format: "auto" }
            ]
        });

        const imageUrl = result.secure_url;

        await db.promise().query(
            "UPDATE users SET profile_image = ? WHERE id = ?",
            [imageUrl, userId]
        );

        return res.status(200).json({
            success: true,
            message: "Profile image uploaded successfully.",
            image_url: imageUrl,
            data: { url: imageUrl }
        });
    } catch (error) {
        console.error("uploadCustomerProfileImage error:", error);
        if (error.message === "Invalid file content signature.") {
            return res.status(400).json({ success: false, message: "Invalid image file." });
        }
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

// Get user profile
export const getUserProfile = async (req, res) => {
    try {
        const userId = req.user.id;

        const [users] = await db.promise().query(
            `SELECT id, full_name, email, phone, role, profile_image, address, latitude, longitude, is_active
             FROM users 
             WHERE id = ?`,
            [userId]
        );

        if (users.length === 0) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        const user = users[0];

        return res.status(200).json({
            success: true,
            user: {
                id: user.id,
                fullName: user.full_name,
                email: user.email,
                phone: user.phone,
                role: user.role,
                profileImage: user.profile_image,
                address: user.address,
                latitude: user.latitude,
                longitude: user.longitude,
                isActive: user.is_active
            }
        });
    } catch (error) {
        console.error("getUserProfile error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

// Update user profile
export const updateUserProfile = async (req, res) => {
    try {
        const userId = req.user.id;
        const { full_name, phone, address, latitude, longitude } = req.body;

        const updates = [];
        const values = [];

        if (full_name !== undefined) {
            updates.push("full_name = ?");
            values.push(full_name);
        }

        if (phone !== undefined) {
            const [existingPhone] = await db.promise().query(
                "SELECT id FROM users WHERE phone = ? AND id != ?",
                [phone, userId]
            );

            if (existingPhone.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: "Phone number already in use"
                });
            }

            updates.push("phone = ?");
            values.push(phone);
        }

        if (address !== undefined) {
            updates.push("address = ?");
            values.push(address);
        }

        if (latitude !== undefined) {
            const latNum = parseFloat(latitude);
            if (Number.isNaN(latNum) || latNum < -90 || latNum > 90) {
                return res.status(400).json({ success: false, message: "latitude must be a number in [-90,90]." });
            }
            updates.push("latitude = ?");
            values.push(latNum);
        }

        if (longitude !== undefined) {
            const lngNum = parseFloat(longitude);
            if (Number.isNaN(lngNum) || lngNum < -180 || lngNum > 180) {
                return res.status(400).json({ success: false, message: "longitude must be a number in [-180,180]." });
            }
            updates.push("longitude = ?");
            values.push(lngNum);
        }

        if (updates.length === 0) {
            return res.status(400).json({
                success: false,
                message: "No fields to update"
            });
        }

        values.push(userId);

        await db.promise().query(
            `UPDATE users SET ${updates.join(", ")} WHERE id = ?`,
            values
        );

        const [updatedUsers] = await db.promise().query(
            `SELECT id, full_name, email, phone, role, profile_image, address, latitude, longitude
             FROM users 
             WHERE id = ?`,
            [userId]
        );

        const user = updatedUsers[0];

        return res.status(200).json({
            success: true,
            message: "Profile updated successfully",
            user: {
                id: user.id,
                fullName: user.full_name,
                email: user.email,
                phone: user.phone,
                role: user.role,
                profileImage: user.profile_image,
                address: user.address,
                latitude: user.latitude,
                longitude: user.longitude
            }
        });
    } catch (error) {
        console.error("updateUserProfile error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

/**
 * PUT /api/auth/fcm-token
 * Save (or update) the logged-in user's FCM device token for push notifications.
 */
export const updateFcmToken = async (req, res) => {
    try {
        const userId = req.user.id;
        const { fcm_token } = req.body;

        if (!fcm_token || typeof fcm_token !== "string" || fcm_token.trim().length === 0 || fcm_token.length > 4096) {
            return res.status(400).json({
                success: false,
                message: "A valid fcm_token is required"
            });
        }

        await db.promise().query(
            "UPDATE users SET fcm_token = ? WHERE id = ?",
            [fcm_token.trim(), userId]
        );

        return res.status(200).json({
            success: true,
            message: "FCM token updated successfully"
        });
    } catch (error) {
        console.error("updateFcmToken error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

/**
 * POST /api/auth/logout
 * Clears the FCM token so a shared/test device stops receiving pushes meant
 * for this account after switching users on it.
 */
export const logoutUser = async (req, res) => {
    try {
        await db.promise().query(
            "UPDATE users SET fcm_token = NULL WHERE id = ?",
            [req.user.id]
        );

        return res.status(200).json({
            success: true,
            message: "Logged out successfully"
        });
    } catch (error) {
        console.error("logoutUser error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

/**
 * DELETE /api/auth/account
 * Self-service account deletion. Requires current password for confirmation.
 */
export const deleteOwnAccount = async (req, res) => {
    const connection = await db.promise().getConnection();
    try {
        const userId = req.user.id;
        const { password } = req.body;

        if (!password) {
            return res.status(400).json({
                success: false,
                message: "Current password is required to delete your account."
            });
        }

        const [users] = await connection.query(
            "SELECT id, password_hash, full_name, email, role FROM users WHERE id = ?",
            [userId]
        );

        if (users.length === 0) {
            return res.status(404).json({ success: false, message: "User not found." });
        }

        const user = users[0];
        if (user.role === "admin") {
            return res.status(403).json({
                success: false,
                message: "Admin accounts cannot be self-deleted."
            });
        }

        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ success: false, message: "Password is incorrect." });
        }

        await connection.beginTransaction();

        if (user.role === "cook") {
            const [[activeOrders]] = await connection.query(
                `SELECT COUNT(*) AS cnt FROM orders
                 WHERE cook_id = ? AND status IN ('pending', 'confirmed', 'accepted', 'preparing', 'ready')`,
                [userId]
            );
            if (Number(activeOrders?.cnt || 0) > 0) {
                await connection.rollback();
                return res.status(409).json({
                    success: false,
                    message: "Cannot delete account while you have active undelivered orders."
                });
            }

            const [[activeSubs]] = await connection.query(
                `SELECT COUNT(*) AS cnt FROM subscriptions
                 WHERE cook_id = ? AND status IN ('pending_verification', 'verified', 'scheduled', 'active', 'paused')`,
                [userId]
            );
            if (Number(activeSubs?.cnt || 0) > 0) {
                await connection.rollback();
                return res.status(409).json({
                    success: false,
                    message: "Cannot delete account while you have active or scheduled customer subscriptions."
                });
            }

            const [[unsettled]] = await connection.query(
                `SELECT COUNT(*) AS cnt FROM commission_settlements
                 WHERE cook_id = ? AND status IN ('pending', 'submitted', 'rejected') AND amount_due > COALESCE(amount_paid, 0)`,
                [userId]
            );
            if (Number(unsettled?.cnt || 0) > 0) {
                await connection.rollback();
                return res.status(409).json({
                    success: false,
                    message: "Cannot delete account while you have unpaid platform commission."
                });
            }
        } else if (user.role === "customer") {
            const [[activeOrders]] = await connection.query(
                `SELECT COUNT(*) AS cnt FROM orders
                 WHERE customer_id = ? AND status IN ('confirmed', 'accepted', 'preparing', 'ready')`,
                [userId]
            );
            if (Number(activeOrders?.cnt || 0) > 0) {
                await connection.rollback();
                return res.status(409).json({
                    success: false,
                    message: "Cannot delete account while an order is being prepared for you."
                });
            }
        }

        console.log(`🔴 User ${user.id} (${user.email}, ${user.role}) requested account deletion.`);
        await connection.query("DELETE FROM users WHERE id = ?", [userId]);
        await connection.commit();

        console.log(`✅ User ${user.id} (${user.email}) account permanently deleted.`);

        return res.status(200).json({
            success: true,
            message: "Your account has been permanently deleted. We're sorry to see you go."
        });
    } catch (error) {
        await connection.rollback();
        console.error("deleteOwnAccount error:", error);

        if (error.code === "ER_ROW_IS_REFERENCED_2" || error.code === "ER_ROW_IS_REFERENCED") {
            return res.status(409).json({
                success: false,
                message: "Unable to delete account due to linked records. Please contact support."
            });
        }

        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    } finally {
        connection.release();
    }
};

// Update profile image
export const updateProfileImage = async (req, res) => {
    try {
        const userId = req.user.id;

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "No image file provided"
            });
        }

        const [users] = await db.promise().query(
            "SELECT profile_image, full_name, email FROM users WHERE id = ?",
            [userId]
        );

        const username = sanitizeFolderName(users[0]?.full_name || users[0]?.email || String(userId));
        const folder = `tiffincraft/profiles/${username}`;

        if (users[0]?.profile_image) {
            await safeDeleteCloudinaryUrl(users[0].profile_image, [folder]).catch(() => {});
        }

        const result = await uploadToCloudinary(req.file.buffer, folder, {
            transformation: [
                { width: 400, height: 400, crop: "fill", gravity: "face" },
                { quality: "auto:good" },
                { fetch_format: "auto" }
            ]
        });

        const imageUrl = result.secure_url;

        await db.promise().query(
            "UPDATE users SET profile_image = ? WHERE id = ?",
            [imageUrl, userId]
        );

        return res.status(200).json({
            success: true,
            message: "Profile image updated successfully",
            profileImage: imageUrl,
            image_url: imageUrl
        });
    } catch (error) {
        console.error("updateProfileImage error:", error);
        if (error.message === "Invalid file content signature.") {
            return res.status(400).json({ success: false, message: "Invalid image file." });
        }
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};
