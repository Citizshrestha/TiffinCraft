import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
process.env.JWT_SECRET = 'workspace-http-test-only-secret';
let saved;
mock.module('../config/db.js', { defaultExport: { promise: () => ({
    async query(sql, args) {
        if (sql.includes('FROM users')) return [[{ id: args[0], role: args[0] === 3 ? 'cook' : 'customer', is_active: 1 }]];
        if (sql.startsWith('SELECT')) return [saved ? [saved] : []];
        saved = { cook_id: args[0], reminders_enabled: args[1], reminder_hour: args[2], language: args[3] };
        return [{ affectedRows: 1 }];
    }
}) } });
const { protect, roleOnly } = await import('../middleware/authMiddleware.js');
const { getWorkspacePreferences, saveWorkspacePreferences } = await import('../controllers/cookWorkspaceController.js');

test('running HTTP endpoint enforces authentication, actual role, validation and account scope', async () => {
    const app = express(); app.use(express.json());
    app.get('/preferences', protect, roleOnly('cook'), getWorkspacePreferences);
    app.put('/preferences', protect, roleOnly('cook'), saveWorkspacePreferences);
    app.use((error, req, res, next) => res.status(error.status || 500).json({ message: 'Invalid request' }));
    const server = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
    const url = `http://127.0.0.1:${server.address().port}/preferences`;
    const headers = id => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${jwt.sign({ id, role: 'cook' }, process.env.JWT_SECRET)}` });
    try {
        assert.equal((await fetch(url)).status, 401);
        assert.equal((await fetch(url, { headers: headers(4) })).status, 403);
        const initial = await (await fetch(url, { headers: headers(3) })).json();
        assert.equal(initial.preferences.reminders_enabled, false);
        for (const invalid of [null, {}, { reminders_enabled: 'true', reminder_hour: 18, language: 'en' },
            { reminders_enabled: true, reminder_hour: 24, language: 'en' },
            { reminders_enabled: true, reminder_hour: 18, language: 'xx' }]) {
            assert.equal((await fetch(url, { method: 'PUT', headers: headers(3), body: JSON.stringify(invalid) })).status, 400);
        }
        assert.equal((await fetch(url, { method: 'PUT', headers: headers(3), body: JSON.stringify({
            cook_id: 999, reminders_enabled: true, reminder_hour: 18, language: 'ne'
        }) })).status, 200);
        assert.equal(saved.cook_id, 3);
        assert.equal((await (await fetch(url, { headers: headers(3) })).json()).preferences.language, 'ne');
    } finally { await new Promise(resolve => server.close(resolve)); }
});
