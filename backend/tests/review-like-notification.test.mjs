import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

let newlyInserted = true;
const notifications = [];

mock.module('../config/db.js', { defaultExport: {
    promise: () => ({
        query: async (sql, params) => {
            if (sql.includes('SELECT r.id, r.customer_id')) {
                assert.deepEqual(params, ['44', 9]);
                return [[{ id: 44, customer_id: 23, cook_name: 'Citz Shrestha' }]];
            }
            if (sql.includes('INSERT IGNORE INTO review_likes')) {
                assert.deepEqual(params, ['44', 9]);
                return [{ affectedRows: newlyInserted ? 1 : 0 }];
            }
            throw new Error(`Unexpected query: ${sql}`);
        }
    })
} });

mock.module('../utils/notificationHelper.js', { namedExports: {
    notifyNewReview: async () => ({}),
    notifyReviewReply: async () => ({}),
    notifyReviewLiked: async (...args) => { notifications.push(args); return { success: true }; }
} });

const { likeReview } = await import('../controllers/reviewController.js');

const runLike = async () => {
    const emitted = [];
    const req = {
        user: { id: 9 },
        params: { reviewId: '44' },
        app: { get: () => ({ to: room => ({ emit: (event, payload) => emitted.push({ room, event, payload }) }) }) }
    };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await likeReview(req, res);
    return { res, emitted };
};

test('a cook liking a review notifies only the review customer and deep-links to that review', async () => {
    newlyInserted = true;
    notifications.length = 0;
    const { res, emitted } = await runLike();

    assert.equal(res.statusCode, 200);
    assert.deepEqual(notifications, [[23, '44', 'Citz Shrestha']]);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].room, 'user_23');
    assert.equal(emitted[0].payload.reference_id, 44);
    assert.equal(emitted[0].payload.reference_type, 'review');
});

test('a repeated like does not send the customer a duplicate notification', async () => {
    newlyInserted = false;
    notifications.length = 0;
    const { res, emitted } = await runLike();

    assert.equal(res.statusCode, 200);
    assert.equal(notifications.length, 0);
    assert.equal(emitted.length, 0);
});
