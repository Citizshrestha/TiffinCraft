import rateLimit, { ipKeyGenerator } from "express-rate-limit";

/**
 * Per-user rate limits for endpoints that create money-moving state.
 *
 * Keyed on the authenticated user id, not the IP — a shared NAT (a hostel, a
 * campus, one mobile carrier) would otherwise let one abusive account throttle
 * everybody else, and a single user on rotating mobile IPs would sail past an
 * IP-keyed limit. That means these MUST be mounted after `protect`.
 *
 * 429 is chosen deliberately: the Android FailoverInterceptor treats 502/503/504
 * as its own dev tunnel misbehaving and swallows the body, so a rate-limit
 * message sent with those codes would never reach the user.
 */
function perUserLimiter({ windowMs, limit, message }) {
    return rateLimit({
        windowMs,
        limit,
        standardHeaders: "draft-7",
        legacyHeaders: false,
        keyGenerator: (req) =>
            req.user?.id ? `u:${req.user.id}` : `ip:${ipKeyGenerator(req.ip)}`,
        handler: (_req, res) => res.status(429).json({ success: false, message })
    });
}

/**
 * Public unauthenticated auth limiter keyed on IP + normalized email (when
 * supplied), capping credential stuffing, OTP brute-force, and email bombing.
 */
function publicAuthLimiter({ windowMs, limit, message, includeEmail = true }) {
    return rateLimit({
        windowMs,
        limit,
        standardHeaders: "draft-7",
        legacyHeaders: false,
        keyGenerator: (req) => {
            const ip = ipKeyGenerator(req.ip);
            if (!includeEmail) return `ip:${ip}`;
            const email =
                typeof req.body?.email === "string"
                    ? req.body.email.trim().toLowerCase().slice(0, 120)
                    : "";
            return email ? `ip:${ip}:e:${email}` : `ip:${ip}`;
        },
        handler: (_req, res) => res.status(429).json({ success: false, message })
    });
}

export const authLoginLimiter = publicAuthLimiter({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    message: "Too many login attempts. Please wait 15 minutes before trying again."
});

export const authRegisterLimiter = publicAuthLimiter({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    includeEmail: false,
    message: "Too many registration attempts from this network. Please try again later."
});

export const authOtpVerifyLimiter = publicAuthLimiter({
    windowMs: 15 * 60 * 1000,
    limit: 8,
    message: "Too many verification attempts. Please wait before trying again."
});

export const authOtpResendLimiter = publicAuthLimiter({
    windowMs: 15 * 60 * 1000,
    limit: 4,
    message: "Too many code requests. Please wait a few minutes before requesting another code."
});

export const authPasswordResetLimiter = publicAuthLimiter({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    message: "Too many password reset attempts. Please wait 15 minutes before trying again."
});

export const authGoogleLimiter = publicAuthLimiter({
    windowMs: 15 * 60 * 1000,
    limit: 15,
    includeEmail: false,
    message: "Too many sign-in attempts. Please wait a few minutes before trying again."
});

export const referralApplyLimiter = perUserLimiter({
    windowMs: 60 * 60 * 1000,
    limit: 8,
    message: "Too many referral code attempts. Please try again later."
});

/**
 * Subscription checkout. Each call mints a transaction_uuid and a signed eSewa
 * form, so an unbounded loop here would spray dead PENDING rows at the gateway.
 * 6 per 10 minutes still leaves room for genuine retries after a failed or
 * abandoned payment.
 */
export const subscriptionInitiateLimiter = perUserLimiter({
    windowMs: 10 * 60 * 1000,
    limit: 6,
    message: "Too many payment attempts. Please wait a few minutes before trying again."
});

/**
 * Cook daily-availability toggle. One call fans a push notification out to every
 * one of that cook's active subscribers, so an unbounded loop of
 * close/reopen/close is a way to spam a hundred customers' phones at will — and
 * to burn the FCM quota the whole platform shares. 12 per hour is far more than
 * a real kitchen needs (a cook closes a day, occasionally undoes a mistake)
 * while capping the blast radius of a stolen token.
 */
export const cookAvailabilityLimiter = perUserLimiter({
    windowMs: 60 * 60 * 1000,
    limit: 12,
    message: "Too many availability changes. Please wait a while before changing more dates."
});

/**
 * Per-day skip toggle. Cheap for us, but it notifies the cook every time, and a
 * customer flipping one day back and forth is a pager for someone's kitchen.
 */
export const skipDayLimiter = perUserLimiter({
    windowMs: 60 * 60 * 1000,
    limit: 20,
    message: "Too many changes to your delivery days. Please wait a while before making more."
});

/**
 * The per-day sent/received handshake.
 *
 * Separate from skipDayLimiter, and much higher, because the traffic shape is
 * different: a busy cook legitimately marks one meal sent for EVERY subscriber,
 * every single day, so a 20/hour cap would lock out the 21st customer's meal
 * through no fault of anyone's. Each call notifies exactly one person (unlike a
 * closure, which fans out to every subscriber at once), so the blast radius of a
 * stolen token is one push per call rather than a hundred.
 */
export const dayHandshakeLimiter = perUserLimiter({
    windowMs: 60 * 60 * 1000,
    limit: 120,
    message: "Too many delivery confirmations in a row. Please wait a few minutes."
});

/** File uploads consume third-party storage and image-processing quota. */
export const uploadLimiter = perUserLimiter({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    message: "Too many uploads. Please wait a few minutes before trying again."
});
