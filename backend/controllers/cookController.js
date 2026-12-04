import db from "../config/db.js";
import {
    uploadToCloudinary,
    isOwnedCloudinaryAsset,
    safeDeleteCloudinaryUrl,
    sanitizeFolderName
} from "../services/uploadService.js";

const PUBLIC_COOK_COLUMNS = `
    cp.user_id,
    cp.kitchen_name,
    cp.food_type,
    cp.description,
    cp.bio,
    cp.specialties,
    cp.capacity_per_day,
    cp.rating,
    cp.total_orders,
    cp.is_verified,
    cp.is_approved,
    cp.is_holiday_mode,
    cp.operating_hours
`;

function sanitizePublicBankQrJson(rawBankDetails) {
    if (!rawBankDetails) return null;
    try {
        const parsed = typeof rawBankDetails === "string" ? JSON.parse(rawBankDetails) : rawBankDetails;
        if (!parsed || typeof parsed !== "object") return null;
        const out = {};
        for (const key of ["esewa_qr_url", "khalti_qr_url", "bank_qr_url"]) {
            if (typeof parsed[key] === "string" && parsed[key].startsWith("https://res.cloudinary.com/")) {
                out[key] = parsed[key];
            }
        }
        return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
    } catch {
        return null;
    }
}

export const setupCookProfile = async (req, res) => {
    try {
        const userId = req.user.id;
        const { kitchen_name, food_type, description, capacity_per_day } = req.body;

        if (!kitchen_name || !food_type || !description) {
            return res.status(400).json({
                success: false,
                message: "Kitchen name, food type, and description are required."
            });
        }

        const [existing] = await db.promise().query(
            "SELECT id FROM cook_profiles WHERE user_id = ?",
            [userId]
        );

        if (existing.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Cook profile not found. Please register again."
            });
        }

        await db.promise().query(
            `UPDATE cook_profiles
             SET kitchen_name = ?, food_type = ?, description = ?, capacity_per_day = ?
             WHERE user_id = ?`,
            [kitchen_name, food_type, description, capacity_per_day || 0, userId]
        );

        return res.status(200).json({
            success: true,
            message: "Cook profile set up successfully!"
        });
    } catch (error) {
        console.error("setupCookProfile error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

export const uploadCookProfileImage = async (req, res) => {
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
        console.error("uploadCookProfileImage error:", error);
        if (error.message === "Invalid file content signature.") {
            return res.status(400).json({ success: false, message: "Invalid image file." });
        }
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

export const getMyCookProfile = async (req, res) => {
    try {
        const userId = req.user.id;

        const [profiles] = await db.promise().query(
            `SELECT cp.*, u.full_name, u.email, u.phone, u.profile_image, u.address,
                    u.created_at AS user_created_at,
                    (SELECT COALESCE(AVG(r.rating), 0) FROM reviews r WHERE r.cook_id = cp.user_id) AS live_rating,
                    (SELECT COUNT(*) FROM reviews r WHERE r.cook_id = cp.user_id) AS total_reviews
             FROM cook_profiles cp
             JOIN users u ON cp.user_id = u.id
             WHERE cp.user_id = ?`,
            [userId]
        );

        if (profiles.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Cook profile not found."
            });
        }

        const liveRating = parseFloat(profiles[0].live_rating) || 0;
        const formattedProfile = {
            ...profiles[0],
            rating: liveRating > 0 ? liveRating : (parseFloat(profiles[0].rating) || 0),
            total_reviews: parseInt(profiles[0].total_reviews, 10) || 0
        };

        return res.status(200).json({
            success: true,
            profile: formattedProfile
        });
    } catch (error) {
        console.error("getMyCookProfile error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

export const updateCookProfile = async (req, res) => {
    try {
        const userId = req.user.id;
        const { kitchen_name, food_type, description, capacity_per_day, bio, specialties } = req.body;

        const [profile] = await db.promise().query(
            "SELECT user_id FROM cook_profiles WHERE user_id = ?",
            [userId]
        );

        if (profile.length === 0) {
            return res.status(403).json({
                success: false,
                message: "You don't have permission to update this profile."
            });
        }

        const updates = [];
        const values = [];

        if (kitchen_name !== undefined) {
            updates.push("kitchen_name = ?");
            values.push(kitchen_name);
        }
        if (food_type !== undefined) {
            updates.push("food_type = ?");
            values.push(food_type);
        }
        if (description !== undefined) {
            updates.push("description = ?");
            values.push(description);
        }
        if (capacity_per_day !== undefined) {
            updates.push("capacity_per_day = ?");
            values.push(capacity_per_day);
        }
        if (bio !== undefined) {
            updates.push("bio = ?");
            values.push(bio);
        }
        if (specialties !== undefined) {
            updates.push("specialties = ?");
            values.push(specialties);
        }

        if (updates.length === 0) {
            return res.status(400).json({
                success: false,
                message: "No fields to update."
            });
        }

        values.push(userId);

        await db.promise().query(
            `UPDATE cook_profiles SET ${updates.join(", ")} WHERE user_id = ?`,
            values
        );

        return res.status(200).json({
            success: true,
            message: "Profile updated successfully."
        });
    } catch (error) {
        console.error("updateCookProfile error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

export const getAllCooks = async (req, res) => {
    try {
        const search = typeof req.query.search === "string" ? req.query.search.trim() : "";

        let query = `SELECT ${PUBLIC_COOK_COLUMNS}, u.full_name, u.profile_image, u.address, u.id AS id,
                    (SELECT COUNT(*) FROM meals m WHERE m.cook_id = u.id AND m.is_available = TRUE) AS dish_count,
                    (SELECT COUNT(*) FROM reviews r WHERE r.cook_id = u.id) AS review_count
             FROM cook_profiles cp
             JOIN users u ON cp.user_id = u.id
             WHERE u.is_active = TRUE AND cp.is_approved = TRUE`;

        const params = [];
        if (search) {
            query += ` AND (u.full_name LIKE ? OR u.address LIKE ? OR cp.kitchen_name LIKE ?
                             OR cp.food_type LIKE ? OR cp.specialties LIKE ?)`;
            const like = `%${search}%`;
            params.push(like, like, like, like, like);
        }

        query += ` ORDER BY cp.rating DESC, cp.total_orders DESC`;

        const [cooks] = await db.promise().query(query, params);

        const formattedCooks = cooks.map((cook) => ({
            ...cook,
            rating: parseFloat(cook.rating) || 0
        }));

        return res.status(200).json({
            success: true,
            cooks: formattedCooks
        });
    } catch (error) {
        console.error("getAllCooks error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

export const getCookById = async (req, res) => {
    try {
        const { cookId } = req.params;

        const [cooks] = await db.promise().query(
            `SELECT ${PUBLIC_COOK_COLUMNS}, cp.bank_details,
                    u.full_name, u.profile_image, u.address, u.id AS id,
                    (SELECT COUNT(*) FROM meals m WHERE m.cook_id = u.id AND m.is_available = TRUE) AS dish_count,
                    (SELECT COUNT(*) FROM reviews r WHERE r.cook_id = u.id) AS review_count,
                    (SELECT COUNT(*) FROM reviews r WHERE r.cook_id = u.id) AS total_reviews,
                    (SELECT COUNT(*) FROM orders o WHERE o.cook_id = u.id AND o.status IN ('delivered', 'completed')) AS total_orders
             FROM cook_profiles cp
             JOIN users u ON cp.user_id = u.id
             WHERE u.id = ? AND u.is_active = TRUE AND cp.is_approved = TRUE`,
            [cookId]
        );

        if (cooks.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Cook not found."
            });
        }

        const formattedCook = {
            ...cooks[0],
            bank_details: sanitizePublicBankQrJson(cooks[0].bank_details),
            rating: parseFloat(cooks[0].rating) || 0
        };

        return res.status(200).json({
            success: true,
            cook: formattedCook
        });
    } catch (error) {
        console.error("getCookById error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

export const getCookDashboard = async (req, res) => {
    try {
        const cookId = req.user.id;

        const [[todayOrders]] = await db.promise().query(
            `SELECT COUNT(*) as count
             FROM orders
             WHERE cook_id = ? AND DATE(created_at) = CURDATE()`,
            [cookId]
        );

        const [[yesterdayOrders]] = await db.promise().query(
            `SELECT COUNT(*) as count
             FROM orders
             WHERE cook_id = ? AND DATE(created_at) = CURDATE() - INTERVAL 1 DAY`,
            [cookId]
        );

        const todayOrdersCount = todayOrders.count || 0;
        const yesterdayOrdersCount = yesterdayOrders.count || 0;
        let todayOrdersChange = 0;
        if (yesterdayOrdersCount > 0) {
            todayOrdersChange = ((todayOrdersCount - yesterdayOrdersCount) / yesterdayOrdersCount) * 100;
        } else if (todayOrdersCount > 0) {
            todayOrdersChange = 100;
        }

        const [[todayEarnings]] = await db.promise().query(
            `SELECT COALESCE(SUM(total_amount), 0) as amount
             FROM orders
             WHERE cook_id = ?
             AND DATE(CONVERT_TZ(delivered_at, '+00:00', '+05:45')) = CURDATE()
             AND status = 'delivered'`,
            [cookId]
        );

        const [[yesterdayEarnings]] = await db.promise().query(
            `SELECT COALESCE(SUM(total_amount), 0) as amount
             FROM orders
             WHERE cook_id = ?
             AND DATE(CONVERT_TZ(delivered_at, '+00:00', '+05:45')) = CURDATE() - INTERVAL 1 DAY
             AND status = 'delivered'`,
            [cookId]
        );

        const todayEarningsAmount = parseFloat(todayEarnings.amount) || 0;
        const yesterdayEarningsAmount = parseFloat(yesterdayEarnings.amount) || 0;
        let todayEarningsChange = 0;
        if (yesterdayEarningsAmount > 0) {
            todayEarningsChange = ((todayEarningsAmount - yesterdayEarningsAmount) / yesterdayEarningsAmount) * 100;
        } else if (todayEarningsAmount > 0) {
            todayEarningsChange = 100;
        }

        const [[activeSubscriptions]] = await db.promise().query(
            `SELECT COUNT(*) as count
             FROM subscriptions
             WHERE cook_id = ?
             AND status IN ('active', 'scheduled')
             AND payment_status = 'verified'`,
            [cookId]
        );

        const activeOrdersCount = activeSubscriptions.count || 0;
        const activeOrdersChange = 0;

        const [[ratingData]] = await db.promise().query(
            `SELECT
                COALESCE(AVG(rating), 0) as avg_rating,
                COUNT(*) as review_count
             FROM reviews
             WHERE cook_id = ?`,
            [cookId]
        );

        const [[lastWeekRating]] = await db.promise().query(
            `SELECT COALESCE(AVG(rating), 0) as avg_rating
             FROM reviews
             WHERE cook_id = ?
             AND DATE(created_at) >= CURDATE() - INTERVAL 7 DAY
             AND DATE(created_at) < CURDATE()`,
            [cookId]
        );

        const avgRating = parseFloat(ratingData.avg_rating) || 0;
        const lastWeekAvgRating = parseFloat(lastWeekRating.avg_rating) || 0;
        let ratingChange = 0;
        if (lastWeekAvgRating > 0) {
            ratingChange = avgRating - lastWeekAvgRating;
        } else if (avgRating > 0) {
            ratingChange = avgRating;
        }

        return res.status(200).json({
            success: true,
            dashboard: {
                today_orders: {
                    count: todayOrdersCount,
                    change_percentage: Math.round(todayOrdersChange * 10) / 10,
                    vs_label: "vs yesterday"
                },
                today_earnings: {
                    amount: todayEarningsAmount,
                    change_percentage: Math.round(todayEarningsChange * 10) / 10,
                    vs_label: "vs yesterday"
                },
                active_orders: {
                    count: activeOrdersCount,
                    change_percentage: Math.round(activeOrdersChange * 10) / 10,
                    vs_label: "vs last week"
                },
                average_rating: {
                    rating: Math.round(avgRating * 10) / 10,
                    change_value: Math.round(ratingChange * 10) / 10,
                    review_count: ratingData.review_count || 0,
                    vs_label: "based on " + (ratingData.review_count || 0) + " reviews"
                }
            }
        });
    } catch (error) {
        console.error("getCookDashboard error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

export const updateCookCompleteProfile = async (req, res) => {
    try {
        const userId = req.user.id;
        const {
            full_name,
            phone,
            address,
            latitude,
            longitude,
            kitchen_name,
            food_type,
            description,
            capacity_per_day,
            bio,
            specialties
        } = req.body;

        const userUpdates = [];
        const userValues = [];

        if (full_name !== undefined) {
            userUpdates.push("full_name = ?");
            userValues.push(full_name);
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
            userUpdates.push("phone = ?");
            userValues.push(phone);
        }
        if (address !== undefined) {
            userUpdates.push("address = ?");
            userValues.push(address);
        }
        if (latitude !== undefined) {
            const latNum = parseFloat(latitude);
            if (Number.isNaN(latNum) || latNum < -90 || latNum > 90) {
                return res.status(400).json({ success: false, message: "latitude must be a number in [-90,90]." });
            }
            userUpdates.push("latitude = ?");
            userValues.push(latNum);
        }
        if (longitude !== undefined) {
            const lngNum = parseFloat(longitude);
            if (Number.isNaN(lngNum) || lngNum < -180 || lngNum > 180) {
                return res.status(400).json({ success: false, message: "longitude must be a number in [-180,180]." });
            }
            userUpdates.push("longitude = ?");
            userValues.push(lngNum);
        }

        if (userUpdates.length > 0) {
            userValues.push(userId);
            await db.promise().query(
                `UPDATE users SET ${userUpdates.join(", ")} WHERE id = ?`,
                userValues
            );
        }

        const cookUpdates = [];
        const cookValues = [];

        if (kitchen_name !== undefined) {
            cookUpdates.push("kitchen_name = ?");
            cookValues.push(kitchen_name);
        }
        if (food_type !== undefined) {
            cookUpdates.push("food_type = ?");
            cookValues.push(food_type);
        }
        if (description !== undefined) {
            cookUpdates.push("description = ?");
            cookValues.push(description);
        }
        if (capacity_per_day !== undefined) {
            cookUpdates.push("capacity_per_day = ?");
            cookValues.push(capacity_per_day);
        }
        if (bio !== undefined) {
            cookUpdates.push("bio = ?");
            cookValues.push(bio);
        }
        if (specialties !== undefined) {
            cookUpdates.push("specialties = ?");
            cookValues.push(specialties);
        }

        if (cookUpdates.length > 0) {
            cookValues.push(userId);
            await db.promise().query(
                `UPDATE cook_profiles SET ${cookUpdates.join(", ")} WHERE user_id = ?`,
                cookValues
            );
        }

        if (userUpdates.length === 0 && cookUpdates.length === 0) {
            return res.status(400).json({
                success: false,
                message: "No fields to update"
            });
        }

        const [profiles] = await db.promise().query(
            `SELECT cp.*, u.full_name, u.email, u.phone, u.profile_image, u.address, u.latitude, u.longitude
             FROM cook_profiles cp
             JOIN users u ON cp.user_id = u.id
             WHERE cp.user_id = ?`,
            [userId]
        );

        const formattedProfile = {
            ...profiles[0],
            rating: parseFloat(profiles[0].rating) || 0
        };

        return res.status(200).json({
            success: true,
            message: "Profile updated successfully",
            profile: formattedProfile
        });
    } catch (error) {
        console.error("updateCookCompleteProfile error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

export const updateHolidayMode = async (req, res) => {
    try {
        const userId = req.user.id;
        const { is_holiday_mode } = req.body;

        if (is_holiday_mode === undefined) {
            return res.status(400).json({
                success: false,
                message: "is_holiday_mode field is required"
            });
        }

        await db.promise().query(
            "UPDATE cook_profiles SET is_holiday_mode = ? WHERE user_id = ?",
            [!!is_holiday_mode, userId]
        );

        const io = req.app.get("io");
        if (io) {
            io.emit("cookAvailabilityChanged", {
                cook_id: userId,
                is_holiday_mode: !!is_holiday_mode
            });
        }

        return res.status(200).json({
            success: true,
            message: `Holiday mode ${is_holiday_mode ? "enabled" : "disabled"} successfully`,
            is_holiday_mode: !!is_holiday_mode
        });
    } catch (error) {
        console.error("updateHolidayMode error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

export const updateOperatingHours = async (req, res) => {
    try {
        const userId = req.user.id;
        const { operating_hours } = req.body;

        if (!operating_hours || typeof operating_hours !== "object" || Array.isArray(operating_hours)) {
            return res.status(400).json({
                success: false,
                message: "operating_hours object is required"
            });
        }

        const validDays = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
        const isValid = Object.keys(operating_hours).every((day) => validDays.includes(day.toLowerCase()));

        if (!isValid) {
            return res.status(400).json({
                success: false,
                message: "Invalid operating_hours format. Must contain valid days of week."
            });
        }

        await db.promise().query(
            "UPDATE cook_profiles SET operating_hours = ? WHERE user_id = ?",
            [JSON.stringify(operating_hours), userId]
        );

        return res.status(200).json({
            success: true,
            message: "Operating hours updated successfully",
            operating_hours
        });
    } catch (error) {
        console.error("updateOperatingHours error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

// PUT /api/cook/profile/bank-details
export const updateBankDetails = async (req, res) => {
    try {
        const userId = req.user.id;
        const { bank_details } = req.body;

        if (!bank_details || typeof bank_details !== "object" || Array.isArray(bank_details)) {
            return res.status(400).json({
                success: false,
                message: "bank_details object is required"
            });
        }

        const [cookRows] = await db.promise().query(
            `SELECT cp.kitchen_name, u.full_name
             FROM cook_profiles cp
             JOIN users u ON u.id = cp.user_id
             WHERE cp.user_id = ?`,
            [userId]
        );
        if (cookRows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Cook profile not found"
            });
        }

        const folderName = sanitizeFolderName(
            cookRows[0].kitchen_name || cookRows[0].full_name || String(userId)
        )
            .replace(/_/g, " ")
            .replace(/\b\w/g, (c) => c.toUpperCase());
        const allowedPrefix = `cook/${folderName}/Bank Details`;

        const allowedKeys = ["esewa_qr_url", "khalti_qr_url", "bank_qr_url"];
        const sanitized = {};
        for (const key of allowedKeys) {
            if (bank_details[key] === undefined) continue;
            const val = bank_details[key];
            if (val === null || val === "") {
                sanitized[key] = null;
                continue;
            }
            if (typeof val !== "string" || !isOwnedCloudinaryAsset(val, [allowedPrefix])) {
                return res.status(400).json({
                    success: false,
                    message: `Invalid ${key}. Upload QR images through /api/upload/bank-qr first.`
                });
            }
            sanitized[key] = val;
        }

        await db.promise().query(
            "UPDATE cook_profiles SET bank_details = ? WHERE user_id = ?",
            [JSON.stringify(sanitized), userId]
        );

        const [profiles] = await db.promise().query(
            `SELECT cp.*, u.full_name, u.email, u.phone, u.profile_image, u.address
             FROM cook_profiles cp
             JOIN users u ON cp.user_id = u.id
             WHERE cp.user_id = ?`,
            [userId]
        );

        const formattedProfile = {
            ...profiles[0],
            rating: parseFloat(profiles[0].rating) || 0
        };

        return res.status(200).json({
            success: true,
            message: "Bank details updated successfully",
            profile: formattedProfile
        });
    } catch (error) {
        console.error("updateBankDetails error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

const MAX_RADIUS_KM = 20;
const DEFAULT_RADIUS_KM = 10;

export const getNearbyCooks = async (req, res) => {
    try {
        const lat = parseFloat(req.query.lat);
        const lng = parseFloat(req.query.lng);
        let radiusKm = req.query.radius_km !== undefined
            ? parseFloat(req.query.radius_km)
            : DEFAULT_RADIUS_KM;

        if (Number.isNaN(lat) || Number.isNaN(lng)) {
            return res.status(400).json({ success: false, message: "lat and lng are required numeric query parameters." });
        }
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
            return res.status(400).json({ success: false, message: "lat must be in [-90,90] and lng in [-180,180]." });
        }
        if (Number.isNaN(radiusKm) || radiusKm <= 0) {
            return res.status(400).json({ success: false, message: "radius_km must be a positive number." });
        }
        radiusKm = Math.min(radiusKm, MAX_RADIUS_KM);

        const baseQuery =
            `SELECT ${PUBLIC_COOK_COLUMNS}, u.full_name, u.profile_image, u.address, u.id AS id,
                    u.latitude, u.longitude,
                    (SELECT COUNT(*) FROM meals m WHERE m.cook_id = u.id AND m.is_available = TRUE) AS dish_count,
                    (SELECT COUNT(*) FROM reviews r WHERE r.cook_id = u.id) AS review_count,
                    (6371 * ACOS(LEAST(1,
                        COS(RADIANS(?)) * COS(RADIANS(u.latitude)) *
                        COS(RADIANS(u.longitude) - RADIANS(?)) +
                        SIN(RADIANS(?)) * SIN(RADIANS(u.latitude))
                    ))) AS distance_km
             FROM cook_profiles cp
             JOIN users u ON cp.user_id = u.id
             WHERE u.is_active = TRUE
               AND cp.is_approved = TRUE
               AND cp.is_holiday_mode = 0
               AND u.latitude IS NOT NULL
               AND u.longitude IS NOT NULL`;

        let [cooks] = await db.promise().query(
            `${baseQuery}
             HAVING distance_km <= ?
             ORDER BY distance_km ASC
             LIMIT 100`,
            [lat, lng, lat, radiusKm]
        );

        if (cooks.length === 0) {
            [cooks] = await db.promise().query(
                `${baseQuery}
                 ORDER BY distance_km ASC
                 LIMIT 5`,
                [lat, lng, lat]
            );
        }

        const formattedCooks = cooks.map((cook) => ({
            ...cook,
            rating: parseFloat(cook.rating) || 0,
            latitude: parseFloat(cook.latitude),
            longitude: parseFloat(cook.longitude),
            distance_km: Math.round(cook.distance_km * 100) / 100
        }));

        return res.status(200).json({ success: true, cooks: formattedCooks });
    } catch (error) {
        console.error("getNearbyCooks error:", error);
        return res.status(500).json({ success: false, message: "Server error." });
    }
};
