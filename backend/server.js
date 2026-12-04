import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import http from "http";
import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { transporter } from "./utils/emailService.js";
import db from "./config/db.js";
import authRoutes from "./routes/authRoutes.js";
import cookRoutes from "./routes/cookRoutes.js";
import mealRoutes from "./routes/mealRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import reviewRoutes from "./routes/reviewRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import chatRoutes from "./routes/chatRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";
import esewaEpayRoutes from "./routes/esewaEpayRoutes.js";
import refundRoutes from "./routes/refundRoutes.js";
import commissionRoutes from "./routes/commissionRoutes.js";
import customerDashboardRoutes from "./routes/customerDashboardRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import favoritesRoutes from "./routes/favoritesRoutes.js";
import cartRoutes from "./routes/cartRoutes.js";
import uploadRoutes from "./routes/uploadRoutes.js";
import referralRoutes from "./routes/referralRoutes.js";
import subscriptionRoutes from "./routes/subscriptionRoutes.js";
import subscriptionPlanRoutes from "./routes/subscriptionPlanRoutes.js";
import comboRoutes from "./routes/comboRoutes.js";
import customMealRoutes from "./routes/customMealRoutes.js";
import maintenanceRoutes from "./routes/maintenanceRoutes.js";
import { startSubscriptionJob } from "./jobs/subscriptionOrderJob.js";
import { startEsewaBookingCleanupJob } from "./jobs/esewaBookingCleanupJob.js";
import { startCommissionSettlementJob } from "./jobs/commissionSettlementJob.js";
import { startCookWorkspaceReminders } from "./jobs/cookWorkspaceReminderJob.js";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import fs from "fs";
import getLanIp from "./utils/lanIp.js";
import { initFirebase } from "./config/firebaseAdmin.js";
import { markOnline, markOffline, isOnline } from "./utils/onlineUsers.js";
import { computePasswordFingerprint } from "./utils/jwt.js";

dotenv.config();

const app = express();
app.disable("x-powered-by");

const server = http.createServer(app);

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const allowedOrigins = (process.env.CLIENT_URL || "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);

const DEV_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2|192\.168\.\d{1,3}\.\d{1,3})(:\d+)?$/;

const loggedRejections = new Set();

function corsOrigin(origin, callback) {
    if (!origin) return callback(null, true);

    const normalized = origin.replace(/\/$/, "");
    if (allowedOrigins.includes(normalized)) return callback(null, true);
    if (process.env.NODE_ENV !== "production" && DEV_ORIGIN.test(normalized)) {
        return callback(null, true);
    }

    if (!loggedRejections.has(normalized)) {
        loggedRejections.add(normalized);
        console.warn(`⚠️  CORS rejected origin: ${normalized} — add it to CLIENT_URL if it is yours`);
    }
    return callback(null, false);
}

const io = new Server(server, {
    cors: {
        origin: corsOrigin,
        methods: ["GET", "POST"],
        credentials: true
    }
});

/** Emit presence updates only to users who share a conversation with userId. */
async function emitPresenceToConversationPeers(userId, onlineState) {
    try {
        const [peers] = await db.promise().query(
            `SELECT DISTINCT IF(customer_id = ?, cook_id, customer_id) AS peer_id
             FROM conversations
             WHERE customer_id = ? OR cook_id = ?`,
            [userId, userId, userId]
        );
        for (const row of peers) {
            if (row.peer_id) {
                io.to(`user_${row.peer_id}`).emit("presenceChanged", {
                    user_id: userId,
                    is_online: onlineState
                });
            }
        }
    } catch (err) {
        console.error("Failed to broadcast scoped presence update:", err.message);
    }
}

io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token || typeof token !== "string") {
        return next(new Error("Authentication required"));
    }
    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (_error) {
        return next(new Error("Invalid token"));
    }

    try {
        const [users] = await db.promise().query(
            "SELECT id, role, is_active, password_hash FROM users WHERE id = ? LIMIT 1",
            [decoded.id]
        );
        const currentUser = users[0];
        if (!currentUser || !currentUser.is_active) {
            return next(new Error("Account inactive"));
        }
        if (typeof currentUser.password_hash === "string") {
            const expectedFp = computePasswordFingerprint(currentUser.password_hash);
            if (!decoded.pwd_fp || decoded.pwd_fp !== expectedFp) {
                return next(new Error("Session expired"));
            }
        }
        socket.user = {
            ...decoded,
            id: currentUser.id,
            role: currentUser.role
        };
        next();
    } catch (err) {
        console.error("Socket authentication lookup failed:", err.message);
        next(new Error("Authentication unavailable"));
    }
});

