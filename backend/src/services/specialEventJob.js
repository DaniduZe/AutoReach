import cron from 'node-cron';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import fs from 'fs';
import { pool } from '../config/pgdb.js';
import { sendEmail } from './emailService.js';
import { resolveFlyerPath } from './birthdayJob.js';
import { getNowColombo, getSettings, getTodayColombo, logEmail } from './settingsService.js';

dayjs.extend(utc);
dayjs.extend(timezone);

const inFlightEventIds = new Set();

export function resolveEventRecipients(event, allUsers = []) {
  if (event.recipient_mode === 'all') {
    return Array.from(
      new Set(allUsers.map((u) => (u.email || '').trim().toLowerCase()).filter(Boolean))
    );
  }
  const list = Array.isArray(event.recipient_emails) ? event.recipient_emails : [];
  return Array.from(
    new Set(list.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))
  );
}

export async function getEventSendCheck(eventId) {
  const { rows } = await pool.query('SELECT * FROM special_events WHERE id = $1', [eventId]);
  if (rows.length === 0) return null;

  const event = rows[0];
  const { rows: allUsers } = await pool.query(
    'SELECT id, name, email FROM users ORDER BY COALESCE(serial_no, 999999) ASC, id ASC'
  );
  const recipients = resolveEventRecipients(event, allUsers);
  const now = getNowColombo();
  const todayStr = now.format('YYYY-MM-DD');

  const { rows: sentLogs } = await pool.query(
    `SELECT id, sent_at
     FROM email_logs
     WHERE kind = 'special_event'
       AND event_id = $1
       AND sent_date = $2
       AND status = 'sent'
     ORDER BY sent_at DESC
     LIMIT 1`,
    [event.id, todayStr]
  );

  const alreadySentToday = sentLogs.length > 0;
  const flyerPath = event.flyer_url ? resolveFlyerPath(event.flyer_url) : '';
  const hasFlyer = Boolean(event.flyer_url && flyerPath && fs.existsSync(flyerPath));
  const flyerValid = !event.flyer_url || hasFlyer;

  const warnings = [];
  if (String(event.event_date).slice(0, 10) !== todayStr) {
    warnings.push(
      `This event is scheduled for ${String(event.event_date).slice(0, 10)} at ${event.event_time}, not today (${todayStr}).`
    );
  }
  if (alreadySentToday) {
    const tz = process.env.TIMEZONE || 'Asia/Colombo';
    const sentTimeStr = dayjs(sentLogs[0].sent_at).tz(tz).format('HH:mm:ss');
    warnings.push(`This event email was already sent today at ${sentTimeStr} (${tz}).`);
  } else if (event.status === 'sent' && event.last_sent_at) {
    const tz = process.env.TIMEZONE || 'Asia/Colombo';
    warnings.push(
      `This event is already marked Sent (last sent ${dayjs(event.last_sent_at).tz(tz).format('YYYY-MM-DD HH:mm')}).`
    );
  }
  if (recipients.length === 0) {
    warnings.push('No recipients are configured for this event.');
  }
  if (!flyerValid) {
    warnings.push('Attached event flyer file is missing on disk.');
  }

  return {
    eventId: event.id,
    title: event.title,
    subject: event.subject,
    eventDate: String(event.event_date).slice(0, 10),
    eventTime: event.event_time,
    status: event.status,
    recipientMode: event.recipient_mode,
    recipientCount: recipients.length,
    recipientsPreview: recipients.slice(0, 5),
    alreadySentToday,
    hasFlyer,
    flyerValid,
    warnings,
    event
  };
}

