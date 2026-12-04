import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

let pref, subscriptions, meals, committed, pushes, failLedger;
let mutex = Promise.resolve();
function reset() {
    pref = { cook_id: 3, reminders_enabled: true, reminder_hour: 18, language: 'en' };
    subscriptions = [{ id: 1, status: 'requested', start_date: '2026-09-12' }];
    meals = [];
    committed = [];
    pushes = [];
    failLedger = false;
}
const pool = {
    async query(sql) {
        if (sql.includes('platform_settings')) return [[{ delivery_cutoff_hour: 20 }]];
        throw Error(sql);
    },
    async getConnection() {
        let unlock, tentative;
        const previous = mutex;
        mutex = new Promise(resolve => { unlock = resolve; });
        return {
            async beginTransaction() { await previous; },
            async query(sql, args) {
                if (sql.includes('SELECT * FROM cook_workspace_preferences')) return [[pref]];
                if (sql.includes('SELECT notification_id')) return [committed.length ? [{ notification_id: 1 }] : []];
                if (sql.includes('FROM subscriptions')) return [subscriptions];
                if (sql.includes('FROM custom_meal_requests')) {
                    assert.match(sql, /dl.status <> 'scheduled'/);
                    assert.match(sql, /cook_daily_availability/);
                    return [meals];
                }
                if (sql.includes('INSERT INTO notifications')) {
                    tentative = args;
                    return [{ insertId: 1 }];
                }
                if (sql.includes('INSERT INTO cook_workspace_reminders')) {
                    if (failLedger) throw new Error('ledger failed');
                    return [{ affectedRows: 1 }];
                }
                if (sql.includes('SELECT fcm_token')) return [[{ fcm_token: 'test-token' }]];
                throw new Error(sql);
            },
            async commit() { committed.push(tentative); unlock(); },
            async rollback() { tentative = null; unlock(); },
            release() {}
        };
    }
};
mock.module('../config/db.js', { defaultExport: { promise: () => pool } });
mock.module('../config/firebaseAdmin.js', { namedExports: {
    sendPush: async (...args) => { pushes.push(args); return { success: true }; }
} });
const { remindCook, pendingWork, reminderClock } = await import('../jobs/cookWorkspaceReminderJob.js');
const now = new Date('2026-09-11T12:15:00Z'); // 18:00 Nepal

test('Nepal date rolls over at 18:15 UTC, independently of host timezone', () => {
    assert.equal(reminderClock(new Date('2026-09-11T18:14:59Z')).date, '2026-09-11');
    assert.equal(reminderClock(new Date('2026-09-11T18:15:00Z')).date, '2026-09-12');
});
test('answered, paused, past-start and cutoff-expired requests are excluded', () => {
    const result = pendingWork([
        { status: 'requested', start_date: '2026-09-10' },
        { status: 'accepted', start_date: '2026-09-12' }
    ], [
        { status: 'pending', sub_status: 'paused', delivery_date: '2026-09-12' },
        { status: 'pending', sub_status: 'active', delivery_date: '2026-09-11' },
        { status: 'accepted', sub_status: 'active', delivery_date: '2026-09-12' },
        { status: 'pending', sub_status: 'active', delivery_date: null }
    ], now, 20);
    assert.deepEqual(result, { subscriptionCount: 0, mealCount: 0 });
    assert.equal(pendingWork([], [{ status: 'pending', sub_status: 'active', delivery_date: '2026-09-12' }],
        new Date('2026-09-11T14:15:00Z'), 20).mealCount, 0);
});
test('two concurrent workers create exactly one inbox record and one push', async () => {
    reset();
    assert.deepEqual((await Promise.all([remindCook(3, now), remindCook(3, now)])).sort(), [false, true]);
    assert.equal(committed.length, 1);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0][3].type, 'cook_workspace_reminder');
});
test('disabled reminders and a different hour create no notification', async () => {
    reset(); pref.reminders_enabled = false;
    assert.equal(await remindCook(3, now), false);
    pref.reminders_enabled = true; pref.reminder_hour = 17;
    assert.equal(await remindCook(3, now), false);
    assert.equal(pushes.length, 0);
});
test('no pending work means no empty reminder', async () => {
    reset(); subscriptions = [];
    assert.equal(await remindCook(3, now), false);
    assert.equal(committed.length, 0);
});
test('claim failure rolls back the inbox and sends no push', async () => {
    reset(); failLedger = true;
    await assert.rejects(remindCook(3, now), /ledger failed/);
    assert.equal(committed.length, 0);
    assert.equal(pushes.length, 0);
});
test('Nepali preference creates Nepali notification copy', async () => {
    reset(); pref.language = 'ne';
    assert.equal(await remindCook(3, now), true);
    assert.match(pushes[0][1], /जवाफ/);
});
