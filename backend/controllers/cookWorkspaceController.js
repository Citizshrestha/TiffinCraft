import db from '../config/db.js';

export const DEFAULT_WORKSPACE_PREFERENCES = Object.freeze({
    reminders_enabled: false, reminder_hour: 18, language: 'en'
});

export function validateWorkspacePreferences(body) {
    return body && typeof body.reminders_enabled === 'boolean'
        && Number.isInteger(body.reminder_hour) && body.reminder_hour >= 8 && body.reminder_hour <= 19
        && ['en', 'ne'].includes(body.language);
}

export async function getWorkspacePreferences(req, res) {
    try {
        const [[row]] = await db.promise().query(
            'SELECT reminders_enabled, reminder_hour, language FROM cook_workspace_preferences WHERE cook_id = ?', [req.user.id]);
        res.json({ success: true, preferences: row ? { ...row, reminders_enabled: !!row.reminders_enabled }
            : DEFAULT_WORKSPACE_PREFERENCES });
    } catch (error) {
        console.error('Workspace preferences read failed:', error.code);
        res.status(503).json({ success: false, message: 'Workspace settings are unavailable. Please try again later.' });
    }
}

export async function saveWorkspacePreferences(req, res) {
    if (!validateWorkspacePreferences(req.body)) {
        return res.status(400).json({ success: false, message: 'Choose English or Nepali and a reminder hour from 08:00 to 19:00 Nepal time.' });
    }
    const { reminders_enabled, reminder_hour, language } = req.body;
    try {
        await db.promise().query(`INSERT INTO cook_workspace_preferences
            (cook_id, reminders_enabled, reminder_hour, language) VALUES (?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE reminders_enabled = VALUES(reminders_enabled),
            reminder_hour = VALUES(reminder_hour), language = VALUES(language)`,
        [req.user.id, reminders_enabled, reminder_hour, language]);
        res.json({ success: true, preferences: { reminders_enabled, reminder_hour, language } });
    } catch (error) {
        console.error('Workspace preferences save failed:', error.code);
        res.status(503).json({ success: false, message: 'Settings were not saved. Please try again later.' });
    }
}
