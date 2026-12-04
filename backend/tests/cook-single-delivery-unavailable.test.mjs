import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const calls = { sql: [], day: [], notifications: [], events: [], socket: [] };
let dayOutcome = { applied: true, previousStatus: 'scheduled', blockedBy: null };
let restoreDayRow = {
    status: 'cook_delivery_unavailable', toggled_by: 'cook', credit_deducted: 0, order_id: null
};

const addDays = (iso, amount) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + amount)).toISOString().slice(0, 10);
};
const daysBetween = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000;

const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async (sql, params) => {
        calls.sql.push({ sql, params });
        if (sql.includes('FROM subscriptions s') && sql.includes('FOR UPDATE')) {
            return [[{
                id: 77, customer_id: 23, cook_id: 9,
                status: 'active', payment_status: 'verified',
                start_date: '2026-09-07', end_date: '2026-09-15',
                next_delivery_date: '2026-09-11', plan_name: 'Weekly plan', duration: 'weekly'
            }]];
        }
        if (sql.includes('SELECT status, toggled_by, credit_deducted, order_id')) {
            return [[restoreDayRow]];
        }
        if (sql.includes('FROM subscription_daily_log')) {
            return [[{ delivery_date: '2026-09-11' }]];
        }
        if (sql.includes('UPDATE custom_meal_requests')) return [{ affectedRows: 1 }];
        if (sql.includes('UPDATE subscriptions')) return [{ affectedRows: 1 }];
        if (sql.includes('INSERT INTO subscription_payment_events')) return [{ affectedRows: 1 }];
        throw new Error(`Unexpected connection query: ${sql}`);
    }
};

mock.module('../config/db.js', { defaultExport: {
    promise: () => ({
        getConnection: async () => connection,
        query: async (sql, params) => {
            calls.sql.push({ sql, params });
            if (sql.includes('SELECT full_name FROM users')) return [[{ full_name: 'Cook Nine' }]];
            throw new Error(`Unexpected pool query: ${sql}`);
        }
    })
} });

mock.module('../utils/notificationHelper.js', { namedExports: {
    notifyCookUnavailable: async () => ({ success: true }),
    notifyCookDeliveryUnavailable: async (...args) => {
        calls.notifications.push(args);
        return { success: true };
    },
    notifyCookDeliveryRestored: async (...args) => {
        calls.notifications.push(args);
        return { success: true };
    }
} });

mock.module('../utils/nptTime.js', { namedExports: {
    isValidDateString: value => /^\d{4}-\d{2}-\d{2}$/.test(value),
    getNptToday: () => '2026-09-09',
    getNptTomorrow: () => '2026-09-10',
    addDays,
    daysBetween,
    isDateLocked: () => false,
    msUntilCutoff: () => 1000,
    formatCutoffLabel: () => '8:00 PM',
    getCutoffHour: async () => 20
} });

const DAY_STATUS = {
    SCHEDULED: 'scheduled',
    SENT: 'sent',
    CUSTOMER_SKIPPED: 'customer_skipped',
    COOK_UNAVAILABLE: 'cook_unavailable',
    COOK_DELIVERY_UNAVAILABLE: 'cook_delivery_unavailable',
    DELIVERED: 'delivered',
    MISSED: 'missed'
};
mock.module('../utils/subscriptionDailyLog.js', { namedExports: {
    DAY_STATUS,
    DAY_STATUS_LABELS: {},
    NON_DELIVERY_STATUSES: ['customer_skipped', 'cook_unavailable', 'cook_delivery_unavailable'],
    applyDayStatus: async (_executor, options) => {
        calls.day.push(options);
        return dayOutcome;
    },
    isCookClosedOn: async () => false,
    logDayEvent: async options => { calls.events.push(options); }
} });

const {
    markSubscriptionDeliveryUnavailable,
    restoreSubscriptionDelivery
} = await import('../controllers/cookDeliveryController.js');

const invoke = async (userId = 9) => {
    const req = {
        user: { id: userId },
        params: { id: '77' },
        body: { date: '2026-09-11', reason: 'Equipment failure' },
        app: { get: () => ({ to: room => ({ emit: (event, payload) => calls.socket.push({ room, event, payload }) }) }) }
    };
    const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
    await markSubscriptionDeliveryUnavailable(req, res);
    return res;
};

const invokeRestore = async (userId = 9) => {
    const req = {
        user: { id: userId },
        params: { id: '77', date: '2026-09-11' },
        app: { get: () => ({ to: room => ({ emit: (event, payload) => calls.socket.push({ room, event, payload }) }) }) }
    };
    const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
    await restoreSubscriptionDelivery(req, res);
    return res;
};

