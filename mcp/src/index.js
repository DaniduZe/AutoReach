import './env.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import {
  assertDeleteAllowed,
  assertMcpAuth,
  assertSendAllowed,
  assertWritable,
  auditToolCall,
  checkAndRecordSendRateLimit,
  consumeConfirmToken,
  getPolicy,
  issueConfirmToken
} from './security.js';
import {
  listAllFlyers,
  loadFlyerForGemini,
  resolveSafeFlyerPath,
  saveUploadedFlyer
} from './flyers.js';
import { pool } from '../../backend/src/config/pgdb.js';
import {
  getBirthdaySendCheck,
  sendBirthdayForUser
} from '../../backend/src/services/birthdayJob.js';
import {
  getEventSendCheck,
  sendSpecialEvent
} from '../../backend/src/services/specialEventJob.js';
import {
  DEFAULT_SETTINGS,
  getNowColombo,
  getSettings,
  renderBirthdayMessage,
  updateSettings
} from '../../backend/src/services/settingsService.js';

function isValidIsoDate(str) {
  const s = String(str ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function formatUserRow(row) {
  return {
    id: row.id,
    serialNo: row.serial_no,
    name: row.name,
    fullName: row.full_name,
    email: row.email,
    dob: row.dob ? String(row.dob).slice(0, 10) : '',
    flyerUrl: row.flyer_url || '',
    createdAt: row.created_at
  };
}

function formatEventRow(row) {
  return {
    id: row.id,
    title: row.title,
    subject: row.subject,
    eventDate: row.event_date ? String(row.event_date).slice(0, 10) : '',
    eventTime: row.event_time,
    emailBody: row.email_body,
    flyerUrl: row.flyer_url || '',
    recipientMode: row.recipient_mode,
    recipientEmails: Array.isArray(row.recipient_emails) ? row.recipient_emails : [],
    status: row.status,
    lastSentAt: row.last_sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function jsonText(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
  };
}

function withAudit(toolName, handler) {
  return async (args = {}) => {
    try {
      const result = await handler(args);
      await auditToolCall(pool, toolName, args, 'ok');
      return result;
    } catch (err) {
      const message = err?.message || 'Tool execution failed.';
      await auditToolCall(pool, toolName, args, 'error', message);
      return {
        isError: true,
        content: [{ type: 'text', text: message }]
      };
    }
  };
}

export function createMcpServer() {
const server = new McpServer({
  name: 'autoreach-mcp',
  version: '1.0.0'
});

// ======================== MEMBERS ========================

server.registerTool(
  'list_members',
  {
    title: 'List Batch Members',
    description: 'List AutoReach batch members with optional search, birth month, or upcoming-days filter.',
    inputSchema: {
      search: z.string().max(120).optional(),
      month: z.number().int().min(1).max(12).optional(),
      upcomingDays: z.number().int().min(0).max(366).optional()
    },
    annotations: { readOnlyHint: true }
  },
  withAudit('list_members', async ({ search, month, upcomingDays }) => {
    const { rows } = await pool.query(
      'SELECT * FROM users ORDER BY COALESCE(serial_no, 999999) ASC, id ASC'
    );
    let members = rows.map(formatUserRow);

    if (search) {
      const q = search.trim().toLowerCase();
      members = members.filter(
        (m) =>
          (m.name || '').toLowerCase().includes(q) ||
          (m.fullName || '').toLowerCase().includes(q) ||
          (m.email || '').toLowerCase().includes(q) ||
          String(m.serialNo ?? '').includes(q)
      );
    }

    if (month !== undefined) {
      members = members.filter((m) => Number(m.dob.split('-')[1]) === month);
    }

    if (upcomingDays !== undefined) {
      const nowColombo = getNowColombo().startOf('day');
      const todayUtc = Date.UTC(nowColombo.year(), nowColombo.month(), nowColombo.date());

      members = members.filter((m) => {
        const parts = m.dob.split('-').map(Number);
        if (parts.length !== 3 || parts.some(Number.isNaN)) return false;
        const [, bMonth, bDay] = parts;
        let targetYear = nowColombo.year();
        let nextDay = bMonth === 2 && bDay === 29 && !isLeapYear(targetYear) ? 29 : bDay;
        let nextMonth = bMonth;
        if (bMonth === 2 && bDay === 29 && !isLeapYear(targetYear)) {
          nextMonth = 3;
          nextDay = 1;
        }
        let nextUtc = Date.UTC(targetYear, nextMonth - 1, nextDay);
        if (nextUtc < todayUtc) {
          targetYear += 1;
          if (bMonth === 2 && bDay === 29 && !isLeapYear(targetYear)) {
            nextMonth = 3;
            nextDay = 1;
          } else {
            nextMonth = bMonth;
            nextDay = bDay;
          }
          nextUtc = Date.UTC(targetYear, nextMonth - 1, nextDay);
        }
        const diffDays = Math.round((nextUtc - todayUtc) / 86400000);
        return diffDays >= 0 && diffDays <= upcomingDays;
      });
    }

    return jsonText({ count: members.length, members });
  })
);

server.registerTool(
  'get_member',
  {
    title: 'Get Member',
    description: 'Fetch a single AutoReach member by id, serialNo, or email.',
    inputSchema: {
      id: z.number().int().positive().optional(),
      serialNo: z.number().int().positive().optional(),
      email: z.string().email().optional()
    },
    annotations: { readOnlyHint: true }
  },
  withAudit('get_member', async ({ id, serialNo, email }) => {
    if (!id && !serialNo && !email) {
      throw new Error('Provide at least one of: id, serialNo, or email.');
    }
    let res;
    if (id) {
      res = await pool.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [id]);
    } else if (serialNo) {
      res = await pool.query('SELECT * FROM users WHERE serial_no = $1 LIMIT 1', [serialNo]);
    } else {
      res = await pool.query('SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1', [
        email.trim()
      ]);
    }
    if (res.rows.length === 0) throw new Error('Member not found.');
    return jsonText(formatUserRow(res.rows[0]));
  })
);

server.registerTool(
  'create_member',
  {
    title: 'Create Member',
    description: 'Create a new batch member in PostgreSQL users table.',
    inputSchema: {
      name: z.string().min(1).max(200),
      email: z.string().email().max(150),
      dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
      fullName: z.string().max(255).optional(),
      serialNo: z.number().int().positive().optional(),
      flyerFilename: z.string().max(255).optional()
    }
  },
  withAudit('create_member', async ({ name, email, dob, fullName, serialNo, flyerFilename }) => {
    assertWritable('create_member');
    if (!isValidIsoDate(dob)) {
      throw new Error('dob must be a valid YYYY-MM-DD calendar date.');
    }
    let flyerUrl = '';
    if (flyerFilename) {
      resolveSafeFlyerPath(flyerFilename, { mustExist: true, verifyImage: true });
      flyerUrl = `/flyers/${flyerFilename.trim()}`;
    }

    try {
      const { rows } = await pool.query(
        `INSERT INTO users (serial_no, name, full_name, email, dob, flyer_url)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          serialNo ?? null,
          name.trim(),
          (fullName || '').trim(),
          email.trim().toLowerCase(),
          dob,
          flyerUrl
        ]
      );
      return jsonText({ created: formatUserRow(rows[0]) });
    } catch (e) {
      if (e.code === '23505') throw new Error('A member with this email already exists.');
      throw e;
    }
  })
);

server.registerTool(
  'update_member',
  {
    title: 'Update Member',
    description: 'Update an existing batch member by id.',
    inputSchema: {
      id: z.number().int().positive(),
      name: z.string().min(1).max(200).optional(),
      fullName: z.string().max(255).optional(),
      email: z.string().email().max(150).optional(),
      dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      serialNo: z.number().int().positive().nullable().optional(),
      flyerFilename: z.string().max(255).nullable().optional()
    }
  },
  withAudit(
    'update_member',
    async ({ id, name, fullName, email, dob, serialNo, flyerFilename }) => {
      assertWritable('update_member');
      if (dob !== undefined && !isValidIsoDate(dob)) {
        throw new Error('dob must be a valid YYYY-MM-DD calendar date.');
      }
      const existing = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
      if (existing.rows.length === 0) throw new Error('Member not found.');
      const cur = existing.rows[0];

      let nextFlyerUrl = cur.flyer_url;
      if (flyerFilename === null || flyerFilename === '') {
        nextFlyerUrl = '';
      } else if (flyerFilename !== undefined) {
        resolveSafeFlyerPath(flyerFilename, { mustExist: true, verifyImage: true });
        nextFlyerUrl = `/flyers/${flyerFilename.trim()}`;
      }

      try {
        const { rows } = await pool.query(
          `UPDATE users
           SET serial_no = $1,
               name = $2,
               full_name = $3,
               email = $4,
               dob = $5,
               flyer_url = $6
           WHERE id = $7
           RETURNING *`,
          [
            serialNo !== undefined ? serialNo : cur.serial_no,
            name !== undefined ? name.trim() : cur.name,
            fullName !== undefined ? fullName.trim() : cur.full_name,
            email !== undefined ? email.trim().toLowerCase() : cur.email,
            dob !== undefined ? dob : cur.dob,
            nextFlyerUrl,
            id
          ]
        );
        return jsonText({ updated: formatUserRow(rows[0]) });
      } catch (e) {
        if (e.code === '23505') throw new Error('A member with this email already exists.');
        throw e;
      }
    }
  )
);

server.registerTool(
  'delete_member',
  {
    title: 'Delete Member (2-Step Confirmation)',
    description:
      'Delete a member by id. First call without confirmToken returns a confirmation preview + single-use confirmToken; second call with confirmToken executes deletion.',
    inputSchema: {
      id: z.number().int().positive(),
      confirmToken: z.string().optional()
    },
    annotations: { destructiveHint: true }
  },
  withAudit('delete_member', async ({ id, confirmToken }) => {
    assertDeleteAllowed('delete_member');
    const existing = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    if (existing.rows.length === 0) throw new Error('Member not found.');
    const target = formatUserRow(existing.rows[0]);

    if (!confirmToken) {
      const issued = issueConfirmToken('delete_member', id);
      return jsonText({
        confirmationRequired: true,
        action: 'delete_member',
        target,
        ...issued,
        instruction:
          'Confirm with the user, then re-call delete_member with this confirmToken within 120 seconds.'
      });
    }

    if (!consumeConfirmToken(confirmToken, 'delete_member', id)) {
      throw new Error('Invalid or expired confirmToken for delete_member.');
    }

    await pool.query('DELETE FROM users WHERE id = $1', [id]);
    return jsonText({ ok: true, deletedMemberId: id, deletedName: target.name });
  })
);

// ======================== PHOTOS / FLYERS ========================

server.registerTool(
  'list_flyers',
  {
    title: 'List Flyer Photos',
    description: 'List all flyer image files in backend/flyers along with linked members and events.',
    inputSchema: {},
    annotations: { readOnlyHint: true }
  },
  withAudit('list_flyers', async () => {
    const files = listAllFlyers();
    const { rows: users } = await pool.query('SELECT id, serial_no, name, flyer_url FROM users');
    const { rows: events } = await pool.query('SELECT id, title, flyer_url FROM special_events');

    const userByUrl = new Map();
    for (const u of users) {
      if (!u.flyer_url) continue;
      const arr = userByUrl.get(u.flyer_url) || [];
      arr.push({ id: u.id, serialNo: u.serial_no, name: u.name });
      userByUrl.set(u.flyer_url, arr);
    }
    const eventByUrl = new Map();
    for (const e of events) {
      if (!e.flyer_url) continue;
      const arr = eventByUrl.get(e.flyer_url) || [];
      arr.push({ id: e.id, title: e.title });
      eventByUrl.set(e.flyer_url, arr);
    }

    const flyers = files.map((f) => {
      const linkedMembers = userByUrl.get(f.flyerUrl) || [];
      const linkedEvents = eventByUrl.get(f.flyerUrl) || [];
      return {
        ...f,
        linkedMember: linkedMembers[0] || null,
        linkedEvent: linkedEvents[0] || null,
        linkedMembers,
        linkedEvents
      };
    });

    return jsonText({ count: flyers.length, flyers });
  })
);

server.registerTool(
  'get_flyer_photo',
  {
    title: 'View Flyer Photo',
    description:
      'Safely read a birthday or special-event flyer photo and return it as a resized Gemini-compatible image block alongside metadata. Accepts filename, memberId, or eventId.',
    inputSchema: {
      filename: z.string().max(255).optional(),
      memberId: z.number().int().positive().optional(),
      eventId: z.number().int().positive().optional(),
      maxWidth: z.number().int().min(200).max(1200).optional()
    },
    annotations: { readOnlyHint: true }
  },
  withAudit('get_flyer_photo', async ({ filename, memberId, eventId, maxWidth }) => {
    let targetName = filename;
    if (!targetName && memberId) {
      const { rows } = await pool.query('SELECT name, flyer_url FROM users WHERE id = $1', [
        memberId
      ]);
      if (rows.length === 0) throw new Error('Member not found.');
      if (!rows[0].flyer_url) throw new Error(`Member ${rows[0].name} has no flyer attached.`);
      targetName = path.basename(rows[0].flyer_url);
    } else if (!targetName && eventId) {
      const { rows } = await pool.query(
        'SELECT title, flyer_url FROM special_events WHERE id = $1',
        [eventId]
      );
      if (rows.length === 0) throw new Error('Special event not found.');
      if (!rows[0].flyer_url) throw new Error(`Event "${rows[0].title}" has no flyer attached.`);
      targetName = path.basename(rows[0].flyer_url);
    }

    if (!targetName) {
      throw new Error('Provide one of: filename, memberId, or eventId.');
    }

    const photo = await loadFlyerForGemini(targetName, maxWidth ?? 800);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              filename: photo.filename,
              flyerUrl: photo.flyerUrl,
              originalMimeType: photo.originalMimeType,
              originalBytes: photo.originalBytes,
              previewWidth: photo.width,
              previewHeight: photo.height,
              previewBytes: photo.previewBytes
            },
            null,
            2
          )
        },
        {
          type: 'image',
          data: photo.base64,
          mimeType: photo.previewMimeType
        }
      ]
    };
  })
);

server.registerTool(
  'set_flyer_photo',
  {
    title: 'Upload or Link Flyer Photo',
    description:
      'Upload a new raster image (PNG/JPEG/WebP base64, verified by magic bytes) or link an existing filename in backend/flyers to a member or special event.',
    inputSchema: {
      targetType: z.enum(['member', 'event']),
      targetId: z.number().int().positive(),
      existingFilename: z.string().max(255).optional(),
      imageBase64: z.string().optional(),
      originalName: z.string().max(120).optional()
    }
  },
  withAudit(
    'set_flyer_photo',
    async ({ targetType, targetId, existingFilename, imageBase64, originalName }) => {
      assertWritable('set_flyer_photo');
      if (!imageBase64 && !existingFilename) {
        throw new Error('Provide either imageBase64 or existingFilename.');
      }

      if (targetType === 'member') {
        const exists = await pool.query('SELECT id FROM users WHERE id = $1', [targetId]);
        if (exists.rows.length === 0) throw new Error('Member not found.');
      } else {
        const exists = await pool.query('SELECT id FROM special_events WHERE id = $1', [targetId]);
        if (exists.rows.length === 0) throw new Error('Special event not found.');
      }

      let flyerUrl = '';
      let details = {};
      let savedPath = null;
      if (imageBase64) {
        const saved = await saveUploadedFlyer({
          imageBase64,
          originalName: originalName || 'flyer'
        });
        flyerUrl = saved.flyerUrl;
        details = saved;
        savedPath = resolveSafeFlyerPath(saved.filename, { mustExist: true });
      } else {
        resolveSafeFlyerPath(existingFilename, { mustExist: true, verifyImage: true });
        flyerUrl = `/flyers/${existingFilename.trim()}`;
        details = { filename: existingFilename.trim(), flyerUrl };
      }

      try {
        if (targetType === 'member') {
          const { rows } = await pool.query(
            'UPDATE users SET flyer_url = $1 WHERE id = $2 RETURNING *',
            [flyerUrl, targetId]
          );
          if (rows.length === 0) throw new Error('Member not found.');
          return jsonText({ ok: true, member: formatUserRow(rows[0]), ...details });
        }

        const { rows } = await pool.query(
          'UPDATE special_events SET flyer_url = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
          [flyerUrl, targetId]
        );
        if (rows.length === 0) throw new Error('Special event not found.');
        return jsonText({ ok: true, event: formatEventRow(rows[0]), ...details });
      } catch (err) {
        if (savedPath && fs.existsSync(savedPath)) {
          fs.unlinkSync(savedPath);
        }
        throw err;
      }
    }
  )
);

// ======================== BIRTHDAY EMAILS ========================

server.registerTool(
  'check_birthday_send',
  {
    title: 'Check Birthday Send Status & Warnings',
    description:
      'Run pre-send checks for a member: verifies if today is their birthday, whether they were already emailed today in email_logs, CC count, and flyer existence.',
    inputSchema: {
      memberId: z.number().int().positive()
    },
    annotations: { readOnlyHint: true }
  },
  withAudit('check_birthday_send', async ({ memberId }) => {
    const check = await getBirthdaySendCheck(memberId);
    if (!check) throw new Error('Member not found.');
    const { user, ...summary } = check;
    return jsonText({ ...summary, policy: getPolicy() });
  })
);

server.registerTool(
  'send_birthday_email',
  {
    title: 'Send Birthday Email (2-Step Confirmation + Policy Gate)',
    description:
      'Send a birthday email with attached flyer to the member (plus CC/BCC per Customizations). Requires AUTOREACH_MCP_ALLOW_SEND=true and two-step confirmToken.',
    inputSchema: {
      memberId: z.number().int().positive(),
      confirmToken: z.string().optional()
    }
  },
  withAudit('send_birthday_email', async ({ memberId, confirmToken }) => {
    assertSendAllowed('send_birthday_email');
    const check = await getBirthdaySendCheck(memberId);
    if (!check) throw new Error('Member not found.');
    if (!check.hasFlyer) {
      throw new Error(`No birthday flyer found on disk for ${check.name}.`);
    }

    const settings = await getSettings();
    const rendered = renderBirthdayMessage(settings, check.user);
    const fingerprint = {
      email: check.email,
      copyMode: settings.copyMode,
      copyCount: check.copyCount,
      subject: rendered.subject,
      text: rendered.text,
      flyerUrl: check.user.flyer_url || ''
    };

    if (!confirmToken) {
      const issued = issueConfirmToken('send_birthday_email', memberId, fingerprint);
      const { user, ...summary } = check;
      return jsonText({
        confirmationRequired: true,
        action: 'send_birthday_email',
        ...summary,
        ...issued,
        instruction:
          'Show warnings and recipients to the user, then re-call send_birthday_email with this confirmToken if they confirm.'
      });
    }

    if (!consumeConfirmToken(confirmToken, 'send_birthday_email', memberId, fingerprint)) {
      throw new Error('Invalid, expired, or mismatched confirmToken for send_birthday_email.');
    }

    await checkAndRecordSendRateLimit(pool);
    const { rows: allUsers } = await pool.query('SELECT * FROM users');
    const result = await sendBirthdayForUser(check.user, allUsers);
    return jsonText({ ok: true, ...result });
  })
);

// ======================== SPECIAL EVENTS ========================

server.registerTool(
  'list_events',
  {
    title: 'List Special Events',
    description: 'List all special events, optionally filtered by status.',
    inputSchema: {
      status: z.enum(['scheduled', 'paused', 'sent']).optional()
    },
    annotations: { readOnlyHint: true }
  },
  withAudit('list_events', async ({ status }) => {
    const query = status
      ? pool.query(
          'SELECT * FROM special_events WHERE status = $1 ORDER BY event_date DESC, event_time DESC, id DESC',
          [status]
        )
      : pool.query(
          'SELECT * FROM special_events ORDER BY event_date DESC, event_time DESC, id DESC'
        );
    const { rows } = await query;
    const events = rows.map(formatEventRow);
    return jsonText({ count: events.length, events });
  })
);

server.registerTool(
  'get_event',
  {
    title: 'Get Special Event',
    description: 'Get details for a single special event by id.',
    inputSchema: {
      id: z.number().int().positive()
    },
    annotations: { readOnlyHint: true }
  },
  withAudit('get_event', async ({ id }) => {
    const { rows } = await pool.query('SELECT * FROM special_events WHERE id = $1', [id]);
    if (rows.length === 0) throw new Error('Special event not found.');
    return jsonText(formatEventRow(rows[0]));
  })
);

server.registerTool(
  'create_event',
  {
    title: 'Create Special Event',
    description: 'Create a new scheduled or paused special event.',
    inputSchema: {
      title: z.string().min(1).max(200),
      subject: z.string().min(1).max(255),
      eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
      eventTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
      emailBody: z.string().min(1),
      recipientMode: z.enum(['all', 'selected', 'custom']).optional(),
      recipientEmails: z.array(z.string().email()).optional(),
      status: z.enum(['scheduled', 'paused']).optional(),
      flyerFilename: z.string().max(255).optional()
    }
  },
  withAudit(
    'create_event',
    async ({
      title,
      subject,
      eventDate,
      eventTime = '00:00',
      emailBody,
      recipientMode = 'all',
      recipientEmails = [],
      status = 'scheduled',
      flyerFilename
    }) => {
      assertWritable('create_event');
      if (!isValidIsoDate(eventDate)) {
        throw new Error('eventDate must be a valid YYYY-MM-DD calendar date.');
      }
      const emails =
        recipientMode === 'all'
          ? []
          : Array.from(new Set(recipientEmails.map((e) => e.trim().toLowerCase()).filter(Boolean)));

      if (recipientMode !== 'all' && emails.length === 0) {
        throw new Error('Provide recipientEmails when recipientMode is selected or custom.');
      }

      let flyerUrl = '';
      if (flyerFilename) {
        resolveSafeFlyerPath(flyerFilename, { mustExist: true, verifyImage: true });
        flyerUrl = `/flyers/${flyerFilename.trim()}`;
      }

      const { rows } = await pool.query(
        `INSERT INTO special_events (
           title, subject, event_date, event_time, email_body,
           flyer_url, recipient_mode, recipient_emails, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          title.trim(),
          subject.trim(),
          eventDate,
          eventTime,
          emailBody,
          flyerUrl,
          recipientMode,
          emails,
          status
        ]
      );
      return jsonText({ created: formatEventRow(rows[0]) });
    }
  )
);

server.registerTool(
  'update_event',
  {
    title: 'Update Special Event',
    description: 'Update an existing special event by id.',
    inputSchema: {
      id: z.number().int().positive(),
      title: z.string().min(1).max(200).optional(),
      subject: z.string().min(1).max(255).optional(),
      eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      eventTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
      emailBody: z.string().min(1).optional(),
      recipientMode: z.enum(['all', 'selected', 'custom']).optional(),
      recipientEmails: z.array(z.string().email()).optional(),
      status: z.enum(['scheduled', 'paused', 'sent']).optional(),
      flyerFilename: z.string().max(255).nullable().optional()
    }
  },
  withAudit(
    'update_event',
    async ({
      id,
      title,
      subject,
      eventDate,
      eventTime,
      emailBody,
      recipientMode,
      recipientEmails,
      status,
      flyerFilename
    }) => {
      assertWritable('update_event');
      if (eventDate !== undefined && !isValidIsoDate(eventDate)) {
        throw new Error('eventDate must be a valid YYYY-MM-DD calendar date.');
      }
      const existing = await pool.query('SELECT * FROM special_events WHERE id = $1', [id]);
      if (existing.rows.length === 0) throw new Error('Special event not found.');
      const cur = existing.rows[0];

      const mode = recipientMode ?? cur.recipient_mode;
      const emails =
        mode === 'all'
          ? []
          : recipientEmails !== undefined
          ? Array.from(new Set(recipientEmails.map((e) => e.trim().toLowerCase()).filter(Boolean)))
          : cur.recipient_emails;

      if (mode !== 'all' && emails.length === 0) {
        throw new Error('Provide recipientEmails when recipientMode is selected or custom.');
      }

      let nextFlyerUrl = cur.flyer_url;
      if (flyerFilename === null || flyerFilename === '') {
        nextFlyerUrl = '';
      } else if (flyerFilename !== undefined) {
        resolveSafeFlyerPath(flyerFilename, { mustExist: true, verifyImage: true });
        nextFlyerUrl = `/flyers/${flyerFilename.trim()}`;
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
          title !== undefined ? title.trim() : cur.title,
          subject !== undefined ? subject.trim() : cur.subject,
          eventDate !== undefined ? eventDate : cur.event_date,
          eventTime !== undefined ? eventTime : cur.event_time,
          emailBody !== undefined ? emailBody : cur.email_body,
          nextFlyerUrl,
          mode,
          emails,
          status !== undefined ? status : cur.status,
          id
        ]
      );
      return jsonText({ updated: formatEventRow(rows[0]) });
    }
  )
);

server.registerTool(
  'delete_event',
  {
    title: 'Delete Special Event (2-Step Confirmation)',
    description:
      'Delete a special event by id. First call without confirmToken returns a confirmation preview + single-use confirmToken; second call with confirmToken executes deletion.',
    inputSchema: {
      id: z.number().int().positive(),
      confirmToken: z.string().optional()
    },
    annotations: { destructiveHint: true }
  },
  withAudit('delete_event', async ({ id, confirmToken }) => {
    assertDeleteAllowed('delete_event');
    const existing = await pool.query('SELECT * FROM special_events WHERE id = $1', [id]);
    if (existing.rows.length === 0) throw new Error('Special event not found.');
    const target = formatEventRow(existing.rows[0]);

    if (!confirmToken) {
      const issued = issueConfirmToken('delete_event', id);
      return jsonText({
        confirmationRequired: true,
        action: 'delete_event',
        target,
        ...issued,
        instruction:
          'Confirm with the user, then re-call delete_event with this confirmToken within 120 seconds.'
      });
    }

    if (!consumeConfirmToken(confirmToken, 'delete_event', id)) {
      throw new Error('Invalid or expired confirmToken for delete_event.');
    }

    await pool.query('DELETE FROM special_events WHERE id = $1', [id]);
    return jsonText({ ok: true, deletedEventId: id, deletedTitle: target.title });
  })
);

server.registerTool(
  'check_event_send',
  {
    title: 'Check Special Event Send Status & Warnings',
    description: 'Inspect schedule warnings, recipient count, and flyer availability for a special event.',
    inputSchema: {
      eventId: z.number().int().positive()
    },
    annotations: { readOnlyHint: true }
  },
  withAudit('check_event_send', async ({ eventId }) => {
    const check = await getEventSendCheck(eventId);
    if (!check) throw new Error('Special event not found.');
    const { event, ...summary } = check;
    return jsonText({ ...summary, policy: getPolicy() });
  })
);

server.registerTool(
  'send_special_event',
  {
    title: 'Send Special Event Email (2-Step Confirmation + Policy Gate)',
    description:
      'Send a special event email now. Requires AUTOREACH_MCP_ALLOW_SEND=true and two-step confirmToken.',
    inputSchema: {
      eventId: z.number().int().positive(),
      confirmToken: z.string().optional()
    }
  },
  withAudit('send_special_event', async ({ eventId, confirmToken }) => {
    assertSendAllowed('send_special_event');
    const check = await getEventSendCheck(eventId);
    if (!check) throw new Error('Special event not found.');
    if (check.recipientCount === 0 || !check.flyerValid) {
      throw new Error(check.warnings.join(' ') || 'Cannot send event.');
    }

    const fingerprint = {
      title: check.event.title,
      subject: check.event.subject,
      emailBody: check.event.email_body,
      flyerUrl: check.event.flyer_url || '',
      recipientMode: check.event.recipient_mode,
      recipientCount: check.recipientCount,
      recipientsPreview: check.recipientsPreview
    };

    if (!confirmToken) {
      const issued = issueConfirmToken('send_special_event', eventId, fingerprint);
      const { event, ...summary } = check;
      return jsonText({
        confirmationRequired: true,
        action: 'send_special_event',
        ...summary,
        ...issued,
        instruction:
          'Show warnings and recipients to the user, then re-call send_special_event with this confirmToken if they confirm.'
      });
    }

    if (!consumeConfirmToken(confirmToken, 'send_special_event', eventId, fingerprint)) {
      throw new Error('Invalid, expired, or mismatched confirmToken for send_special_event.');
    }

    await checkAndRecordSendRateLimit(pool);
    const result = await sendSpecialEvent(check.event);
    return jsonText({ ok: true, ...result });
  })
);

// ======================== CUSTOMIZATIONS & LOGS ========================

server.registerTool(
  'get_customizations',
  {
    title: 'Get Customizations & MCP Policy',
    description: 'Read current birthday email template, CC/BCC copy mode, schedule settings, and MCP security policy.',
    inputSchema: {},
    annotations: { readOnlyHint: true }
  },
  withAudit('get_customizations', async () => {
    const settings = await getSettings();
    return jsonText({ settings, defaults: DEFAULT_SETTINGS, mcpPolicy: getPolicy() });
  })
);

server.registerTool(
  'update_customizations',
  {
    title: 'Update Customizations',
    description:
      'Update birthday email template, Bold Italic toggle, copyMode (cc/bcc/none), fromName, birthdaySendTime, or birthdayCronEnabled.',
    inputSchema: {
      birthdaySubject: z.string().min(1).max(255).optional(),
      birthdayBody: z.string().min(1).optional(),
      useBoldItalicName: z.boolean().optional(),
      copyMode: z.enum(['cc', 'bcc', 'none']).optional(),
      fromName: z.string().min(1).max(150).optional(),
      birthdaySendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
      birthdayCronEnabled: z.boolean().optional()
    }
  },
  withAudit('update_customizations', async (args) => {
    assertWritable('update_customizations');
    const updated = await updateSettings(args);
    return jsonText({
      updated,
      note: 'Template/copyMode apply immediately on next send. If birthdaySendTime changed, restart backend or save in Customizations UI to reschedule the live cron timer.'
    });
  })
);

server.registerTool(
  'get_email_logs',
  {
    title: 'Get Email Send Logs',
    description: 'Read recent birthday and special-event email delivery logs from email_logs.',
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional()
    },
    annotations: { readOnlyHint: true }
  },
  withAudit('get_email_logs', async ({ limit = 25 }) => {
    const { rows } = await pool.query(
      `SELECT l.id, l.kind, l.user_id, l.event_id, l.recipient_to, l.recipient_cc,
              l.subject, l.status, l.error_message, l.sent_date, l.sent_at,
              u.name AS user_name, e.title AS event_title
       FROM email_logs l
       LEFT JOIN users u ON u.id = l.user_id
       LEFT JOIN special_events e ON e.id = l.event_id
       ORDER BY l.sent_at DESC, l.id DESC
       LIMIT $1`,
      [limit]
    );
    return jsonText({ count: rows.length, logs: rows });
  })
);

server.registerTool(
  'get_mcp_audit_logs',
  {
    title: 'Get MCP Audit Logs',
    description: 'Read recent MCP tool execution audit trail from mcp_audit_logs.',
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional()
    },
    annotations: { readOnlyHint: true }
  },
  withAudit('get_mcp_audit_logs', async ({ limit = 25 }) => {
    const { rows } = await pool.query(
      'SELECT * FROM mcp_audit_logs ORDER BY created_at DESC, id DESC LIMIT $1',
      [limit]
    );
    return jsonText({ count: rows.length, logs: rows });
  })
);

// ======================== READ-ONLY RESOURCES ========================

server.registerResource(
  'members',
  'autoreach://members',
  {
    title: 'Batch 12A Members',
    description: 'Read-only directory of AutoReach members',
    mimeType: 'application/json'
  },
  async (uri) => {
    try {
      const { rows } = await pool.query(
        'SELECT * FROM users ORDER BY COALESCE(serial_no, 999999) ASC, id ASC'
      );
      await auditToolCall(pool, 'resource:members', { uri: uri.href }, 'ok');
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(rows.map(formatUserRow), null, 2)
          }
        ]
      };
    } catch (err) {
      await auditToolCall(pool, 'resource:members', { uri: uri.href }, 'error', err?.message);
      throw err;
    }
  }
);

