import db from "../config/db.js";
import { createNotification, notifyNewOrder } from "../utils/notificationHelper.js";

const MAX_CART_QTY = 100;

// GET /api/cart — get current user's full cart, grouped by cook
export const getCart = async (req, res) => {
    try {
        const customerId = req.user.id;
        const [rows] = await db.promise().query(
            `SELECT 
                ci.id AS cart_item_id, ci.meal_id, ci.cook_id, ci.quantity,
                m.name AS meal_name, m.price, m.image_url, m.is_available,
                u.full_name AS cook_name, cp.kitchen_name
             FROM cart_items ci
             JOIN meals m ON ci.meal_id = m.id
             JOIN users u ON ci.cook_id = u.id
             LEFT JOIN cook_profiles cp ON cp.user_id = ci.cook_id
             WHERE ci.customer_id = ?
             ORDER BY ci.cook_id, ci.created_at`,
            [customerId]
        );

        const grouped = {};
        let grandTotal = 0;

        for (const row of rows) {
            const lineTotal = Number((parseFloat(row.price) * row.quantity).toFixed(2));
            grandTotal = Number((grandTotal + lineTotal).toFixed(2));

            if (!grouped[row.cook_id]) {
                grouped[row.cook_id] = {
                    cook_id: row.cook_id,
                    cook_name: row.cook_name,
                    kitchen_name: row.kitchen_name,
                    items: [],
                    subtotal: 0,
                };
            }
            grouped[row.cook_id].items.push({
                cart_item_id: row.cart_item_id,
                meal_id: row.meal_id,
                meal_name: row.meal_name,
                price: row.price,
                image_url: row.image_url,
                quantity: row.quantity,
                is_available: !!row.is_available,
                line_total: lineTotal,
            });
            grouped[row.cook_id].subtotal = Number((grouped[row.cook_id].subtotal + lineTotal).toFixed(2));
        }

        res.status(200).json({
            success: true,
            cart_groups: Object.values(grouped),
            grand_total: grandTotal,
            item_count: rows.reduce((sum, r) => sum + r.quantity, 0),
        });
    } catch (error) {
        console.error("getCart error:", error);
        res.status(500).json({ success: false, message: "Failed to fetch cart" });
    }
};

// POST /api/cart — add item to cart (or increment if exists)
export const addToCart = async (req, res) => {
    try {
        const customerId = req.user.id;
        const { meal_id, quantity } = req.body;

        if (!meal_id) {
            return res.status(400).json({ success: false, message: "meal_id is required" });
        }

        const qty = quantity === undefined || quantity === null ? 1 : Number(quantity);
        if (!Number.isInteger(qty) || qty < 1 || qty > MAX_CART_QTY) {
            return res.status(400).json({
                success: false,
                message: `quantity must be a whole number between 1 and ${MAX_CART_QTY}`
            });
        }

        const [meals] = await db.promise().query(
            `SELECT m.id, m.cook_id, m.is_available
             FROM meals m
             JOIN users u ON u.id = m.cook_id
             JOIN cook_profiles cp ON cp.user_id = m.cook_id
             WHERE m.id = ? AND u.is_active = TRUE AND cp.is_approved = TRUE`,
            [meal_id]
        );
        if (meals.length === 0) {
            return res.status(404).json({ success: false, message: "Meal not found" });
        }
        if (!meals[0].is_available) {
            return res.status(400).json({ success: false, message: "Meal is currently unavailable" });
        }
        const cookId = meals[0].cook_id;
        if (Number(cookId) === Number(customerId)) {
            return res.status(400).json({ success: false, message: "You cannot order from your own kitchen" });
        }

        const [[existing]] = await db.promise().query(
            "SELECT quantity FROM cart_items WHERE customer_id = ? AND meal_id = ?",
            [customerId, meal_id]
        );
        if (existing && Number(existing.quantity) + qty > MAX_CART_QTY) {
            return res.status(400).json({
                success: false,
                message: `Maximum quantity per item is ${MAX_CART_QTY}`
            });
        }

        await db.promise().query(
            `INSERT INTO cart_items (customer_id, meal_id, cook_id, quantity)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE quantity = LEAST(quantity + VALUES(quantity), ?)`,
            [customerId, meal_id, cookId, qty, MAX_CART_QTY]
        );

        res.status(200).json({ success: true, message: "Added to cart" });
    } catch (error) {
        console.error("addToCart error:", error);
        res.status(500).json({ success: false, message: "Failed to add to cart" });
    }
};