export async function sendSpecialEvent(event) {
  if (inFlightEventIds.has(event.id)) {
    throw new Error(`Event #${event.id} is already being sent.`);
  }
  inFlightEventIds.add(event.id);

  const lockClient = await pool.connect();
  let lockAcquired = false;
  try {
    const lockRes = await lockClient.query('SELECT pg_try_advisory_lock(1002, $1) AS locked', [
      Number(event.id)
    ]);
    lockAcquired = Boolean(lockRes.rows[0]?.locked);
    if (!lockAcquired) {
      throw new Error(`Event #${event.id} is already being sent.`);
    }

    const { rows: freshRows } = await pool.query('SELECT * FROM special_events WHERE id = $1', [
      event.id
    ]);
    if (freshRows.length === 0) {
      throw new Error('Special event not found.');
    }
    const freshEvent = freshRows[0];
    if (freshEvent.status === 'sending') {
      throw new Error(`Event #${event.id} is already being sent.`);
    }
    const previousStatus = freshEvent.status;

    const { rows: allUsers } = await pool.query('SELECT id, email FROM users');
    const recipients = resolveEventRecipients(freshEvent, allUsers);
    if (recipients.length === 0) {
      throw new Error('No recipients configured for this special event.');
    }

    const flyerPath = freshEvent.flyer_url ? resolveFlyerPath(freshEvent.flyer_url) : undefined;
    if (freshEvent.flyer_url && (!flyerPath || !fs.existsSync(flyerPath))) {
      throw new Error(`Event flyer file not found: ${flyerPath}`);
    }

    const settings = await getSettings();
    const to = recipients[0];
    const extras = recipients.length > 1 ? recipients.slice(1) : undefined;
    const useBcc = settings.copyMode === 'bcc';
    const cc = extras && !useBcc ? extras : undefined;
    const bcc = extras && useBcc ? extras : undefined;
    const copySummary = extras
      ? `${useBcc ? 'BCC' : 'CC'}: ${extras.length} recipients`
      : '';
    const todayStr = getTodayColombo();

    // Mark as 'sending' before SMTP so cron never re-picks on transient post-send DB errors
    await pool.query(
      `UPDATE special_events SET status = 'sending', updated_at = NOW() WHERE id = $1`,
      [freshEvent.id]
    );

    let smtpSent = false;
    try {
      await sendEmail({
        to,
        cc,
        bcc,
        subject: freshEvent.subject,
        text: freshEvent.email_body,
        flyerPath,
        fromName: settings.fromName,
        requireFlyer: false
      });
      smtpSent = true;
    } catch (err) {
      await pool
        .query('UPDATE special_events SET status = $1, updated_at = NOW() WHERE id = $2', [
          previousStatus,
          freshEvent.id
        ])
        .catch(() => {});
      await logEmail({
        kind: 'special_event',
        eventId: freshEvent.id,
        recipientTo: to,
        recipientCc: copySummary,
        subject: freshEvent.subject,
        status: 'failed',
        errorMessage: err.message,
        sentDate: todayStr
      }).catch(() => {});
      throw err;
    }

    if (smtpSent) {
      try {
        await pool.query(
          `UPDATE special_events
           SET status = 'sent', last_sent_at = NOW(), updated_at = NOW()
           WHERE id = $1`,
          [freshEvent.id]
        );
      } catch (dbErr) {
        console.error(
          `Event #${freshEvent.id} email sent, retrying status update:`,
          dbErr?.message || dbErr
        );
        await pool
          .query(
            `UPDATE special_events
             SET status = 'sent', last_sent_at = NOW(), updated_at = NOW()
             WHERE id = $1`,
            [freshEvent.id]
          )
          .catch(() => {});
      }

      await logEmail({
        kind: 'special_event',
        eventId: freshEvent.id,
        recipientTo: to,
        recipientCc: copySummary,
        subject: freshEvent.subject,
        status: 'sent',
        sentDate: todayStr
      }).catch((logErr) => {
        console.error('Failed to log special event email:', logErr?.message || logErr);
      });

      console.log(
        `✅ Sent special event "${freshEvent.title}" to ${recipients.length} recipient(s).`
      );
      return {
        recipientCount: recipients.length,
        to,
        ccCount: cc ? cc.length : 0,
        bccCount: bcc ? bcc.length : 0
      };
    }
  } finally {
    if (lockAcquired) {
      await lockClient.query('SELECT pg_advisory_unlock(1002, $1)', [Number(event.id)]).catch(
        () => {}
      );
    }
    lockClient.release();
    inFlightEventIds.delete(event.id);
  }
}

export async function runSpecialEventCheck() {
  const now = getNowColombo();
  const todayStr = now.format('YYYY-MM-DD');
  const currentHHmm = now.format('HH:mm');

  const { rows: dueEvents } = await pool.query(
    `SELECT * FROM special_events
     WHERE status = 'scheduled'
       AND (event_date < $1 OR (event_date = $1 AND event_time <= $2))
     ORDER BY event_date ASC, event_time ASC, id ASC`,
    [todayStr, currentHHmm]
  );

  for (const event of dueEvents) {
    if (inFlightEventIds.has(event.id)) continue;
    try {
      const { rows: sentLogs } = await pool.query(
        `SELECT id FROM email_logs
         WHERE kind = 'special_event' AND event_id = $1 AND sent_date = $2 AND status = 'sent'
         LIMIT 1`,
        [event.id, todayStr]
      );
      if (sentLogs.length > 0) continue;
      await sendSpecialEvent(event);
    } catch (err) {
      console.error(`Error sending special event "${event.title}":`, err.message);
    }
  }
}

export function startSpecialEventJob() {
  const tz = process.env.TIMEZONE || 'Asia/Colombo';
  cron.schedule(
    '* * * * *',
    async () => {
      try {
        await runSpecialEventCheck();
      } catch (err) {
        console.error('Special Event Job failed:', err.message);
      }
    },
    { timezone: tz }
  );
  console.log(`📅 Special Events scheduler active (${tz})`);
}
