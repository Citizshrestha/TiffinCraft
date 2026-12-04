import db from "../config/db.js";
import { notifyNewReview, notifyReviewLiked, notifyReviewReply } from "../utils/notificationHelper.js";

export const addReview = async (req, res) => {
    const connection = await db.promise().getConnection();

    try {
        const customerId = req.user.id;
        const { order_id, cook_id, rating, comment } = req.body;

        if (!order_id || !cook_id || rating === undefined || rating === null) {
            return res.status(400).json({
                success: false,
                message: "order_id, cook_id and rating are required."
            });
        }

        const parsedRating = Number(rating);
        if (!Number.isInteger(parsedRating) || parsedRating < 1 || parsedRating > 5) {
            return res.status(400).json({
                success: false,
                message: "Rating must be a whole number between 1 and 5."
            });
        }

        const [orders] = await connection.query(
            `SELECT * FROM orders
             WHERE id = ? AND customer_id = ? AND status IN ('delivered', 'completed')`,
            [order_id, customerId]
        );

        if (orders.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Order not found or not delivered yet."
            });
        }

        if (Number(orders[0].cook_id) !== Number(cook_id)) {
            return res.status(400).json({
                success: false,
                message: "This order does not belong to the specified cook."
            });
        }

        const [existing] = await connection.query(
            "SELECT id FROM reviews WHERE order_id = ? AND customer_id = ?",
            [order_id, customerId]
        );

        if (existing.length > 0) {
            return res.status(400).json({
                success: false,
                message: "You have already reviewed this order."
            });
        }

        await connection.beginTransaction();

        const [insertResult] = await connection.query(
            `INSERT INTO reviews (order_id, customer_id, cook_id, rating, comment)
             VALUES (?, ?, ?, ?, ?)`,
            [order_id, customerId, orders[0].cook_id, parsedRating, comment || null]
        );

        const reviewId = insertResult.insertId;

        const [ratingResult] = await connection.query(
            `SELECT AVG(rating) as avg_rating
             FROM reviews WHERE cook_id = ?`,
            [orders[0].cook_id]
        );

        await connection.query(
            `UPDATE cook_profiles
             SET rating = ?
             WHERE user_id = ?`,
            [
                parseFloat(ratingResult[0].avg_rating).toFixed(2),
                orders[0].cook_id
            ]
        );

        const [customer] = await connection.query(
            "SELECT full_name FROM users WHERE id = ?",
            [customerId]
        );

        await connection.commit();

        const customerName = customer.length > 0 ? customer[0].full_name : "A customer";
        await notifyNewReview(orders[0].cook_id, reviewId, customerName, parsedRating);

        const io = req.app.get("io");
        if (io) {
            io.to(`user_${orders[0].cook_id}`).emit("newNotification", {
                type: "review",
                title: "New Review Received!",
                message: `${customerName} gave you ${parsedRating} stars${"⭐".repeat(parsedRating)}${comment ? `: "${comment}"` : ""}`,
                reference_id: reviewId,
                reference_type: "review",
                created_at: new Date().toISOString()
            });
        }

        return res.status(201).json({
            success: true,
            message: "Review submitted successfully."
        });
    } catch (error) {
        await connection.rollback();
        console.error("addReview error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    } finally {
        connection.release();
    }
};

// PUT /api/reviews/:reviewId — customer edits their own review
export const updateReview = async (req, res) => {
    const connection = await db.promise().getConnection();

    try {
        const customerId = req.user.id;
        const { reviewId } = req.params;
        const { rating, comment } = req.body;

        const parsedRating = Number(rating);
        if (!Number.isInteger(parsedRating) || parsedRating < 1 || parsedRating > 5) {
            return res.status(400).json({
                success: false,
                message: "Rating must be a whole number between 1 and 5."
            });
        }

        const [reviews] = await connection.query(
            "SELECT id, cook_id FROM reviews WHERE id = ? AND customer_id = ?",
            [reviewId, customerId]
        );

        if (reviews.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Review not found."
            });
        }

        const cookId = reviews[0].cook_id;

        await connection.beginTransaction();

        await connection.query(
            "UPDATE reviews SET rating = ?, comment = ?, updated_at = NOW() WHERE id = ?",
            [parsedRating, comment || null, reviewId]
        );

        const [ratingResult] = await connection.query(
            "SELECT AVG(rating) as avg_rating FROM reviews WHERE cook_id = ?",
            [cookId]
        );

        await connection.query(
            "UPDATE cook_profiles SET rating = ? WHERE user_id = ?",
            [parseFloat(ratingResult[0].avg_rating).toFixed(2), cookId]
        );

        const [customer] = await connection.query(
            "SELECT full_name FROM users WHERE id = ?",
            [customerId]
        );

        await connection.commit();

        const customerName = customer.length > 0 ? customer[0].full_name : "A customer";
        const stars = "⭐".repeat(parsedRating);
        await notifyNewReview(cookId, reviewId, customerName, parsedRating);

        const io = req.app.get("io");
        if (io) {
            io.to(`user_${cookId}`).emit("newNotification", {
                type: "review",
                title: "Review Updated",
                message: `${customerName} updated their review to ${parsedRating} stars ${stars}${comment ? `: "${comment}"` : ""}`,
                reference_id: reviewId,
                reference_type: "review",
                created_at: new Date().toISOString()
            });
        }

        return res.status(200).json({
            success: true,
            message: "Review updated successfully."
        });
    } catch (error) {
        await connection.rollback();
        console.error("updateReview error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    } finally {
        connection.release();
    }
};

