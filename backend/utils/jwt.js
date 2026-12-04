import crypto from "crypto";
import jwt from "jsonwebtoken";

/**
 * Short HMAC fingerprint of the account's current password_hash.
 * Embedded in JWT claims so changing or resetting a password immediately
 * invalidates all previously issued tokens without needing a schema migration.
 */
export const computePasswordFingerprint = (passwordHash) => {
    if (typeof passwordHash !== "string") return null;
    return crypto
        .createHmac("sha256", process.env.JWT_SECRET || "tiffincraft-fp")
        .update(passwordHash)
        .digest("hex")
        .slice(0, 16);
};

export const generateToken = (id, role, passwordHash = undefined) => {
    const payload = { id, role };
    if (typeof passwordHash === "string") {
        payload.pwd_fp = computePasswordFingerprint(passwordHash);
    }
    return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "7d" });
};
