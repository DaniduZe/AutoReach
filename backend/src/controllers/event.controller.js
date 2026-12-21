import { pool } from '../config/pgdb.js';
import { removeUploadedFile } from '../middleware/upload.js';
import { getEventSendCheck, sendSpecialEvent } from '../services/specialEventJob.js';

function parsePositiveIntId(raw) {
  const str = String(raw ?? '').trim();
  if (!/^\d+$/.test(str)) return null;
  const n = Number(str);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function isValidIsoDate(str) {
  const s = String(str ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d
  );
}

function formatEvent(row) {
  return {
    id: row.id,
    title: row.title,
    subject: row.subject,
    eventDate: row.event_date ? String(row.event_date).slice(0, 10) : '',
    eventTime: row.event_time,
    emailBody: row.email_body,
    flyerUrl: row.flyer_url,
    recipientMode: row.recipient_mode,
    recipientEmails: Array.isArray(row.recipient_emails) ? row.recipient_emails : [],
    status: row.status,
    lastSentAt: row.last_sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function parseRecipientEmails(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map((e) => String(e).trim().toLowerCase()).filter(Boolean)));
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) {
        return Array.from(
          new Set(parsed.map((e) => String(e).trim().toLowerCase()).filter(Boolean))
        );
      }
    } catch {
      // fall through to delimiter split
    }
  }
  return Array.from(
    new Set(
      str
        .split(/[\s,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

export async function listEvents(req, res, next) {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM special_events ORDER BY event_date DESC, event_time DESC, id DESC'
    );
    res.json(rows.map(formatEvent));
  } catch (e) {
    next(e);
  }
}

export async function getEvent(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid event ID.' });
    const { rows } = await pool.query('SELECT * FROM special_events WHERE id = $1', [id]);
    if (rows.length === 0) return res.status(404).json({ message: 'Event not found' });
    res.json(formatEvent(rows[0]));
  } catch (e) {
    next(e);
  }
}

export async function createEvent(req, res, next) {
  try {
    const {
      title,
      subject,
      eventDate,
      eventTime,
      emailBody,
      recipientMode,
      recipientEmails,
      status
    } = req.body || {};

    if (
      typeof title !== 'string' ||
      !title.trim() ||
      typeof subject !== 'string' ||
      !subject.trim() ||
      typeof eventDate !== 'string' ||
      !isValidIsoDate(eventDate) ||
      typeof emailBody !== 'string' ||
      !emailBody.trim()
    ) {
      removeUploadedFile(req.file);
      return res
        .status(400)
        .json({ message: 'Valid title, subject, eventDate (YYYY-MM-DD), and emailBody are required.' });
    }

    const mode = ['all', 'selected', 'custom'].includes(recipientMode) ? recipientMode : 'all';
    const emails = mode === 'all' ? [] : parseRecipientEmails(recipientEmails);
    if (mode !== 'all' && emails.length === 0) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: 'Select or enter at least one recipient email.' });
    }
    const invalidEmail = emails.find((e) => !isValidEmail(e));
    if (invalidEmail) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: `Invalid recipient email address: ${invalidEmail}` });
    }

    let cleanTime = '00:00';
    if (eventTime !== undefined && String(eventTime).trim() !== '') {
      const t = String(eventTime).trim();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) {
        removeUploadedFile(req.file);
        return res.status(400).json({ message: 'eventTime must be in HH:mm format.' });
      }
      cleanTime = t;
    }

    const cleanStatus = ['scheduled', 'paused', 'sent'].includes(status) ? status : 'scheduled';
    const flyerUrl = req.file ? `/flyers/${req.file.filename}` : '';

    const { rows } = await pool.query(
      `INSERT INTO special_events (
         title, subject, event_date, event_time, email_body,
         flyer_url, recipient_mode, recipient_emails, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        title.trim().slice(0, 200),
        subject.trim().slice(0, 255),
        eventDate.trim(),
        cleanTime,
        emailBody,
        flyerUrl,
        mode,
        emails,
        cleanStatus
      ]
    );

    res.status(201).json(formatEvent(rows[0]));
  } catch (e) {
    removeUploadedFile(req.file);
    next(e);
  }
}

export async function updateEvent(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: 'Invalid event ID.' });
    }
    const existing = await pool.query('SELECT * FROM special_events WHERE id = $1', [id]);
    if (existing.rows.length === 0) {
      removeUploadedFile(req.file);
      return res.status(404).json({ message: 'Event not found' });
    }

    const current = existing.rows[0];
    const {
      title,
      subject,
      eventDate,
      eventTime,
      emailBody,
      recipientMode,
      recipientEmails,
      status,
      removeFlyer
    } = req.body || {};

    if (eventDate !== undefined && !isValidIsoDate(eventDate)) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: 'eventDate must be a valid YYYY-MM-DD calendar date.' });
    }

    const mode = ['all', 'selected', 'custom'].includes(recipientMode)
      ? recipientMode
      : current.recipient_mode;
    const emails =
      mode === 'all'
        ? []
        : recipientEmails !== undefined
        ? parseRecipientEmails(recipientEmails)
        : current.recipient_emails;

    if (mode !== 'all' && emails.length === 0) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: 'Select or enter at least one recipient email.' });
    }
    const invalidEmail = emails.find((e) => !isValidEmail(e));
    if (invalidEmail) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: `Invalid recipient email address: ${invalidEmail}` });
    }

    let cleanTime = current.event_time;
    if (eventTime !== undefined && String(eventTime).trim() !== '') {
      const t = String(eventTime).trim();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) {
        removeUploadedFile(req.file);
        return res.status(400).json({ message: 'eventTime must be in HH:mm format.' });
      }
      cleanTime = t;
    }

    const cleanStatus = ['scheduled', 'paused', 'sent'].includes(status) ? status : current.status;

    let flyerUrl = current.flyer_url;
    if (req.file) {
      flyerUrl = `/flyers/${req.file.filename}`;
    } else if (removeFlyer === 'true' || removeFlyer === true) {
      flyerUrl = '';
    }

    const { rows } = await pool.query(
      `UPDATE special_events
       SET title = $1,
           subject = $2,
           event_date = $3,
           event_time = $4,
           email_body = $5,
           flyer_url = $6,
           recipient_mode = $7,
           recipient_emails = $8,
           status = $9,
           updated_at = NOW()
       WHERE id = $10
       RETURNING *`,
      [
        typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : current.title,
        typeof subject === 'string' && subject.trim()
          ? subject.trim().slice(0, 255)
          : current.subject,
        eventDate ? eventDate.trim() : current.event_date,
        cleanTime,
        typeof emailBody === 'string' ? emailBody : current.email_body,
        flyerUrl,
        mode,
        emails,
        cleanStatus,
        id
      ]
    );

    res.json(formatEvent(rows[0]));
  } catch (e) {
    removeUploadedFile(req.file);
    next(e);
  }
}

export async function removeEvent(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid event ID.' });
    const { rowCount } = await pool.query('DELETE FROM special_events WHERE id = $1', [id]);
    if (rowCount === 0) return res.status(404).json({ message: 'Event not found' });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
}

export async function checkEventManualSend(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid event ID.' });
    const check = await getEventSendCheck(id);
    if (!check) return res.status(404).json({ message: 'Event not found' });
    const { event, ...summary } = check;
    res.json(summary);
  } catch (e) {
    next(e);
  }
}

export async function manualSendEvent(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid event ID.' });
    const check = await getEventSendCheck(id);
    if (!check) return res.status(404).json({ message: 'Event not found' });

    if (check.recipientCount === 0 || !check.flyerValid) {
      return res.status(400).json({
        message: check.warnings.join(' ') || 'Cannot send event.'
      });
    }

    const force = Boolean(req.body?.force);
    if (check.warnings.length > 0 && !force) {
      const { event, ...summary } = check;
      return res.status(409).json({
        message: 'Confirmation required before sending special event.',
        ...summary
      });
    }

    const result = await sendSpecialEvent(check.event);
    res.json({ ok: true, ...result });
  } catch (e) {
    next(e);
  }
}