io.on("connection", (socket) => {
    console.log(`🔌 Socket connected: ${socket.id} (User: ${socket.user.id})`);
    socket.join(`user_${socket.user.id}`);

    const wasOnline = isOnline(socket.user.id);
    markOnline(socket.user.id);
    if (!wasOnline) {
        emitPresenceToConversationPeers(socket.user.id, true);
    }

    socket.on("joinChatRoom", async (conversationId) => {
        const convId = parseInt(conversationId, 10);
        if (!Number.isInteger(convId) || convId <= 0) return;
        try {
            const [rows] = await db.promise().query(
                "SELECT customer_id, cook_id FROM conversations WHERE id = ?",
                [convId]
            );
            if (rows.length > 0) {
                const c = rows[0];
                if (c.customer_id === socket.user.id || c.cook_id === socket.user.id) {
                    socket.join(`chat_${convId}`);
                    console.log(`💬 Socket ${socket.id} joined chat_${convId}`);
                } else {
                    console.warn(`⚠️  Socket ${socket.id} denied access to chat_${convId}`);
                }
            }
        } catch (error) {
            console.error("Error joining chat room:", error);
        }
    });

    socket.on("leaveChatRoom", (conversationId) => {
        const convId = parseInt(conversationId, 10);
        if (Number.isInteger(convId) && convId > 0) {
            socket.leave(`chat_${convId}`);
        }
    });

    socket.on("chatTyping", (data) => {
        const convId = parseInt(data?.conversation_id, 10);
        if (!Number.isInteger(convId) || convId <= 0) return;
        const roomName = `chat_${convId}`;
        // Require the socket to have legitimately joined the conversation room first
        if (!socket.rooms.has(roomName)) return;
        socket.to(roomName).emit("chatTyping", {
            conversation_id: convId,
            user_id: socket.user.id
        });
    });

    socket.on("joinOrderRoom", async (orderId) => {
        const parsedOrderId = parseInt(orderId, 10);
        if (!Number.isInteger(parsedOrderId) || parsedOrderId <= 0) return;
        try {
            const [order] = await db.promise().query(
                "SELECT customer_id, cook_id FROM orders WHERE id = ?",
                [parsedOrderId]
            );
            if (order.length > 0) {
                const o = order[0];
                if (o.customer_id === socket.user.id || o.cook_id === socket.user.id) {
                    socket.join(`order_${parsedOrderId}`);
                    console.log(`📦 Socket ${socket.id} joined order_${parsedOrderId}`);
                } else {
                    console.warn(`⚠️  Socket ${socket.id} denied access to order_${parsedOrderId}`);
                }
            }
        } catch (error) {
            console.error("Error joining order room:", error);
        }
    });

    socket.on("joinCookRoom", (cookId) => {
        if (socket.user.role === "cook" && socket.user.id === parseInt(cookId, 10)) {
            socket.join(`cook_${socket.user.id}`);
            console.log(`👨‍🍳 Cook ${socket.user.id} joined their room`);
        } else {
            console.warn(`⚠️  Socket ${socket.id} denied access to cook room ${cookId}`);
        }
    });

    socket.on("disconnect", () => {
        console.log(`🔌 Socket disconnected: ${socket.id}`);
        markOffline(socket.user.id);
        if (!isOnline(socket.user.id)) {
            emitPresenceToConversationPeers(socket.user.id, false);
        }
    });
});

app.set("io", io);

// Baseline HTTP security headers across all responses
app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "geolocation=(self), camera=(), microphone=()");
    if (process.env.NODE_ENV === "production") {
        res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
});

if (allowedOrigins.length) {
    console.log(`🔒 CORS allowlist: ${allowedOrigins.join(", ")}`);
} else {
    console.warn(
        "⚠️  CORS: CLIENT_URL is empty — browser clients will be blocked. " +
        "The Android app is unaffected (it sends no Origin header)."
    );
}

app.use(cors({
    origin: corsOrigin,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true
}));

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));

app.use((req, _res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
    next();
});

app.get("/", (_req, res) => {
    res.json({
        status: "success",
        message: "TiffinCraft API is running ✓",
        version: "1.0.0",
        timestamp: new Date().toISOString()
    });
});

app.get("/api/health", (_req, res) => {
    res.status(200).json({
        status: "ok",
        uptime_seconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString()
    });
});

app.get("/api/health/db", (_req, res) => {
    db.getConnection((err, connection) => {
        if (err) {
            return res.status(503).json({
                status: "error",
                database: "disconnected",
                ...(process.env.NODE_ENV !== "production" ? { error: err.message } : {}),
                timestamp: new Date().toISOString()
            });
        }
        connection.release();
        return res.json({
            status: "ok",
            database: "connected",
            timestamp: new Date().toISOString()
        });
    });
});

// ── Dynamic tunnel URL discovery (development only) ──────────
const tunnelConfigPath = join(__dirname, "tunnel-config.json");
const LAN_IP = getLanIp();

app.get("/api/config", (_req, res) => {
    if (process.env.NODE_ENV === "production") {
        return res.status(404).json({ message: "Route not found." });
    }

    let tunnelConfig = null;
    try {
        if (fs.existsSync(tunnelConfigPath)) {
            tunnelConfig = JSON.parse(fs.readFileSync(tunnelConfigPath, "utf-8"));
        }
    } catch (e) {
        console.warn("⚠️  Could not read tunnel-config.json:", e.message);
    }

    res.json({
        tunnel: tunnelConfig,
        lan: {
            baseUrl: `http://${LAN_IP}:${PORT}/api/`,
            serverUrl: `http://${LAN_IP}:${PORT}`
        },
        timestamp: new Date().toISOString()
    });
});