// DELETE /api/reviews/:reviewId — customer deletes their own review
export const deleteReview = async (req, res) => {
    const connection = await db.promise().getConnection();

    try {
        const customerId = req.user.id;
        const { reviewId } = req.params;

        const [reviews] = await connection.query(
            "SELECT id, cook_id FROM reviews WHERE id = ? AND customer_id = ?",
            [reviewId, customerId]
        );

        if (reviews.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Review not found."
            });
        }

        const cookId = reviews[0].cook_id;

        await connection.beginTransaction();

        await connection.query("DELETE FROM reviews WHERE id = ?", [reviewId]);

        const [ratingResult] = await connection.query(
            "SELECT AVG(rating) as avg_rating FROM reviews WHERE cook_id = ?",
            [cookId]
        );
        const newRating = ratingResult[0].avg_rating !== null
            ? parseFloat(ratingResult[0].avg_rating).toFixed(2)
            : 0;

        await connection.query(
            "UPDATE cook_profiles SET rating = ? WHERE user_id = ?",
            [newRating, cookId]
        );

        await connection.commit();

        return res.status(200).json({
            success: true,
            message: "Review deleted successfully."
        });
    } catch (error) {
        await connection.rollback();
        console.error("deleteReview error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    } finally {
        connection.release();
    }
};

