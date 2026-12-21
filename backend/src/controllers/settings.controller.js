import { pool } from '../config/pgdb.js';
import {
  DEFAULT_SETTINGS,
  getSettings,
  updateSettings
} from '../services/settingsService.js';
import { rescheduleBirthdayJob } from '../services/birthdayJob.js';

export async function fetchSettings(req, res, next) {
  try {
    const settings = await getSettings();
    res.json({ ...settings, defaults: DEFAULT_SETTINGS });
  } catch (e) {
    next(e);
  }
}

export async function saveSettings(req, res, next) {
  try {
    const updated = await updateSettings(req.body || {});
    rescheduleBirthdayJob(updated.birthdaySendTime);
    res.json({ ...updated, defaults: DEFAULT_SETTINGS });
  } catch (e) {
    if (e?.statusCode === 400) {
      return res.status(400).json({ message: e.message });
    }
    next(e);
  }
}

export async function listEmailLogs(req, res, next) {
  try {
    const rawLimit = Number(req.query?.limit);
    const rawOffset = Number(req.query?.offset);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50;
    const offset =
      Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;

    const { rows } = await pool.query(
      `SELECT l.id,
              l.kind,
              l.user_id,
              l.event_id,
              l.recipient_to,
              l.recipient_cc,
              l.subject,
              l.status,
              l.error_message,
              l.sent_date,
              l.sent_at,
              u.name AS user_name,
              e.title AS event_title
       FROM email_logs l
       LEFT JOIN users u ON u.id = l.user_id
       LEFT JOIN special_events e ON e.id = l.event_id
       ORDER BY l.sent_at DESC, l.id DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json(
      rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        userId: r.user_id,
        eventId: r.event_id,
        userName: r.user_name,
        eventTitle: r.event_title,
        recipientTo: r.recipient_to,
        recipientCc: r.recipient_cc,
        subject: r.subject,
        status: r.status,
        errorMessage: r.error_message,
        sentDate: r.sent_date,
        sentAt: r.sent_at
      }))
    );
  } catch (e) {
    next(e);
  }
}
