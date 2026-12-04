import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

let oldStatus;
let writes;
const oldId = 10;
const newId = 11;
const oldSkip = { subscription_id: oldId, date: '2026-09-07', status: 'customer_skipped' };
const blocking = ['active', 'scheduled', 'paused', 'requested', 'accepted', 'pending_verification'];
mock.module('../config/db.js', { defaultExport: { promise: () => ({
    query: async (sql, params) => {
        if (sql.includes('SELECT s.id, s.status')) return [blocking.includes(oldStatus) ? [{ id: oldId, status: oldStatus, plan_name: 'Weekly' }] : []];
        if (sql.includes('SELECT id FROM subscriptions')) return [[{ id: oldId }]];
        if (sql.includes('INSERT INTO subscriptions')) { writes.push({ sql, params }); return [{ insertId: newId }]; }
        if (sql.includes('UPDATE subscriptions')) { writes.push({ sql, params }); return [{ affectedRows: 1 }]; }
        if (sql.includes('SELECT full_name')) return [[{ full_name: 'Test customer' }]];
        throw new Error(`Unexpected query: ${sql}`);
    }
}) } });
mock.module('../services/uploadService.js', { namedExports: { uploadToCloudinary: async () => {} } });
mock.module('../controllers/subscriptionPlanController.js', { namedExports: {
    fetchPlanWithItems: async () => ({ cook_id: 3, is_active: true, is_available: true, duration: 'weekly', price_per_delivery: 100, name: 'Weekly' })
} });
mock.module('../utils/subscriptionDailyLog.js', { namedExports: {
    logDayEvent: async () => {}, applyDayStatus: async () => {}, DAY_STATUS: {}, placeDayOrder: async () => {}
} });
mock.module('../utils/subscriptionEvents.js', { namedExports: {
    announceSubscriptionEvent: async () => ({ conversationId: 1 }), subscriptionCardMeta: x => x, CARD_TYPES: {}
} });
mock.module('../controllers/subscriptionController.js', { namedExports: {
    getDurationDays: () => 7, validateStartDate: date => ({ ok: true, startDate: date })
} });
const { createSubscriptionRequest } = await import('../controllers/subscriptionRequestController.js');

for (const status of ['cancelled', 'completed', 'rejected', ...blocking]) {
    test(`new request after ${status}`, async () => {
        oldStatus = status;
        writes = [];
        const req = { user: { id: 23 }, body: { plan_id: 1, delivery_address: 'Test address', start_date: '2026-09-07' }, app: { get: () => null } };
        const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
        await createSubscriptionRequest(req, res);
        if (blocking.includes(status)) {
            assert.equal(res.code, 409);
            assert.equal(writes.length, 0);
            if (status === 'active') {
                assert.equal(
                    res.body.message,
                    'Your current subscription with this cook ("Weekly") is active. Cancel it or wait for it to finish before subscribing to another plan from this cook.'
                );
            }
        } else {
            assert.equal(res.code, 201);
            assert.equal(res.body.subscription_id, newId);
            assert.equal(writes.length, 1);
            assert.match(writes[0].sql, /INSERT INTO subscriptions/);
            assert.notEqual(res.body.subscription_id, oldSkip.subscription_id);
        }
        assert.deepEqual(oldSkip, { subscription_id: oldId, date: '2026-09-07', status: 'customer_skipped' });
    });
}