// PUT /api/cart/:cartItemId — set absolute quantity
export const updateCartItem = async (req, res) => {
    try {
        const customerId = req.user.id;
        const { cartItemId } = req.params;
        const { quantity } = req.body;

        const qty = Number(quantity);
        if (!Number.isInteger(qty) || qty < 1 || qty > MAX_CART_QTY) {
            return res.status(400).json({
                success: false,
                message: `quantity must be a whole number between 1 and ${MAX_CART_QTY}`
            });
        }

        const [result] = await db.promise().query(
            "UPDATE cart_items SET quantity = ? WHERE id = ? AND customer_id = ?",
            [qty, cartItemId, customerId]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: "Cart item not found" });
        }

        res.status(200).json({ success: true, message: "Cart updated" });
    } catch (error) {
        console.error("updateCartItem error:", error);
        res.status(500).json({ success: false, message: "Failed to update cart" });
    }
};

// DELETE /api/cart/:cartItemId — remove single item
export const removeCartItem = async (req, res) => {
    try {
        const customerId = req.user.id;
        const { cartItemId } = req.params;

        const [result] = await db.promise().query(
            "DELETE FROM cart_items WHERE id = ? AND customer_id = ?",
            [cartItemId, customerId]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: "Cart item not found" });
        }

        res.status(200).json({ success: true, message: "Item removed from cart" });
    } catch (error) {
        console.error("removeCartItem error:", error);
        res.status(500).json({ success: false, message: "Failed to remove item" });
    }
};

// DELETE /api/cart — clear entire cart
export const clearCart = async (req, res) => {
    try {
        const customerId = req.user.id;
        await db.promise().query("DELETE FROM cart_items WHERE customer_id = ?", [customerId]);
        res.status(200).json({ success: true, message: "Cart cleared" });
    } catch (error) {
        console.error("clearCart error:", error);
        res.status(500).json({ success: false, message: "Failed to clear cart" });
    }
};

