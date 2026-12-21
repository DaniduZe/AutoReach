import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool } from '../config/pgdb.js';
import {
  SESSION_COOKIE_NAME,
  clearLoginFailures,
  extractToken,
  recordLoginFailure
} from '../middleware/auth.js';

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DUMMY_HASH = bcrypt.hashSync('autoreach-dummy-timing-guard', 12);

function parseDurationMs(raw, fallbackMs = DEFAULT_SESSION_TTL_MS) {
  const str = String(raw || '').trim();
  if (!str) return fallbackMs;
  if (/^\d+$/.test(str)) return Number(str) * 1000;
  const match = str.match(/^(\d+)([dhms])$/i);
  if (!match) return fallbackMs;
  const n = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  return n * multipliers[unit];
}

function getSessionTtlMs() {
  return parseDurationMs(process.env.JWT_EXPIRES_IN, DEFAULT_SESSION_TTL_MS);
}

function isCookieSecure() {
  if (process.env.COOKIE_SECURE !== undefined) {
    return process.env.COOKIE_SECURE === 'true';
  }
  return process.env.NODE_ENV === 'production';
}

function cookieOptions(ttlMs) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: isCookieSecure(),
    path: '/',
    maxAge: ttlMs
  };
}

const signToken = (user, sid, ttlMs) =>
  jwt.sign(
    { sid, id: user.id, username: user.username, role: user.role },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: Math.max(1, Math.floor(ttlMs / 1000)) }
  );

export async function verifyAdminCredentials(username, password) {
  const cleanUser = typeof username === 'string' ? username.trim() : '';
  const cleanPass = typeof password === 'string' ? password : '';
  if (!cleanUser || !cleanPass) return null;

  const result = await pool.query(
    'SELECT id, username, email, password_hash, role FROM auth_users WHERE username = $1',
    [cleanUser]
  );
  if (result.rows.length === 0) {
    await bcrypt.compare(cleanPass, DUMMY_HASH);
    return null;
  }

  const user = result.rows[0];
  const valid = await bcrypt.compare(cleanPass, user.password_hash);
  if (!valid || user.role !== 'admin') return null;

  return { id: user.id, username: user.username, email: user.email, role: user.role };
}

export async function login(req, res) {
  try {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!username || !password) {
      return res.status(400).json({ message: 'Username and password are required.' });
    }

    const result = await pool.query(
      'SELECT id, username, email, password_hash, role FROM auth_users WHERE username = $1',
      [username]
    );
    if (result.rows.length === 0) {
      await bcrypt.compare(password, DUMMY_HASH);
      recordLoginFailure(req.ip);
      return res.status(401).json({ message: 'Invalid username or password.' });
    }

    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      recordLoginFailure(req.ip);
      return res.status(401).json({ message: 'Invalid username or password.' });
    }

    clearLoginFailures(req.ip);

    const ttlMs = getSessionTtlMs();
    const sid = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + ttlMs);
    const ipAddress = String(req.ip || '').slice(0, 64);
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 500);

    await pool.query(
      `INSERT INTO user_sessions (id, user_id, expires_at, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5)`,
      [sid, user.id, expiresAt, ipAddress, userAgent]
    );

    // Opportunistically prune old expired sessions
    await pool.query("DELETE FROM user_sessions WHERE expires_at < NOW() - INTERVAL '1 day'");

    const token = signToken(user, sid, ttlMs);
    res.cookie(SESSION_COOKIE_NAME, token, cookieOptions(ttlMs));
    res.json({
      user: { id: user.id, username: user.username, email: user.email, role: user.role }
    });
  } catch (err) {
    console.error('Login error:', err.message);
    res.status(500).json({ message: 'Server error during login.' });
  }
}

export async function me(req, res) {
  res.json({
    user: {
      id: req.user.id,
      username: req.user.username,
      email: req.user.email,
      role: req.user.role
    }
  });
}

export async function logout(req, res) {
  try {
    const token = extractToken(req);
    if (token) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        if (decoded?.sid) {
          await pool.query(
            'UPDATE user_sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL',
            [decoded.sid]
          );
        }
      } catch {
        // Invalid or expired token still clears cookie below
      }
    }
  } catch (err) {
    console.error('Logout error:', err.message);
  }

  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isCookieSecure(),
    path: '/'
  });
  res.json({ ok: true });
}
