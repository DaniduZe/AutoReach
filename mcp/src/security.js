import crypto from 'crypto';

const CONFIRM_TTL_MS = 120 * 1000;
const SEND_WINDOW_MS = 60 * 60 * 1000;
const MAX_PENDING_CONFIRMATIONS = 200;

const pendingConfirmations = new Map();
const sendTimestamps = [];

function parseBoolEnv(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).trim().toLowerCase());
}

export function getPolicy() {
  const maxParsed = parseInt(process.env.AUTOREACH_MCP_MAX_SENDS_PER_HOUR || '5', 10);
  return {
    readOnly: parseBoolEnv('AUTOREACH_MCP_READ_ONLY', false),
    allowSend: parseBoolEnv('AUTOREACH_MCP_ALLOW_SEND', false),
    allowDelete: parseBoolEnv('AUTOREACH_MCP_ALLOW_DELETE', false),
    maxSendsPerHour: Number.isFinite(maxParsed) && maxParsed > 0 ? maxParsed : 5
  };
}

export function assertMcpAuth() {
  const expected = (process.env.MCP_API_KEY || '').trim();
  const provided = (process.env.AUTOREACH_MCP_TOKEN || '').trim();

  if (expected.length < 32) {
    throw new Error('Server misconfigured: MCP_API_KEY must be set (>= 32 chars) in backend/.env.');
  }
  if (!provided) {
    throw new Error('Unauthorized: AUTOREACH_MCP_TOKEN environment variable is required.');
  }

  const a = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const b = crypto.createHash('sha256').update(provided, 'utf8').digest();
  if (!crypto.timingSafeEqual(a, b)) {
    throw new Error('Unauthorized: AUTOREACH_MCP_TOKEN does not match MCP_API_KEY.');
  }
}

export function assertWritable(actionName) {
  const policy = getPolicy();
  if (policy.readOnly) {
    throw new Error(
      `Action "${actionName}" blocked: AUTOREACH_MCP_READ_ONLY is enabled.`
    );
  }
}

export function assertDeleteAllowed(actionName) {
  assertWritable(actionName);
  const policy = getPolicy();
  if (!policy.allowDelete) {
    throw new Error(
      `Action "${actionName}" blocked: AUTOREACH_MCP_ALLOW_DELETE is set to false.`
    );
  }
}

export function assertSendAllowed(actionName) {
  assertWritable(actionName);
  const policy = getPolicy();
  if (!policy.allowSend) {
    throw new Error(
      `Action "${actionName}" blocked: Email sending via MCP is disabled (AUTOREACH_MCP_ALLOW_SEND=false). Set AUTOREACH_MCP_ALLOW_SEND="true" in mcp_config.json env only when ready for live SMTP sends.`
    );
  }
}

export async function checkAndRecordSendRateLimit(pool) {
  const { maxSendsPerHour } = getPolicy();
  const now = Date.now();
  while (sendTimestamps.length > 0 && now - sendTimestamps[0] > SEND_WINDOW_MS) {
    sendTimestamps.shift();
  }

  let dbCount = 0;
  if (pool) {
    try {
      const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS cnt
         FROM mcp_audit_logs
         WHERE tool_name IN ('send_birthday_email', 'send_special_event')
           AND status = 'ok'
           AND args_summary LIKE '%"confirmToken":"<provided>"%'
           AND created_at > NOW() - INTERVAL '1 hour'`
      );
      dbCount = rows[0]?.cnt || 0;
    } catch {
      // Fall back to in-memory window if audit table is unreachable
    }
  }

  if (Math.max(dbCount, sendTimestamps.length) >= maxSendsPerHour) {
    throw new Error(
      `Rate limit exceeded: at most ${maxSendsPerHour} MCP email sends per hour are allowed.`
    );
  }
  sendTimestamps.push(now);
}

function digestFingerprint(fingerprint) {
  if (fingerprint === null || fingerprint === undefined) return null;
  return crypto.createHash('sha256').update(JSON.stringify(fingerprint), 'utf8').digest('hex');
}

export function issueConfirmToken(action, targetId, fingerprint = null) {
  const now = Date.now();
  for (const [k, v] of pendingConfirmations.entries()) {
    if (now > v.expiresAt) pendingConfirmations.delete(k);
  }
  while (pendingConfirmations.size >= MAX_PENDING_CONFIRMATIONS) {
    const oldestKey = pendingConfirmations.keys().next().value;
    if (oldestKey === undefined) break;
    pendingConfirmations.delete(oldestKey);
  }
  const token = crypto.randomBytes(16).toString('hex');
  pendingConfirmations.set(token, {
    action,
    targetId: String(targetId),
    digest: digestFingerprint(fingerprint),
    expiresAt: now + CONFIRM_TTL_MS
  });
  return {
    confirmToken: token,
    expiresInSeconds: CONFIRM_TTL_MS / 1000
  };
}

export function consumeConfirmToken(token, action, targetId, fingerprint = null) {
  if (!token || typeof token !== 'string') return false;
  const entry = pendingConfirmations.get(token);
  if (!entry) return false;
  pendingConfirmations.delete(token);

  if (Date.now() > entry.expiresAt) return false;
  if (entry.action !== action || entry.targetId !== String(targetId)) return false;
  if (entry.digest !== null && entry.digest !== digestFingerprint(fingerprint)) return false;
  return true;
}

export function summarizeArgsSafe(args) {
  if (!args || typeof args !== 'object') return '';
  const sanitized = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === 'imageBase64') {
      sanitized[k] = `<base64:${typeof v === 'string' ? v.length : 0} chars>`;
    } else if (k === 'confirmToken') {
      sanitized[k] = v ? '<provided>' : undefined;
    } else if (typeof v === 'string' && v.length > 160) {
      sanitized[k] = v.slice(0, 160) + '…';
    } else {
      sanitized[k] = v;
    }
  }
  return JSON.stringify(sanitized).slice(0, 1000);
}

export async function auditToolCall(pool, toolName, args, status, errorMessage = '') {
  try {
    await pool.query(
      `INSERT INTO mcp_audit_logs (tool_name, args_summary, status, error_message)
       VALUES ($1, $2, $3, $4)`,
      [toolName, summarizeArgsSafe(args), status, String(errorMessage || '').slice(0, 500)]
    );
  } catch (err) {
    console.error('[AutoReach MCP] Failed to write audit log:', err.message);
  }
}