const reset = () => {
    calls.sql.length = 0;
    calls.day.length = 0;
    calls.notifications.length = 0;
    calls.events.length = 0;
    calls.socket.length = 0;
};

test('cook unavailability changes only the selected subscription and adds one replacement day', async () => {
    reset();
    dayOutcome = { applied: true, previousStatus: 'scheduled', blockedBy: null };
    const res = await invoke();

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.affected_subscriptions, 1);
    assert.equal(res.body.end_date, '2026-09-16');
    assert.deepEqual(calls.day[0], {
        subscriptionId: 77,
        deliveryDate: '2026-09-11',
        status: 'cook_delivery_unavailable',
        toggledBy: 'cook',
        reason: 'Equipment failure',
        creditDeducted: false,
        onlyFrom: ['scheduled']
    });

    const subscriptionUpdate = calls.sql.find(call => call.sql.includes('UPDATE subscriptions'));
    assert.deepEqual(subscriptionUpdate.params, ['2026-09-16', '2026-09-12', 77]);
    assert.equal(
        calls.sql.some(call => call.sql.includes('UPDATE custom_meal_requests')),
        false,
        'the cancellation must preserve a pending/accepted meal request for a later restore'
    );
    assert.equal(calls.notifications.length, 1);
    assert.equal(calls.notifications[0][0], 23);
    assert.equal(calls.notifications[0][1], 77);
    assert.equal(calls.socket[0].room, 'user_23');
});

test('repeating the action does not extend the subscription or notify twice', async () => {
    reset();
    dayOutcome = { applied: false, previousStatus: 'cook_delivery_unavailable', blockedBy: 'already_set' };
    const res = await invoke();

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.code, 'already_unavailable');
    assert.equal(calls.sql.some(call => call.sql.includes('UPDATE subscriptions')), false);
    assert.equal(calls.notifications.length, 0);
    assert.equal(calls.socket.length, 0);
});

test('a different cook cannot cancel this customer delivery', async () => {
    reset();
    dayOutcome = { applied: true, previousStatus: 'scheduled', blockedBy: null };
    const res = await invoke(10);

    assert.equal(res.statusCode, 403);
    assert.equal(calls.day.length, 0);
    assert.equal(calls.sql.some(call => call.sql.includes('UPDATE subscriptions')), false);
    assert.equal(calls.notifications.length, 0);
});

test('cook can restore only their per-customer cancellation and removes one replacement day', async () => {
    reset();
    restoreDayRow = {
        status: 'cook_delivery_unavailable', toggled_by: 'cook', credit_deducted: 0, order_id: null
    };
    dayOutcome = { applied: true, previousStatus: 'cook_delivery_unavailable', blockedBy: null };
    const res = await invokeRestore();

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.day.status, 'scheduled');
    assert.equal(res.body.end_date, '2026-09-14');
    assert.deepEqual(calls.day[0], {
        subscriptionId: 77,
        deliveryDate: '2026-09-11',
        status: 'scheduled',
        toggledBy: 'cook',
        reason: null,
        creditDeducted: false,
        onlyFrom: ['cook_delivery_unavailable']
    });
    const subscriptionUpdate = calls.sql.find(call => call.sql.includes('UPDATE subscriptions'));
    assert.deepEqual(subscriptionUpdate.params, ['2026-09-14', '2026-09-11', 77]);
    assert.equal(calls.notifications.length, 1);
    assert.equal(calls.notifications[0][0], 23);
    assert.equal(calls.socket[0].payload.type, 'cook_delivery_restored');
});

test('repeating restore is idempotent and does not shorten or notify twice', async () => {
    reset();
    restoreDayRow = { status: 'scheduled', toggled_by: 'cook', credit_deducted: 0, order_id: null };
    const res = await invokeRestore();

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.code, 'already_restored');
    assert.equal(calls.sql.some(call => call.sql.includes('UPDATE subscriptions')), false);
    assert.equal(calls.notifications.length, 0);
    assert.equal(calls.socket.length, 0);
});

test('single-customer restore cannot reopen a whole-kitchen closure', async () => {
    reset();
    restoreDayRow = { status: 'cook_unavailable', toggled_by: 'cook', credit_deducted: 0, order_id: null };
    const res = await invokeRestore();

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'day_not_restorable');
    assert.equal(calls.day.length, 0);
    assert.equal(calls.sql.some(call => call.sql.includes('UPDATE subscriptions')), false);
    assert.equal(calls.notifications.length, 0);
});
