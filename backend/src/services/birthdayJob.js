import cron from 'node-cron';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { pool } from '../config/pgdb.js';
import { sendBirthdayEmail } from './emailService.js';
import {
  getNowColombo,
  getSettings,
  getTodayColombo,
  logEmail,
  renderBirthdayMessage
} from './settingsService.js';

dayjs.extend(utc);
dayjs.extend(timezone);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const flyersDir = path.join(__dirname, '..', '..', 'flyers');
const REAL_FLYERS_DIR = fs.existsSync(flyersDir)
  ? fs.realpathSync(flyersDir)
  : path.resolve(flyersDir);

let currentBirthdayTask = null;

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function resolveFlyerPath(flyerUrl) {
  if (typeof flyerUrl !== 'string' || !flyerUrl.trim()) return '';
  const name = path.basename(flyerUrl.trim());
  if (!name || name === '.' || name === '..' || name.includes('\0') || name.includes('..')) {
    return '';
  }
  const candidate = path.resolve(REAL_FLYERS_DIR, name);
  if (path.dirname(candidate) !== REAL_FLYERS_DIR || !fs.existsSync(candidate)) {
    return '';
  }
  try {
    const real = fs.realpathSync(candidate);
    if (!real.startsWith(REAL_FLYERS_DIR + path.sep)) return '';
    if (!fs.statSync(real).isFile()) return '';
    return real;
  } catch {
    return '';
  }
}

export function isDobToday(dob, nowColombo) {
  if (!dob) return false;
  const parts = String(dob).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return false;
  const [, month, day] = parts;
  const targetMonth = nowColombo.month() + 1;
  const targetDay = nowColombo.date();
  if (month === targetMonth && day === targetDay) return true;
  // Celebrate Feb 29 birthdays on Mar 1 during non-leap years
  if (month === 2 && day === 29 && !isLeapYear(nowColombo.year())) {
    return targetMonth === 3 && targetDay === 1;
  }
  return false;
}

export async function getBirthdaySendCheck(userId) {
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
  if (rows.length === 0) return null;

  const user = rows[0];
  const { rows: allUsers } = await pool.query(
    'SELECT id, email FROM users ORDER BY COALESCE(serial_no, 999999) ASC, id ASC'
  );
  const settings = await getSettings();
  const now = getNowColombo();
  const todayStr = now.format('YYYY-MM-DD');

  const otherEmails = Array.from(
    new Set(
      allUsers
        .map((u) => u.email)
        .filter((e) => e && e.toLowerCase() !== user.email.toLowerCase())
    )
  );

  const { rows: sentLogs } = await pool.query(
    `SELECT id, sent_at
     FROM email_logs
     WHERE kind = 'birthday'
       AND user_id = $1
       AND sent_date = $2
       AND status = 'sent'
     ORDER BY sent_at DESC
     LIMIT 1`,
    [user.id, todayStr]
  );

  const flyerPath = resolveFlyerPath(user.flyer_url);
  const hasFlyer = Boolean(flyerPath && fs.existsSync(flyerPath));
  const isBirthdayToday = isDobToday(user.dob, now);
  const alreadySentToday = sentLogs.length > 0;
  const lastSentAt = alreadySentToday ? sentLogs[0].sent_at : null;

  const warnings = [];
  if (!isBirthdayToday) {
    warnings.push(`Today (${todayStr}) is not ${user.name}'s birthday (DOB: ${user.dob}).`);
  }
  if (alreadySentToday) {
    const tz = process.env.TIMEZONE || 'Asia/Colombo';
    const sentTimeStr = dayjs(lastSentAt).tz(tz).format('HH:mm:ss');
    warnings.push(
      `A birthday email for ${user.name} was already sent today at ${sentTimeStr} (${tz}).`
    );
  }
  if (!hasFlyer) {
    warnings.push(`No birthday flyer file found for ${user.name}.`);
  }

  return {
    userId: user.id,
    name: user.name,
    email: user.email,
    dob: user.dob,
    copyMode: settings.copyMode,
    copyCount: settings.copyMode === 'none' ? 0 : otherEmails.length,
    isBirthdayToday,
    alreadySentToday,
    lastSentAt,
    hasFlyer,
    warnings,
    user
  };
}

