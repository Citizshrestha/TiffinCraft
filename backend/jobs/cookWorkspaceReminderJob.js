import cron from 'node-cron';
import db from '../config/db.js';
import { sendPush } from '../config/firebaseAdmin.js';
import { getCutoffHour, cutoffMomentMs } from '../utils/nptTime.js';

const NPT_OFFSET_MS = 345 * 60000;
export function reminderClock(now = new Date()) {
    const local = new Date(now.getTime() + NPT_OFFSET_MS);
    return { date: local.toISOString().slice(0, 10), hour: local.getUTCHours(), localMs: local.getTime() };
}

// Pure policy, shared by the worker and tests. Never remind about an elapsed deadline.
export function pendingWork(subscriptions, meals, now, cutoffHour) {
    const clock = reminderClock(now);
    const subscriptionCount = subscriptions.filter(s => s.status === 'requested'
        && (!s.start_date || s.start_date >= clock.date)).length;
    const mealCount = meals.filter(m => m.status === 'pending'
        && ['active', 'scheduled'].includes(m.sub_status)
        && m.delivery_date && cutoffMomentMs(m.delivery_date, cutoffHour) > clock.localMs).length;
    return { subscriptionCount, mealCount };
}

/** Transactionally creates the inbox notification and daily deduplication record.
 * Push is attempted once AFTER commit. An uncertain push is not retried, avoiding
 * duplicate system alerts. The durable inbox remains available if FCM fails.
 */
export async function remindCook(cookId, now = new Date(), io = null) {
    const cutoff = await getCutoffHour();
    const clock = reminderClock(now);
    const connection = await db.promise().getConnection();
    let notification;
    try {
        await connection.beginTransaction();
        const [[pref]] = await connection.query(
            'SELECT * FROM cook_workspace_preferences WHERE cook_id = ? FOR UPDATE', [cookId]);
        if (!pref || !pref.reminders_enabled || Number(pref.reminder_hour) !== clock.hour) {
            await connection.rollback(); return false;
        }
        const [[existing]] = await connection.query(
            'SELECT notification_id FROM cook_workspace_reminders WHERE cook_id = ? AND reminder_date = ?', [cookId, clock.date]);
        if (existing) { await connection.rollback(); return false; }
        const [subscriptions] = await connection.query(`SELECT id, status,
            DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date FROM subscriptions
            WHERE cook_id = ? AND status = 'requested' FOR UPDATE`, [cookId]);
        const [meals] = await connection.query(`SELECT r.id, r.status,
            DATE_FORMAT(r.delivery_date, '%Y-%m-%d') AS delivery_date, s.status AS sub_status
            FROM custom_meal_requests r JOIN subscriptions s ON s.id = r.subscription_id
            WHERE r.cook_id = ? AND r.status = 'pending'
            AND s.status IN ('active', 'scheduled')
            AND NOT EXISTS (SELECT 1 FROM subscription_daily_log dl
                WHERE dl.subscription_id = r.subscription_id AND dl.delivery_date = r.delivery_date AND dl.status <> 'scheduled')
            AND NOT EXISTS (SELECT 1 FROM cook_daily_availability a
                WHERE a.cook_id = r.cook_id AND a.unavailable_date = r.delivery_date)
            FOR UPDATE`, [cookId]);
        const { subscriptionCount, mealCount } = pendingWork(subscriptions, meals, now, cutoff);
        if (!subscriptionCount && !mealCount) { await connection.rollback(); return false; }
        const nepali = pref.language === 'ne';
        const title = nepali ? 'तपाईंको जवाफ पर्खिरहेका अनुरोधहरू' : 'Requests need your answer';
        const message = nepali
            ? `${subscriptionCount} सदस्यता अनुरोध र ${mealCount} खाना परिवर्तन अनुरोध बाँकी छन्। आजको खाना खोल्नुहोस्।`
            : `${subscriptionCount} subscription request(s) and ${mealCount} meal change(s) are waiting. Open Today's Meals to review them.`;
        const [result] = await connection.query(`INSERT INTO notifications
            (user_id, title, message, type, reference_id, reference_type)
            VALUES (?, ?, ?, 'cook_workspace_reminder', ?, 'cook_workspace')`, [cookId, title, message, cookId]);
        await connection.query(`INSERT INTO cook_workspace_reminders (cook_id, reminder_date, notification_id)
            VALUES (?, ?, ?)`, [cookId, clock.date, result.insertId]);
        const [[user]] = await connection.query('SELECT fcm_token FROM users WHERE id = ? AND role = \'cook\'', [cookId]);
        notification = { id: result.insertId, title, message, token: user?.fcm_token };
        await connection.commit();
    } catch (error) {
        await connection.rollback();
        if (error.code === 'ER_DUP_ENTRY') return false;
        throw error;
    } finally { connection.release(); }
    io?.to(`user_${cookId}`).emit('newNotification', {
        id: notification.id, title: notification.title, message: notification.message, type: 'cook_workspace_reminder'
    });
    if (notification.token) {
        try {
            await sendPush(notification.token, notification.title, notification.message,
                { type: 'cook_workspace_reminder', notificationId: String(notification.id) });
        } catch (error) { console.error('Workspace reminder push failed:', error.message); }
    }
    return true;
}

let running = false;
export async function processWorkspaceReminders(io = null, now = new Date()) {
    if (running) return;
    running = true;
    try {
        const [cooks] = await db.promise().query(`SELECT p.cook_id FROM cook_workspace_preferences p
            JOIN users u ON u.id = p.cook_id AND u.role = 'cook' AND u.is_active = TRUE
            WHERE p.reminders_enabled = TRUE AND p.reminder_hour = ?`, [reminderClock(now).hour]);
        for (const cook of cooks) {
            try { await remindCook(cook.cook_id, now, io); }
            catch (error) { console.error('Workspace reminder failed:', error.code || error.message); }
        }
    } finally { running = false; }
}

export function startCookWorkspaceReminders(io) {
    return cron.schedule('*/5 * * * *', () => processWorkspaceReminders(io).catch(error => {
        console.error('Workspace reminder job unavailable (check migration):', error.code || error.message);
    }), { timezone: 'Asia/Kathmandu' });
}
