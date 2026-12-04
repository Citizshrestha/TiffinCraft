// Targeted repair for the confirmed recycled subscription. Preview by default.
// Run with --apply to restore this delivery; the original event remains audited.
import assert from 'node:assert/strict';
import db from '../config/db.js';

const connection = await db.promise().getConnection();
try {
    await connection.beginTransaction();
    const [[row]] = await connection.query(`
        SELECT d.id, d.status, d.reason, d.toggled_at, d.credit_deducted, d.order_id,
               s.status AS subscription_status,
               d.toggled_at < s.requested_at AS predates_request,
               DATE_FORMAT(s.start_date, '%Y-%m-%d') AS start_date,
               DATE_FORMAT(s.end_date, '%Y-%m-%d') AS end_date
        FROM subscriptions s JOIN subscription_daily_log d ON d.subscription_id = s.id
        WHERE s.id = 1 AND d.id = 120009 AND d.delivery_date = '2026-09-07'
        FOR UPDATE`);
    assert.ok(row, 'Expected delivery row missing; no changes made');
    if (row.status === 'scheduled') {
        console.log('Delivery is already scheduled; no changes made.');
    } else {
        assert.equal(row.status, 'customer_skipped');
        assert.equal(row.subscription_status, 'scheduled');
        assert.equal(Number(row.predates_request), 1);
        assert.equal(Number(row.credit_deducted), 0);
        assert.equal(row.order_id, null);
        assert.equal(row.start_date, '2026-09-07');
        assert.equal(row.end_date, '2026-09-13');
        const [[closure]] = await connection.query(`SELECT COUNT(*) AS count
            FROM cook_daily_availability c JOIN subscriptions s ON s.cook_id = c.cook_id
            WHERE s.id = 1 AND c.unavailable_date = '2026-09-07'`);
        assert.equal(Number(closure.count), 0, 'Kitchen is closed; do not promise a delivery');
        console.log('Confirmed stale skip; restore 2026-09-07 to scheduled without changing the paid window.');
        if (process.argv.includes('--apply')) {
            await connection.query(`INSERT INTO subscription_payment_events (subscription_id, event, detail)
                VALUES (1, 'inherited_skip_repaired', ?)`,
                [JSON.stringify({ actor: 'system', date: '2026-09-07', old: row, reason: 'Skip predates new request; cancelled subscription ID was reused.' }).slice(0, 500)]);
            const [result] = await connection.query(`UPDATE subscription_daily_log
                SET status = 'scheduled', toggled_by = 'system', reason = NULL, toggled_at = NOW()
                WHERE id = 120009 AND subscription_id = 1 AND status = 'customer_skipped'
                  AND credit_deducted = 0 AND order_id IS NULL`);
            assert.equal(result.affectedRows, 1);
            await connection.commit();
            console.log('Repair committed with audit record.');
        }
    }
    await connection.rollback();
} catch (error) {
    await connection.rollback();
    throw error;
} finally {
    connection.release();
    await db.promise().end();
}