server.registerResource(
  'events',
  'autoreach://events',
  {
    title: 'Special Events',
    description: 'Read-only list of scheduled and sent special events',
    mimeType: 'application/json'
  },
  async (uri) => {
    try {
      const { rows } = await pool.query(
        'SELECT * FROM special_events ORDER BY event_date DESC, event_time DESC, id DESC'
      );
      await auditToolCall(pool, 'resource:events', { uri: uri.href }, 'ok');
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(rows.map(formatEventRow), null, 2)
          }
        ]
      };
    } catch (err) {
      await auditToolCall(pool, 'resource:events', { uri: uri.href }, 'error', err?.message);
      throw err;
    }
  }
);

server.registerResource(
  'settings',
  'autoreach://settings',
  {
    title: 'Customizations',
    description: 'Current AutoReach birthday email customizations and MCP policy',
    mimeType: 'application/json'
  },
  async (uri) => {
    try {
      const settings = await getSettings();
      await auditToolCall(pool, 'resource:settings', { uri: uri.href }, 'ok');
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({ settings, mcpPolicy: getPolicy() }, null, 2)
          }
        ]
      };
    } catch (err) {
      await auditToolCall(pool, 'resource:settings', { uri: uri.href }, 'error', err?.message);
      throw err;
    }
  }
);

server.registerResource(
  'logs',
  'autoreach://logs',
  {
    title: 'Email Send Logs',
    description: 'Recent 50 email send logs',
    mimeType: 'application/json'
  },
  async (uri) => {
    try {
      const { rows } = await pool.query(
        'SELECT * FROM email_logs ORDER BY sent_at DESC, id DESC LIMIT 50'
      );
      await auditToolCall(pool, 'resource:logs', { uri: uri.href }, 'ok');
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(rows, null, 2)
          }
        ]
      };
    } catch (err) {
      await auditToolCall(pool, 'resource:logs', { uri: uri.href }, 'error', err?.message);
      throw err;
    }
  }
);

  return server;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    assertMcpAuth();
  } catch (err) {
    console.error(`[AutoReach MCP] ${err.message}`);
    process.exit(1);
  }

  const shutdown = async () => {
    await pool.end().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[AutoReach MCP] Connected via StdioServerTransport');
}
