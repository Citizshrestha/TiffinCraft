// Isolated integration test. Never reads .env or connects to the configured production DB.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import jwt from 'jsonwebtoken';

const database = `tc_workspace_test_${Date.now()}`;
const connection = await mysql.createConnection({ host: '127.0.0.1', port: 33317,
    user: 'root', password: '', multipleStatements: true, connectTimeout: 5000 });
let server, pool;
const isolatedCwd = await mkdtemp(join(tmpdir(), 'tc-workspace-server-'));
const env = { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: '33317', DB_USER: 'root', DB_PASSWORD: '',
    DB_NAME: database, DB_USE_SSL: 'false', JWT_SECRET: 'isolated-workspace-test-secret', NODE_ENV: 'test' };
for (const name of Object.keys(env)) if (/^(FIREBASE|GOOGLE|SMTP|BREVO)/.test(name)) env[name] = '';
const probe = createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
env.PORT = String(probe.address().port);
await new Promise(resolve => probe.close(resolve));
try {
    await connection.query(`CREATE DATABASE ${database} CHARACTER SET utf8mb4; USE ${database};
        CREATE TABLE users (id INT PRIMARY KEY, role VARCHAR(20), is_active BOOLEAN, fcm_token TEXT, full_name VARCHAR(100), phone VARCHAR(30));
        INSERT INTO users VALUES (3, 'cook', TRUE, NULL, 'Test Cook', NULL), (4, 'customer', TRUE, NULL, 'Test Customer', NULL);
        CREATE TABLE subscriptions (id INT PRIMARY KEY, cook_id INT, customer_id INT, plan_id INT,
            status VARCHAR(40), start_date DATE, end_date DATE, payment_status VARCHAR(30), delivery_address TEXT, meals_remaining INT);
        INSERT INTO subscriptions VALUES (1, 3, 4, 1, 'requested', '2026-09-12', '2026-09-19', NULL, NULL, 7),
            (2, 3, 4, 1, 'active', '2026-09-12', '2026-09-19', 'verified', 'Test address', 7),
            (3, 3, 4, 1, 'completed', '2026-09-12', '2026-09-19', 'verified', 'Test address', 0);
        CREATE TABLE subscription_plans (id INT PRIMARY KEY, name VARCHAR(100), duration VARCHAR(30));
        INSERT INTO subscription_plans VALUES (1, 'Test plan', 'weekly');
        CREATE TABLE meals (id INT PRIMARY KEY, name VARCHAR(100), image_url TEXT);
        INSERT INTO meals VALUES (1, 'Rice and vegetables', NULL);
        CREATE TABLE order_items (id INT PRIMARY KEY, order_id INT, meal_id INT, quantity INT);
        INSERT INTO order_items VALUES (1, 1, 1, 1);
        CREATE TABLE custom_meal_requests (id INT PRIMARY KEY, subscription_id INT, cook_id INT,
            customer_id INT, status VARCHAR(30), delivery_date DATE, meal_id INT, note TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE subscription_daily_log (id INT PRIMARY KEY, subscription_id INT, delivery_date DATE, status VARCHAR(30),
            order_id INT, toggled_by VARCHAR(20), reason TEXT, credit_deducted BOOLEAN);
        INSERT INTO subscription_daily_log VALUES (1, 2, '2026-09-12', 'scheduled', 1, NULL, NULL, FALSE),
            (2, 3, '2026-09-12', 'delivered', NULL, NULL, NULL, TRUE);
        CREATE TABLE cook_daily_availability (id INT PRIMARY KEY, cook_id INT, unavailable_date DATE, reason TEXT);
        CREATE TABLE platform_settings (id INT PRIMARY KEY, delivery_cutoff_hour INT);
        INSERT INTO platform_settings VALUES (1,20);
        CREATE TABLE notifications (id INT PRIMARY KEY AUTO_INCREMENT, user_id INT, title VARCHAR(200),
            message TEXT, type VARCHAR(50), reference_id INT, reference_type VARCHAR(50),
            is_read BOOLEAN DEFAULT FALSE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`);
    const migration = await readFile(new URL('../database/migrations/20260911_cook_workspace.sql', import.meta.url), 'utf8');
    await connection.query(migration);
    await connection.query(migration); // rerunning is safe
    server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))],
        { cwd: isolatedCwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    server.stdout.on('data', data => { logs += data; });
    server.stderr.on('data', data => { logs += data; });
    const base = `http://127.0.0.1:${env.PORT}`;
    let ready = false;
    for (let i = 0; i < 80; i++) {
        if (server.exitCode !== null) throw new Error(`Backend exited: ${logs}`);
        try { if ((await fetch(base + '/api/health')).ok) { ready = true; break; } } catch {}
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(ready, `Backend did not start: ${logs}`);
    const headers = id => ({ 'Content-Type': 'application/json', Authorization: 'Bearer '
        + jwt.sign({ id, role: 'cook' }, env.JWT_SECRET) });
    const url = base + '/api/subscriptions/cook/workspace-preferences';
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: headers(4) })).status, 403);
    assert.equal((await (await fetch(url, { headers: headers(3) })).json()).preferences.reminders_enabled, false);
    assert.equal((await fetch(url, { method: 'PUT', headers: headers(3), body: JSON.stringify({
        reminders_enabled: true, reminder_hour: 18, language: 'ne'
    }) })).status, 200);
    const saved = await (await fetch(url, { headers: headers(3) })).json();
    assert.equal(saved.preferences.language, 'ne');
    assert.equal(saved.preferences.reminders_enabled, true);
    const requests = await fetch(base + '/api/subscriptions/cook/custom-meal-requests', { headers: headers(3) });
    assert.equal(requests.status, 200, await requests.text());
    const dailyResponse = await fetch(base + '/api/cook/today-deliveries?date=2026-09-12', { headers: headers(3) });
    const daily = await dailyResponse.json();
    assert.equal(dailyResponse.status, 200, JSON.stringify(daily));
    assert.equal(daily.summary.cooking, 1);
    assert.equal(daily.summary.delivered, 1);
    assert.match(daily.deliveries.find(d => d.subscription_id === 2).meal_summary, /Rice and vegetables/);
    await connection.query(`INSERT INTO custom_meal_requests
        (id, subscription_id, cook_id, customer_id, status, delivery_date, meal_id, note)
        VALUES (99, 2, 3, 4, 'pending', '2000-01-01', 1, 'Test expired request')`);
    const late = await fetch(base + '/api/custom-meals/99/respond', {
        method: 'PUT', headers: headers(3), body: JSON.stringify({ action: 'accept' })
    });
    assert.equal(late.status, 409, await late.text());
    const [[unchanged]] = await connection.query('SELECT status FROM custom_meal_requests WHERE id = 99');
    assert.equal(unchanged.status, 'pending');
    const expiredInbox = await (await fetch(base + '/api/subscriptions/cook/custom-meal-requests', { headers: headers(3) })).json();
    assert.equal(expiredInbox.requests[0].can_respond, false);
    assert.equal(expiredInbox.requests[0].ms_until_cutoff, 0);
    Object.assign(process.env, env);
    // The module's dotenv calls must also stay away from the project .env.
    process.chdir(isolatedCwd);
    const { remindCook } = await import('../jobs/cookWorkspaceReminderJob.js');
    const dbModule = await import('../config/db.js'); pool = dbModule.default;
    const now = new Date('2026-09-11T12:15:00Z');
    await Promise.all([remindCook(3, now), remindCook(3, now)]);
    const [[count]] = await connection.query('SELECT COUNT(*) AS total FROM notifications');
    assert.equal(count.total, 1);
    const [[claims]] = await connection.query('SELECT COUNT(*) AS total FROM cook_workspace_reminders');
    assert.equal(claims.total, 1);
    console.log('PASS: real backend startup, health, authenticated settings GET/PUT, customer denial, daily meal count/items, late-request rejection, disabled expired request data, repeatable migration, concurrent reminder deduplication on local SQL.');
} finally {
    if (server && server.exitCode === null) {
        const stopped = new Promise(resolve => server.once('exit', resolve));
        server.kill(); await stopped;
    }
    if (pool) await new Promise(resolve => pool.end(resolve));
    if (!/^tc_workspace_test_\d+$/.test(database)) throw Error('Unsafe test database name');
    await connection.query(`DROP DATABASE IF EXISTS ${database}`);
    await connection.end();
}