app.use("/api/auth", authRoutes);
app.use("/api/cook", cookRoutes);
app.use("/api/meals", mealRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/reviews", reviewRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/customer", customerDashboardRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/favorites", favoritesRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/payments", esewaEpayRoutes);
app.use("/api/refunds", refundRoutes);
app.use("/api/commission", commissionRoutes);
app.use("/api/referrals", referralRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/subscription-plans", subscriptionPlanRoutes);
app.use("/api/combos", comboRoutes);
app.use("/api/custom-meals", customMealRoutes);
app.use("/api/maintenance", maintenanceRoutes);

app.use((_req, res) => {
    res.status(404).json({ message: "Route not found." });
});

app.use((err, _req, res, _next) => {
    console.error(`[ERROR] ${err.stack || err.message}`);
    const status = err.status || 500;
    res.status(status).json({
        message: status >= 500 ? "Internal server error." : (err.message || "Request error.")
    });
});

const PORT = process.env.PORT || 5000;

(function preflightEnv() {
    const isProd = process.env.NODE_ENV === "production";

    const fatal = ["DB_HOST", "DB_USER", "DB_NAME", "JWT_SECRET"].filter((k) => !process.env[k]);
    if (fatal.length) {
        console.error(`❌ Missing required environment variable(s): ${fatal.join(", ")}`);
        console.error("   Set them in your host's dashboard (or .env locally) and redeploy.");
        process.exit(1);
    }

    if (!isProd) return;

    const checks = [
        ["PUBLIC_BASE_URL", "eSewa redirect/callback URLs will fall back to an unreachable LAN address — payments cannot complete"],
        ["ESEWA_EPAY_PRODUCT_CODE", "ePay v2 sandbox defaults are disabled in production — subscription payment forms would be signed with null"],
        ["ESEWA_EPAY_SECRET_KEY", "ePay v2 signature key missing — eSewa will reject every payment form"],
        ["ESEWA_EPAY_FORM_URL", "ePay v2 form endpoint missing — no default exists in production"],
        ["ESEWA_EPAY_STATUS_URL", "ePay v2 status endpoint missing — server-side payment re-verification cannot run"],
        ["CLIENT_URL", "admin dashboard origin unset — CORS and emailed links fall back to defaults"],
        ["SMTP_HOST", "transactional email (verification, approvals) will not send"]
    ];
    const missing = checks.filter(([k]) => !process.env[k]);
    if (missing.length) {
        console.warn(`\n⚠️  NODE_ENV=production but ${missing.length} variable(s) are unset:`);
        missing.forEach(([k, why]) => console.warn(`   • ${k} — ${why}`));
        console.warn("");
    }

    if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON
        && !process.env.FIREBASE_SERVICE_ACCOUNT_PATH
        && !process.env.FIREBASE_PROJECT_ID) {
        console.warn("⚠️  No Firebase credentials — push notifications are disabled (the API still works).");
    }
})();

db.getConnection((err, connection) => {
    if (err) {
        console.error("❌ Database connection failed:", err.message);
        process.exit(1);
    }
    connection.release();
    console.log("✅ Database connected");

    initFirebase();

    if (process.env.BREVO_API_KEY) {
        console.log("✅ Mail transport — Brevo HTTPS API (SMTP is fallback only)");
    } else {
        transporter.verify((smtpErr) => {
            if (smtpErr) {
                console.warn(`⚠️  SMTP not ready: ${smtpErr.message}`);
                console.warn("   ↳ if this host blocks outbound SMTP, set BREVO_API_KEY to send over HTTPS.");
            } else {
                console.log(`✅ SMTP ready — ${process.env.SMTP_HOST}`);
            }
        });
    }

    startSubscriptionJob();
    startEsewaBookingCleanupJob();
    startCommissionSettlementJob();
    startCookWorkspaceReminders(io);

    server.listen(PORT, "0.0.0.0", () => {
        console.log(`\n✅ Server running on port ${PORT}`);
        if (process.env.NODE_ENV === "production") {
            const base = process.env.PUBLIC_BASE_URL || "(PUBLIC_BASE_URL not set)";
            console.log(`🌍 Public base:      ${base}`);
            console.log(`🔍 Health check:     ${base}/api/health`);
            console.log(`🩺 DB health:        ${base}/api/health/db`);
        } else {
            console.log(`🌐 Local:            http://localhost:${PORT}`);
            console.log(`📱 Android Emulator: http://10.0.2.2:${PORT}`);
            console.log(`🔍 Health check:     http://localhost:${PORT}/api/health`);
        }
        console.log(`🔌 Socket.IO:        ready\n`);
    });
});

const shutdown = (signal) => {
    console.log(`\n${signal} received — shutting down gracefully`);
    server.close(() => {
        db.end(() => {
            console.log("✅ DB pool closed. Exiting.");
            process.exit(0);
        });
    });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
