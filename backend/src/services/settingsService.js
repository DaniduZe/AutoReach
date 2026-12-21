import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import { pool } from '../config/pgdb.js';

dayjs.extend(utc);
dayjs.extend(timezone);

export const DEFAULT_BIRTHDAY_SUBJECT = '🎂 Happy Birthday, {{name}}!';

export const DEFAULT_BIRTHDAY_BODY = `💥𝐇𝐀𝐏𝐏𝐘 𝐁𝐈𝐑𝐓𝐇𝐃𝐀𝐘!📡✨

🎉𝑾𝒊𝒔𝒉𝒊𝒏𝒈 𝒂 𝑽𝒆𝒓𝒚 𝑯𝒂𝒑𝒑𝒚 𝑩𝒊𝒓𝒕𝒉𝒅𝒂𝒚 𝑻𝒐 {{name}}

𝑊𝑒 𝑎𝑟𝑒 𝑝𝑟𝑜𝑢𝑑 𝑡𝑜 𝑐𝑒𝑙𝑒𝑏𝑟𝑎𝑡𝑒 𝑎𝑛 𝑒𝑥𝑐𝑒𝑝𝑡𝑖𝑜𝑛𝑎𝑙 𝑖𝑛𝑑𝑖𝑣𝑖𝑑𝑢𝑎𝑙 𝑓𝑟𝑜𝑚 𝑜𝑢𝑟 𝑩𝑺𝒄 (𝑯𝒐𝒏𝒔) 𝑬𝒍𝒆𝒄𝒕𝒓𝒐𝒏𝒊𝒄 𝑻𝒆𝒄𝒉𝒏𝒐𝒍𝒐𝒈𝒚 - 𝑩𝒂𝒕𝒄𝒉 𝟏𝟐𝑨 𝒇𝒂𝒎𝒊𝒍𝒚.⚡

𝘔𝘢𝘺 𝘵𝘩𝘪𝘴 𝘺𝘦𝘢𝘳 𝘣𝘳𝘪𝘯𝘨 𝘺𝘰𝘶 𝘣𝘳𝘪𝘭𝘭𝘪𝘢𝘯𝘵 𝘯𝘦𝘸 𝘢𝘤𝘩𝘪𝘦𝘷𝘦𝘮𝘦𝘯𝘵𝘴, 𝘴𝘶𝘤𝘤𝘦𝘴𝘴, 𝘢𝘯𝘥 𝘦𝘯𝘥𝘭𝘦𝘴𝘴 𝘰𝘱𝘱𝘰𝘳𝘵𝘶𝘯𝘪𝘵𝘪𝘦𝘴. 𝘛𝘩𝘢𝘯𝘬 𝘺𝘰𝘶 𝘧𝘰𝘳 𝘣𝘦𝘪𝘯𝘨 𝘢 𝘸𝘰𝘯𝘥𝘦𝘳𝘧𝘶𝘭 𝘱𝘢𝘳𝘵 𝘰𝘧 𝘰𝑢𝑟 𝘣𝘢𝘵𝘤𝘩.💫

𝐇𝐚𝐯𝐞 𝐚 𝐟𝐚𝐧𝐭𝐚𝐬𝐭𝐢𝐜 𝐝𝐚𝐲!🎆

#ElectronicTechnology
#Batch12A
#FOT
#HappyBirthday
#celebration`;

export const DEFAULT_SETTINGS = {
  birthdaySubject: DEFAULT_BIRTHDAY_SUBJECT,
  birthdayBody: DEFAULT_BIRTHDAY_BODY,
  useBoldItalicName: true,
  copyMode: 'cc',
  fromName: process.env.FROM_NAME || 'Birthday Bot',
  birthdaySendTime: '00:00',
  birthdayCronEnabled: true
};

export function toBoldItalic(str) {
  return Array.from(String(str ?? ''), (ch) => {
    const c = ch.codePointAt(0);
    if (c >= 0x41 && c <= 0x5a) return String.fromCodePoint(0x1d468 + (c - 0x41));
    if (c >= 0x61 && c <= 0x7a) return String.fromCodePoint(0x1d482 + (c - 0x61));
    if (c >= 0x30 && c <= 0x39) return String.fromCodePoint(0x1d7ce + (c - 0x30));
    return ch;
  }).join('');
}

export function getNowColombo() {
  return dayjs().tz(process.env.TIMEZONE || 'Asia/Colombo');
}

export function getTodayColombo() {
  return getNowColombo().format('YYYY-MM-DD');
}

export function formatSettingsRow(row) {
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    birthdaySubject: row.birthday_subject,
    birthdayBody: row.birthday_body,
    useBoldItalicName: row.use_bold_italic_name,
    copyMode: row.copy_mode,
    fromName: row.from_name,
    birthdaySendTime: row.birthday_send_time,
    birthdayCronEnabled: row.birthday_cron_enabled,
    updatedAt: row.updated_at
  };
}

