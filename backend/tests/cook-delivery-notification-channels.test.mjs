import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const inserts = [];
const pushes = [];

mock.module('../config/db.js', { defaultExport: {
    promise: () => ({
        query: async (sql, params) => {
            if (sql.includes('INSERT INTO notifications')) {
                inserts.push(params);
                return [{ affectedRows: 1 }];
            }
            if (sql.includes('SELECT fcm_token FROM users')) {
                return [[{ fcm_token: 'test-device-token' }]];
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    })
} });

mock.module('../config/firebaseAdmin.js', { namedExports: {
    sendPush: async (...args) => {
        pushes.push(args);
        return { success: true };
    }
} });

const {
    notifyCookDeliveryUnavailable,
    notifyCookDeliveryRestored
} = await import('../utils/notificationHelper.js');

const waitForFireAndForgetPush = () => new Promise(resolve => setImmediate(resolve));

test('cook cancellation creates an inbox notification and sends an FCM push with calendar data', async () => {
    inserts.length = 0;
    pushes.length = 0;

    await notifyCookDeliveryUnavailable(
        23, 77, 'Cook Nine', 'Weekly plan', '2026-09-11', 'Equipment failure', '2026-09-16'
    );
    await waitForFireAndForgetPush();

    assert.equal(inserts.length, 1);
    assert.deepEqual(inserts[0].slice(0, 6), [
        23, 'Delivery Unavailable',
        'Cook Nine can\'t deliver your "Weekly plan" meal on Sep 11, 2026 — "Equipment failure". You have not been charged for that day, and a replacement day was added at the end of your plan (Sep 16, 2026).',
        'cook_delivery_unavailable', 77, 'subscription'
    ]);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0][0], 'test-device-token');
    assert.deepEqual(pushes[0][3], {
        type: 'cook_delivery_unavailable',
        subscriptionId: '77',
        deliveryDate: '2026-09-11'
    });
});

test('cook restore creates an inbox notification and sends an FCM push with calendar data', async () => {
    inserts.length = 0;
    pushes.length = 0;

    await notifyCookDeliveryRestored(
        23, 77, 'Cook Nine', 'Weekly plan', '2026-09-11', '2026-09-15'
    );
    await waitForFireAndForgetPush();

    assert.equal(inserts.length, 1);
    assert.deepEqual(inserts[0].slice(0, 6), [
        23, 'Delivery Restored',
        'Cook Nine can deliver your "Weekly plan" meal on Sep 11, 2026 after all. That delivery is scheduled again, and your plan now ends on Sep 15, 2026.',
        'cook_delivery_restored', 77, 'subscription'
    ]);
    assert.equal(pushes.length, 1);
    assert.deepEqual(pushes[0][3], {
        type: 'cook_delivery_restored',
        subscriptionId: '77',
        deliveryDate: '2026-09-11'
    });
});
