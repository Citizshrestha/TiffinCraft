import https from "https";
import db from "../config/db.js";
import { generateToken } from "../utils/jwt.js";

export const verifyGoogleToken = async (req, res) => {
    try {
        const { idToken, role } = req.body;

        if (!idToken || typeof idToken !== "string") {
            return res.status(400).json({ message: "ID token is required." });
        }

        if (role && !["customer", "cook"].includes(role)) {
            return res.status(400).json({ message: "Invalid role. Must be 'customer' or 'cook'." });
        }

        const googleUser = await verifyGoogleIdToken(idToken);
        if (!googleUser) {
            return res.status(401).json({ message: "Invalid Google token." });
        }

        const email = typeof googleUser.email === "string" ? googleUser.email.trim().toLowerCase() : "";
        const name = typeof googleUser.name === "string" && googleUser.name.trim()
            ? googleUser.name.trim()
            : "TiffinCraft User";
        const googleId = googleUser.sub;

        if (!email || !googleId) {
            return res.status(400).json({ message: "Verified email not provided by Google." });
        }

        const [existingByGoogle] = await db.promise().query(
            "SELECT * FROM users WHERE google_id = ?",
            [googleId]
        );

        if (existingByGoogle.length > 0) {
            const user = existingByGoogle[0];

            if (!user.is_active) {
                return res.status(403).json({ message: "Account is deactivated." });
            }
            if (user.role === "admin") {
                return res.status(403).json({ message: "Admin accounts must sign in with email and password." });
            }

            const token = generateToken(user.id, user.role, user.password_hash);

            return res.status(200).json({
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
        }

        const [existingByEmail] = await db.promise().query(
            "SELECT * FROM users WHERE email = ?",
            [email]
        );

        if (existingByEmail.length > 0) {
            const user = existingByEmail[0];

            if (!user.is_active) {
                return res.status(403).json({ message: "Account is deactivated." });
            }
            if (user.role === "admin") {
                return res.status(403).json({ message: "Admin accounts cannot be linked via Google Sign-In." });
            }

            await db.promise().query(
                "UPDATE users SET google_id = ?, auth_provider = ?, is_verified = true WHERE id = ?",
                [googleId, "google", user.id]
            );

            const token = generateToken(user.id, user.role, user.password_hash);

            return res.status(200).json({
                message: "Account linked successfully.",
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
        }

        const userRole = role || "customer";
        const [result] = await db.promise().query(
            `INSERT INTO users
             (full_name, email, password_hash, role, google_id,
              auth_provider, is_verified, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [name, email, "OAUTH_NO_PASSWORD", userRole, googleId, "google", true, true]
        );

        // Cook-side endpoints join on cook_profiles — create the row up front.
        if (userRole === "cook") {
            await db.promise().query(
                `INSERT INTO cook_profiles (user_id, kitchen_name, is_approved)
                 VALUES (?, ?, FALSE)`,
                [result.insertId, `${name}'s Kitchen`]
            );
        }

        const [newUser] = await db.promise().query(
            "SELECT * FROM users WHERE id = ?",
            [result.insertId]
        );

        const user = newUser[0];
        const token = generateToken(user.id, user.role, user.password_hash);

        return res.status(201).json({
            message: "Account created successfully.",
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
        console.error("Google verification error:", error);
        return res.status(500).json({ message: "Server error." });
    }
};

async function verifyGoogleIdToken(idToken) {
    const expectedClientId = process.env.GOOGLE_CLIENT_ID;
    if (!expectedClientId) {
        console.error("GOOGLE_CLIENT_ID is not configured; refusing Google ID token verification.");
        return null;
    }

    return new Promise((resolve) => {
        const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`;

        const request = https.get(url, { timeout: 5000 }, (response) => {
            let data = "";

            response.on("data", (chunk) => {
                data += chunk;
            });

            response.on("end", () => {
                if (response.statusCode !== 200) {
                    return resolve(null);
                }
                try {
                    const parsed = JSON.parse(data);

                    if (parsed.error || !parsed.sub) {
                        return resolve(null);
                    }
                    if (parsed.aud !== expectedClientId) {
                        console.error("Invalid Google token audience:", parsed.aud);
                        return resolve(null);
                    }
                    if (
                        parsed.iss !== "accounts.google.com" &&
                        parsed.iss !== "https://accounts.google.com"
                    ) {
                        console.error("Invalid Google token issuer:", parsed.iss);
                        return resolve(null);
                    }
                    if (parsed.email_verified !== true && parsed.email_verified !== "true") {
                        console.error("Google email is not verified");
                        return resolve(null);
                    }
                    const expSeconds = Number(parsed.exp);
                    if (!Number.isFinite(expSeconds) || Date.now() >= expSeconds * 1000) {
                        console.error("Google token expired");
                        return resolve(null);
                    }

                    resolve({
                        sub: parsed.sub,
                        email: parsed.email,
                        name: parsed.name,
                        picture: parsed.picture
                    });
                } catch (error) {
                    console.error("Google token parse error:", error);
                    resolve(null);
                }
            });
        }).on("error", (error) => {
            console.error("Google verification request error:", error);
            resolve(null);
        }).on("timeout", () => {
            request.destroy();
            console.error("Google verification timeout");
            resolve(null);
        });
    });
}