export async function sendBirthdayForUser(user, allUsers = []) {
  const flyerPath = resolveFlyerPath(user.flyer_url || user.flyerUrl);
  if (!flyerPath || !fs.existsSync(flyerPath)) {
    throw new Error(`Flyer missing for ${user.name} (${user.email}): ${flyerPath}`);
  }

  const lockClient = await pool.connect();
  let lockAcquired = false;
  try {
    const lockRes = await lockClient.query('SELECT pg_try_advisory_lock(1001, $1) AS locked', [
      Number(user.id)
    ]);
    lockAcquired = Boolean(lockRes.rows[0]?.locked);
    if (!lockAcquired) {
      throw new Error(`Birthday email for ${user.name} is already being sent.`);
    }

    const settings = await getSettings();
    const otherEmails = Array.from(
      new Set(
        allUsers
          .map((u) => u.email)
          .filter((email) => email && email.toLowerCase() !== user.email.toLowerCase())
      )
    );

    const cc = settings.copyMode === 'cc' ? otherEmails : undefined;
    const bcc = settings.copyMode === 'bcc' ? otherEmails : undefined;
    const copySummary =
      settings.copyMode === 'none' || otherEmails.length === 0
        ? ''
        : `${settings.copyMode.toUpperCase()}: ${otherEmails.length} members`;
    const copyCount = settings.copyMode === 'none' ? 0 : otherEmails.length;

    const { subject, text } = renderBirthdayMessage(settings, user);
    const todayStr = getTodayColombo();

    const maxAttempts = 3;
    let attempt = 0;
    let sent = false;
    let lastError = null;

    while (attempt < maxAttempts) {
      attempt++;
      try {
        await sendBirthdayEmail({
          to: user.email,
          cc,
          bcc,
          subject,
          text,
          flyerPath,
          fromName: settings.fromName
        });
        sent = true;
        break;
      } catch (err) {
        lastError = err;
        console.warn(
          `Attempt ${attempt} failed to send email to ${user.email}:`,
          err?.message || err
        );
        if (attempt < maxAttempts) {
          const delayMs = 1000 * Math.pow(2, attempt - 1);
          await new Promise((res) => setTimeout(res, delayMs));
        }
      }
    }

    if (sent) {
      try {
        await logEmail({
          kind: 'birthday',
          userId: user.id,
          recipientTo: user.email,
          recipientCc: copySummary,
          subject,
          status: 'sent',
          sentDate: todayStr
        });
      } catch (logErr) {
        console.error(
          `Email sent to ${user.email}, but failed to write email_logs:`,
          logErr?.message || logErr
        );
      }
      console.log(
        `✅ Sent birthday email to ${user.email} (${copySummary || 'no copy'}) on attempt ${attempt}`
      );
      return { to: user.email, copyMode: settings.copyMode, copyCount };
    }

    const errMsg = lastError?.message || 'Failed to send birthday email after retries';
    try {
      await logEmail({
        kind: 'birthday',
        userId: user.id,
        recipientTo: user.email,
        recipientCc: copySummary,
        subject,
        status: 'failed',
        errorMessage: errMsg,
        sentDate: todayStr
      });
    } catch (logErr) {
      console.error('Failed to log failed birthday email:', logErr?.message || logErr);
    }
    throw new Error(errMsg);
  } finally {
    if (lockAcquired) {
      await lockClient.query('SELECT pg_advisory_unlock(1001, $1)', [Number(user.id)]).catch(() => {});
    }
    lockClient.release();
  }
}

export async function runBirthdayCheck() {
  const settings = await getSettings();
  if (!settings.birthdayCronEnabled) {
    console.log('ℹ️  Automatic birthday sending is disabled in Customizations.');
    return 0;
  }

  const now = getNowColombo();
  const todayStr = now.format('YYYY-MM-DD');

  const { rows: users } = await pool.query(
    'SELECT * FROM users ORDER BY COALESCE(serial_no, 999999) ASC, id ASC'
  );

  const todays = users.filter((u) => isDobToday(u.dob, now));
  console.log(`Birthday Job (${todayStr}): Found ${todays.length} birthdays.`);

  let sentCount = 0;
  for (const user of todays) {
    try {
      const { rows: existing } = await pool.query(
        `SELECT id FROM email_logs
         WHERE kind = 'birthday' AND user_id = $1 AND sent_date = $2 AND status = 'sent'
         LIMIT 1`,
        [user.id, todayStr]
      );
      if (existing.length > 0) {
        console.log(`ℹ️  Skipping ${user.name} (${user.email}) — already sent today.`);
        continue;
      }
      await sendBirthdayForUser(user, users);
      sentCount++;
    } catch (e) {
      console.error(`Error sending birthday email for ${user.email}:`, e.message);
    }
  }

  return sentCount;
}

export function rescheduleBirthdayJob(sendTime = '00:00') {
  const tz = process.env.TIMEZONE || 'Asia/Colombo';
  const match = String(sendTime || '00:00').match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  const hh = match ? Number(match[1]) : 0;
  const mm = match ? Number(match[2]) : 0;

  if (currentBirthdayTask) {
    currentBirthdayTask.stop();
    currentBirthdayTask = null;
  }

  const expr = `${mm} ${hh} * * *`;
  currentBirthdayTask = cron.schedule(
    expr,
    async () => {
      try {
        await runBirthdayCheck();
      } catch (err) {
        console.error('Birthday Job failed:', err.message);
      }
    },
    { timezone: tz }
  );
  console.log(`⏰ Birthday job scheduled at ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} (${tz})`);
}

export async function startBirthdayJob() {
  const settings = await getSettings();
  rescheduleBirthdayJob(settings.birthdaySendTime);
}