export const getCookReviews = async (req, res) => {
    try {
        const { cookId } = req.params;

        const [reviews] = await db.promise().query(
            `SELECT r.*, u.full_name as customer_name,
                    (SELECT COUNT(*) FROM review_likes rl WHERE rl.review_id = r.id) AS like_count,
                    u.profile_image as customer_image,
                    cook.full_name as cook_name
             FROM reviews r
             JOIN users u ON r.customer_id = u.id
             JOIN users cook ON r.cook_id = cook.id
             WHERE r.cook_id = ?
             ORDER BY r.created_at DESC`,
            [cookId]
        );

        const [summary] = await db.promise().query(
            `SELECT 
                AVG(rating) as average_rating,
                COUNT(*) as total_reviews,
                SUM(CASE WHEN rating = 5 THEN 1 ELSE 0 END) as five_star,
                SUM(CASE WHEN rating = 4 THEN 1 ELSE 0 END) as four_star,
                SUM(CASE WHEN rating = 3 THEN 1 ELSE 0 END) as three_star,
                SUM(CASE WHEN rating = 2 THEN 1 ELSE 0 END) as two_star,
                SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END) as one_star
             FROM reviews WHERE cook_id = ?`,
            [cookId]
        );

        return res.status(200).json({
            success: true,
            summary: summary[0],
            reviews
        });
    } catch (error) {
        console.error("getCookReviews error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

export const getMyReviews = async (req, res) => {
    try {
        const customerId = req.user.id;

        const [reviews] = await db.promise().query(
            `SELECT r.*, u.full_name as cook_name,
                    cp.kitchen_name
             FROM reviews r
             JOIN users u ON r.cook_id = u.id
             JOIN cook_profiles cp ON u.id = cp.user_id
             WHERE r.customer_id = ?
             ORDER BY r.created_at DESC`,
            [customerId]
        );

        return res.status(200).json({
            success: true,
            reviews
        });
    } catch (error) {
        console.error("getMyReviews error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

// GET /api/reviews/cook/my
export const getMyCookReviews = async (req, res) => {
    try {
        const cookId = req.user.id;

        const [reviews] = await db.promise().query(
            `SELECT r.*,
                    (SELECT COUNT(*) FROM review_likes rl WHERE rl.review_id = r.id) AS like_count,
                    u.full_name as customer_name,
                    u.profile_image as customer_image,
                    cook.full_name as cook_name
             FROM reviews r
             JOIN users u ON r.customer_id = u.id
             JOIN users cook ON r.cook_id = cook.id
             WHERE r.cook_id = ?
             ORDER BY r.created_at DESC`,
            [cookId]
        );

        const [summary] = await db.promise().query(
            `SELECT
                AVG(rating) as average_rating,
                COUNT(*) as total_reviews,
                SUM(CASE WHEN rating = 5 THEN 1 ELSE 0 END) as five_star,
                SUM(CASE WHEN rating = 4 THEN 1 ELSE 0 END) as four_star,
                SUM(CASE WHEN rating = 3 THEN 1 ELSE 0 END) as three_star,
                SUM(CASE WHEN rating = 2 THEN 1 ELSE 0 END) as two_star,
                SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END) as one_star
             FROM reviews WHERE cook_id = ?`,
            [cookId]
        );

        return res.status(200).json({
            success: true,
            summary: summary[0],
            reviews
        });
    } catch (error) {
        console.error("getMyCookReviews error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error."
        });
    }
};

// PUT /api/reviews/:reviewId/reply
export const replyToReview = async (req, res) => {
    try {
        const cookId = req.user.id;
        const { reviewId } = req.params;
        const { cook_reply } = req.body;

        if (!cook_reply || cook_reply.trim() === "") {
            return res.status(400).json({
                success: false,
                message: "Reply text is required"
            });
        }

        const [reviews] = await db.promise().query(
            `SELECT r.id, r.cook_id, r.customer_id, cook.full_name AS cook_name
             FROM reviews r
             JOIN users cook ON cook.id = r.cook_id
             WHERE r.id = ?`,
            [reviewId]
        );

        if (reviews.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Review not found"
            });
        }

        if (reviews[0].cook_id !== cookId) {
            return res.status(403).json({
                success: false,
                message: "You can only reply to your own reviews"
            });
        }

        await db.promise().query(
            "UPDATE reviews SET cook_reply = ?, cook_reply_at = NOW() WHERE id = ?",
            [cook_reply.trim().slice(0, 1000), reviewId]
        );

        const review = reviews[0];
        const cookName = review.cook_name || "Your cook";
        const title = "Cook Replied to Your Review";
        const message = `${cookName} replied to your review`;

        await notifyReviewReply(review.customer_id, reviewId, cookName);

        const io = req.app.get("io");
        if (io) {
            io.to(`user_${review.customer_id}`).emit("newNotification", {
                type: "review",
                title,
                message,
                reference_id: Number(reviewId),
                reference_type: "review",
                created_at: new Date().toISOString()
            });
        }

        return res.status(200).json({
            success: true,
            message: "Reply posted successfully"
        });
    } catch (error) {
        console.error("replyToReview error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

// DELETE /api/reviews/:reviewId/reply — cook removes only their own response.
export const deleteReviewReply = async (req, res) => {
    try {
        const cookId = req.user.id;
        const { reviewId } = req.params;
        const [result] = await db.promise().query(
            "UPDATE reviews SET cook_reply = NULL, cook_reply_at = NULL WHERE id = ? AND cook_id = ? AND cook_reply IS NOT NULL",
            [reviewId, cookId]
        );
        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: "Reply not found." });
        return res.status(200).json({ success: true, message: "Reply deleted." });
    } catch (error) {
        console.error("deleteReviewReply error:", error);
        return res.status(500).json({ success: false, message: "Server error." });
    }
};

// POST /api/reviews/:reviewId/like — an idempotent acknowledgement from the owning cook.
export const likeReview = async (req, res) => {
    try {
        const cookId = req.user.id;
        const { reviewId } = req.params;
        const [reviews] = await db.promise().query(
            `SELECT r.id, r.customer_id, u.full_name AS cook_name
             FROM reviews r
             JOIN users u ON u.id = r.cook_id
             WHERE r.id = ? AND r.cook_id = ?`,
            [reviewId, cookId]
        );
        if (reviews.length === 0) return res.status(404).json({ success: false, message: "Review not found." });

        const [likeResult] = await db.promise().query(
            "INSERT IGNORE INTO review_likes (review_id, cook_id) VALUES (?, ?)",
            [reviewId, cookId]
        );

        if (likeResult.affectedRows > 0) {
            const review = reviews[0];
            const cookName = review.cook_name || "Your cook";
            await notifyReviewLiked(review.customer_id, reviewId, cookName);

            const io = req.app.get("io");
            if (io) {
                io.to(`user_${review.customer_id}`).emit("newNotification", {
                    type: "review",
                    title: "Cook Liked Your Review",
                    message: `${cookName} liked your review`,
                    reference_id: Number(reviewId),
                    reference_type: "review",
                    created_at: new Date().toISOString()
                });
            }
        }
        return res.status(200).json({ success: true, message: "Review liked." });
    } catch (error) {
        console.error("likeReview error:", error);
        return res.status(500).json({ success: false, message: "Server error." });
    }
};

// DELETE /api/reviews/:reviewId/like — remove the owning cook's acknowledgement.
export const unlikeReview = async (req, res) => {
    try {
        const cookId = req.user.id;
        const { reviewId } = req.params;
        const [reviews] = await db.promise().query(
            "SELECT id FROM reviews WHERE id = ? AND cook_id = ?",
            [reviewId, cookId]
        );
        if (reviews.length === 0) return res.status(404).json({ success: false, message: "Review not found." });

        await db.promise().query(
            "DELETE FROM review_likes WHERE review_id = ? AND cook_id = ?",
            [reviewId, cookId]
        );
        return res.status(200).json({ success: true, message: "Review unliked." });
    } catch (error) {
        console.error("unlikeReview error:", error);
        return res.status(500).json({ success: false, message: "Server error." });
    }
};

// DELETE /api/reviews/:reviewId/cook — restricted to admins or disabled for self-serving censorship.
export const deleteCookReview = async (req, res) => {
    return res.status(403).json({
        success: false,
        message: "Cooks cannot delete customer reviews. Please reply to the review or contact support to report abuse."
    });
};
