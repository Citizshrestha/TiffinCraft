import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const writes = [];
const events = [];
const dayEvents = [];

mock.module('../config/db.js', { defaultExport: {
    promise: () => ({
        query: async (sql, params) => {
            if (sql.includes('s.payment_status') && sql.includes('FROM subscriptions s')) {
                return [[{
                    id: 77,
                    customer_id: 23,
                    cook_id: 3,
                    plan_id: 5,
                    status: 'active',
                    payment_status: 'verified',
                    start_date: '2026-09-01',
                    end_date: '2026-09-15',
                    next_delivery_date: '2026-09-11',
                    meals_total: 7,
                    meals_remaining: 7,
                    plan_name: 'Weekly plan',
                    duration: 'weekly',
                    customer_name: 'Anu Bartaula',
                    cook_name: 'Citiz Shrestha'
                }]];
            }
            if (sql.includes('FROM custom_meal_requests')) return [[]];
            if (sql.includes('FROM subscriptions s') && sql.includes('JOIN subscription_plans')) {
                return [[{
                    id: 77,
                    customer_id: 23,
                    cook_id: 3,
                    status: 'paused',
                    start_date: '2026-09-01',
                    end_date: '2026-09-15',
                    plan_name: 'Weekly plan',
                    duration: 'weekly',
                    customer_name: 'Anu Bartaula',
                    cook_name: 'Citiz Shrestha'
                }]];
            }
            if (sql.includes("UPDATE subscriptions SET status = ?, next_delivery_date = ?")) {
                writes.push(params);
                return [{ affectedRows: 1 }];
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    })
} });

mock.module('../controllers/subscriptionPlanController.js', { namedExports: {
    fetchPlanWithItems: async () => null
} });

mock.module('../utils/notificationHelper.js', { namedExports: {
    notifySubscriptionPaymentSubmitted: async () => {},
    notifySubscriptionVerified: async () => {},
    notifySubscriptionRejected: async () => {},
    notifySubscriptionScheduled: async () => {},
    notifySkipDay: async () => {},
    notifySkipDayUndone: async () => {},
    formatDeliveryDate: value => value
} });

const dayNumber = value => Math.floor(Date.parse(`${value}T00:00:00Z`) / 86400000);
const addCalendarDays = (value, count) => {
    const date = new Date(`${value}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + count);
    return date.toISOString().slice(0, 10);
};
mock.module('../utils/nptTime.js', { namedExports: {
    dateOnly: value => value,
    isValidDateString: () => true,
    getNptToday: () => '2026-09-09',
    getNptTomorrow: () => '2026-09-10',
    addDays: addCalendarDays,
    daysBetween: (from, to) => dayNumber(to) - dayNumber(from),
    isDateLocked: () => false,
    msUntilCutoff: () => 1,
    formatCutoffLabel: () => '',
    getCutoffHour: () => 18,
    SQL_NPT_TODAY: "'2026-09-09'"
} });

mock.module('../utils/subscriptionDailyLog.js', { namedExports: {
    DAY_STATUS: {
        SCHEDULED: 'scheduled',
        SENT: 'sent',
        CUSTOMER_SKIPPED: 'customer_skipped',
        COOK_UNAVAILABLE: 'cook_unavailable',
        COOK_DELIVERY_UNAVAILABLE: 'cook_delivery_unavailable',
        DELIVERED: 'delivered',
        MISSED: 'missed'
    },
    DAY_STATUS_LABELS: { scheduled: 'Scheduled', customer_skipped: 'You skipped' },
    applyDayStatus: async () => {},
    getDayRow: async () => null,
    getDayRowsInRange: async () => new Map([['2026-09-10', {
        status: 'customer_skipped',
        toggled_by: null,
        reason: null,
        credit_deducted: 0,
        order_id: null
    }]]),
    getCookClosuresInRange: async () => new Map(),
    isCookClosedOn: async () => false,
    placeDayOrder: async () => {},
    logDayEvent: async event => dayEvents.push(event)
} });

mock.module('../utils/subscriptionEvents.js', { namedExports: {
    announceSubscriptionEvent: async event => {
        events.push(event);
        return { conversationId: 91, messageId: 92 };
    },
    subscriptionCardMeta: value => value,
    CARD_TYPES: { SUBSCRIPTION_UPDATE: 'subscription_update' }
} });

const { resumeSubscription, getSubscriptionCalendar } = await import('../controllers/subscriptionController.js');

test('customer resume updates the schedule and notifies the cook through the unified channel', async () => {
    writes.length = 0;
    events.length = 0;
    dayEvents.length = 0;

    const req = {
        user: { id: 23 },
        params: { id: 77 },
        app: { get: key => key === 'io' ? { name: 'test-io' } : null }
    };
    const res = {
        code: 200,
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; return this; }
    };

    await resumeSubscription(req, res);

    assert.equal(res.code, 200);
    assert.deepEqual(writes, [['active', '2026-09-10', 77]]);
    assert.equal(dayEvents.length, 1);
    assert.equal(dayEvents[0].event, 'resumed');
    assert.equal(events.length, 1);
    assert.equal(events[0].senderId, 23);
    assert.equal(events[0].recipientId, 3);
    assert.equal(events[0].title, 'Subscription resumed');
    assert.equal(events[0].notifType, 'subscription_resumed');
    assert.match(events[0].body, /Please prepare their next meal for 2026-09-10/);
    assert.equal(res.body.conversation_id, 91);
});

test('an unlocked legacy customer skip remains cancellable when toggled_by is null', async () => {
    const req = {
        user: { id: 23 },
        params: { id: 77 },
        query: { from: '2026-09-10', to: '2026-09-10' }
    };
    const res = {
        code: 200,
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; return this; }
    };

    await getSubscriptionCalendar(req, res);

    assert.equal(res.code, 200);
    assert.equal(res.body.viewer, 'customer');
    assert.equal(res.body.days.length, 1);
    assert.equal(res.body.days[0].status, 'customer_skipped');
    assert.equal(res.body.days[0].toggled_by, null);
    assert.equal(res.body.days[0].can_unskip, true);
});