// POST /api/cart/checkout — convert cart into one order per cook atomically
export const checkoutCart = async (req, res) => {
    const conn = await db.promise().getConnection();
    try {
        const customerId = req.user.id;
        const {
            delivery_address,
            delivery_latitude,
            delivery_longitude,
            special_instructions,
            payment_method,
        } = req.body;

        if (!delivery_address || !String(delivery_address).trim()) {
            return res.status(400).json({ success: false, message: "delivery_address is required" });
        }

        const validPaymentMethods = ["cod", "online"];
        const selectedPaymentMethod = payment_method || "cod";
        if (!validPaymentMethods.includes(selectedPaymentMethod)) {
            return res.status(400).json({
                success: false,
                message: "payment_method must be 'cod' or 'online'",
            });
        }

        await conn.beginTransaction();

        // Lock cart items inside the transaction so concurrent double-taps cannot create duplicate orders
        const [cartRows] = await conn.query(
            `SELECT ci.id AS cart_item_id, ci.meal_id, m.cook_id AS cook_id, ci.quantity,
                    m.price, m.is_available, m.name AS meal_name,
                    u.is_active AS cook_active, cp.is_approved AS cook_approved
             FROM cart_items ci
             JOIN meals m ON ci.meal_id = m.id
             JOIN users u ON u.id = m.cook_id
             JOIN cook_profiles cp ON cp.user_id = m.cook_id
             WHERE ci.customer_id = ?
             FOR UPDATE`,
            [customerId]
        );

        if (cartRows.length === 0) {
            await conn.rollback();
            return res.status(400).json({ success: false, message: "Cart is empty" });
        }

        const unavailable = cartRows.filter(
            (r) => !r.is_available || !r.cook_active || !r.cook_approved || r.quantity < 1 || r.quantity > MAX_CART_QTY
        );
        if (unavailable.length > 0) {
            await conn.rollback();
            return res.status(400).json({
                success: false,
                message: "Some items in your cart are no longer available",
                unavailable_meal_ids: unavailable.map((r) => r.meal_id),
            });
        }

        const byCook = {};
        for (const row of cartRows) {
            if (!byCook[row.cook_id]) byCook[row.cook_id] = [];
            byCook[row.cook_id].push(row);
        }

        const [customerRows] = await conn.query(
            "SELECT full_name FROM users WHERE id = ?",
            [customerId]
        );
        const customerName = customerRows[0]?.full_name || "A customer";

        const createdOrders = [];

        for (const cookId of Object.keys(byCook)) {
            const items = byCook[cookId];
            const totalAmount = Number(
                items
                    .reduce((sum, i) => sum + parseFloat(i.price) * Number(i.quantity), 0)
                    .toFixed(2)
            );
            const mealSummary = items
                .map((i) => `${i.quantity}x ${i.meal_name}`)
                .join(", ");

            const [orderResult] = await conn.query(
                `INSERT INTO orders 
                    (customer_id, cook_id, total_amount, status, delivery_address, 
                     delivery_latitude, delivery_longitude, special_instructions,
                     payment_method, payment_status)
                 VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, 'pending')`,
                [
                    customerId,
                    cookId,
                    totalAmount,
                    String(delivery_address).trim(),
                    delivery_latitude || null,
                    delivery_longitude || null,
                    special_instructions || null,
                    selectedPaymentMethod,
                ]
            );
            const orderId = orderResult.insertId;

            for (const item of items) {
                await conn.query(
                    `INSERT INTO order_items (order_id, meal_id, quantity, price_at_time)
                     VALUES (?, ?, ?, ?)`,
                    [orderId, item.meal_id, item.quantity, item.price]
                );
            }

            createdOrders.push({
                order_id: orderId,
                cook_id: parseInt(cookId, 10),
                total_amount: totalAmount,
                meals: mealSummary,
            });
        }

        await conn.query("DELETE FROM cart_items WHERE customer_id = ?", [customerId]);
        await conn.commit();

        const io = req.app.get("io");
        for (const order of createdOrders) {
            if (io) {
                io.to(`cook_${order.cook_id}`).emit("newOrder", {
                    orderId: order.order_id,
                    customerId,
                    customerName,
                    mealSummary: order.meals,
                    total_amount: order.total_amount,
                    delivery_address,
                    payment_method: selectedPaymentMethod,
                });
            }
            try {
                await createNotification(
                    order.cook_id,
                    "New Order Received! 🎉",
                    `${customerName} ordered ${order.meals} — ₹${Number(order.total_amount).toFixed(0)}`,
                    "new_order",
                    order.order_id,
                    "order",
                    {
                        pushData: {
                            type: "new_order",
                            orderId: String(order.order_id),
                            customerName: customerName || "",
                            totalAmount: String(order.total_amount),
                            meals: order.meals || "",
                        },
                    }
                );
            } catch (notifyErr) {
                console.error("checkout notify error:", notifyErr);
                await notifyNewOrder(
                    order.cook_id,
                    order.order_id,
                    customerName,
                    order.total_amount
                );
            }
        }

        const cookCount = createdOrders.length;
        res.status(201).json({
            success: true,
            message:
                cookCount > 1
                    ? `${cookCount} orders placed — each cook was notified separately`
                    : "Order placed successfully",
            orders: createdOrders,
        });
    } catch (error) {
        await conn.rollback();
        console.error("checkoutCart error:", error);
        res.status(500).json({ success: false, message: "Checkout failed" });
    } finally {
        conn.release();
    }
};