export async function getSettings() {
  const { rows } = await pool.query('SELECT * FROM settings WHERE id = 1');
  if (rows.length > 0) return formatSettingsRow(rows[0]);

  const inserted = await pool.query(
    `INSERT INTO settings (
       id, birthday_subject, birthday_body, use_bold_italic_name,
       copy_mode, from_name, birthday_send_time, birthday_cron_enabled
     ) VALUES (1, $1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET id = 1
     RETURNING *`,
    [
      DEFAULT_SETTINGS.birthdaySubject,
      DEFAULT_SETTINGS.birthdayBody,
      DEFAULT_SETTINGS.useBoldItalicName,
      DEFAULT_SETTINGS.copyMode,
      DEFAULT_SETTINGS.fromName,
      DEFAULT_SETTINGS.birthdaySendTime,
      DEFAULT_SETTINGS.birthdayCronEnabled
    ]
  );
  return formatSettingsRow(inserted.rows[0]);
}

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

export async function updateSettings(payload = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw badRequest('Invalid settings payload.');
  }
  const current = await getSettings();

  if (payload.copyMode !== undefined && typeof payload.copyMode !== 'string') {
    throw badRequest('copyMode must be a string.');
  }
  const copyMode = (payload.copyMode ?? current.copyMode).trim();
  if (!['cc', 'bcc', 'none'].includes(copyMode)) {
    throw badRequest('copyMode must be one of: cc, bcc, none');
  }

  if (payload.birthdaySendTime !== undefined && typeof payload.birthdaySendTime !== 'string') {
    throw badRequest('birthdaySendTime must be a string in HH:mm format.');
  }
  const birthdaySendTime = (payload.birthdaySendTime ?? current.birthdaySendTime).trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(birthdaySendTime)) {
    throw badRequest('birthdaySendTime must be in HH:mm 24-hour format (e.g. 00:00)');
  }

  if (payload.birthdaySubject !== undefined && typeof payload.birthdaySubject !== 'string') {
    throw badRequest('birthdaySubject must be a string.');
  }
  if (payload.birthdayBody !== undefined && typeof payload.birthdayBody !== 'string') {
    throw badRequest('birthdayBody must be a string.');
  }
  const birthdaySubject = (payload.birthdaySubject ?? current.birthdaySubject)
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const birthdayBody = payload.birthdayBody ?? current.birthdayBody;
  if (!birthdaySubject || !birthdayBody.trim()) {
    throw badRequest('birthdaySubject and birthdayBody cannot be empty');
  }

  if (payload.fromName !== undefined && typeof payload.fromName !== 'string') {
    throw badRequest('fromName must be a string.');
  }
  const useBoldItalicName =
    payload.useBoldItalicName !== undefined
      ? Boolean(payload.useBoldItalicName)
      : current.useBoldItalicName;
  const fromName =
    (payload.fromName ?? current.fromName).replace(/[\r\n<>"]+/g, ' ').trim() || 'Birthday Bot';
  const birthdayCronEnabled =
    payload.birthdayCronEnabled !== undefined
      ? Boolean(payload.birthdayCronEnabled)
      : current.birthdayCronEnabled;

  const { rows } = await pool.query(
    `UPDATE settings
     SET birthday_subject = $1,
         birthday_body = $2,
         use_bold_italic_name = $3,
         copy_mode = $4,
         from_name = $5,
         birthday_send_time = $6,
         birthday_cron_enabled = $7,
         updated_at = NOW()
     WHERE id = 1
     RETURNING *`,
    [
      birthdaySubject,
      birthdayBody,
      useBoldItalicName,
      copyMode,
      fromName,
      birthdaySendTime,
      birthdayCronEnabled
    ]
  );
  return formatSettingsRow(rows[0]);
}

export function renderBirthdayMessage(settings, user) {
  const plainName = user.name || '';
  const bodyName = settings.useBoldItalicName ? toBoldItalic(plainName) : plainName;
  const fullName = user.full_name || user.fullName || plainName;

  const subject = (settings.birthdaySubject || DEFAULT_BIRTHDAY_SUBJECT)
    .replace(/\{\{name\}\}/g, () => plainName)
    .replace(/\{\{fullName\}\}/g, () => fullName);

  const text = (settings.birthdayBody || DEFAULT_BIRTHDAY_BODY)
    .replace(/\{\{name\}\}/g, () => bodyName)
    .replace(/\{\{fullName\}\}/g, () => fullName);

  return { subject, text };
}

export async function logEmail({
  kind,
  userId = null,
  eventId = null,
  recipientTo,
  recipientCc = '',
  subject,
  status,
  errorMessage = '',
  sentDate = getTodayColombo()
}) {
  await pool.query(
    `INSERT INTO email_logs (
       kind, user_id, event_id, recipient_to, recipient_cc,
       subject, status, error_message, sent_date
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [kind, userId, eventId, recipientTo, recipientCc, subject, status, errorMessage, sentDate]
  );
}
