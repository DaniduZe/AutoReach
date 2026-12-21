import jwt from 'jsonwebtoken';
import { pool } from '../config/pgdb.js';

export const SESSION_COOKIE_NAME = 'autoreach_session';

export function parseCookies(cookieHeader = '') {
  const cookies = Object.create(null);
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function extractToken(req) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies[SESSION_COOKIE_NAME];
  if (!token) {
    const authHeader = req.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    }
  }
  return token || '';
}

// shortcut: in-memory failed-login map assumes single Node instance; replace with Redis if horizontally scaled
const loginAttempts = new Map();
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 10;
const MAX_TRACKED_IPS = 5000;

export function loginRateLimiter(req, res, next) {
  const key = req.ip || req.socket?.remoteAddress || 'unknown';
  const entry = loginAttempts.get(key);
  if (!entry) return next();

  const now = Date.now();
  if (now - entry.firstAttemptAt > RATE_WINDOW_MS) {
    loginAttempts.delete(key);
    return next();
  }

  if (entry.count >= MAX_FAILED_ATTEMPTS) {
    const retryAfterSec = Math.ceil((RATE_WINDOW_MS - (now - entry.firstAttemptAt)) / 1000);
    res.set('Retry-After', String(Math.max(1, retryAfterSec)));
    return res.status(429).json({
      message: 'Too many failed login attempts. Please wait 15 minutes before trying again.'
    });
  }

  return next();
}

export function recordLoginFailure(ip) {
  const key = ip || 'unknown';
  const now = Date.now();
  if (loginAttempts.size > 1000) {
    for (const [k, v] of loginAttempts.entries()) {
      if (now - v.firstAttemptAt > RATE_WINDOW_MS) loginAttempts.delete(k);
    }
  }
  if (!loginAttempts.has(key) && loginAttempts.size >= MAX_TRACKED_IPS) {
    const oldestKey = loginAttempts.keys().next().value;
    if (oldestKey !== undefined) loginAttempts.delete(oldestKey);
  }
  const entry = loginAttempts.get(key);
  if (!entry || now - entry.firstAttemptAt > RATE_WINDOW_MS) {
    loginAttempts.set(key, { count: 1, firstAttemptAt: now });
  } else {
    entry.count += 1;
  }
}

export function clearLoginFailures(ip) {
  loginAttempts.delete(ip || 'unknown');
}

/**
 * Verify JWT from HttpOnly cookie (or Bearer fallback) and confirm active session in PostgreSQL.
 */
export async function verifyToken(req, res, next) {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({ message: 'Authentication required. Please sign in.' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ message: 'Invalid or expired session.' });
  }

  if (!decoded?.sid || !decoded?.id) {
    return res.status(401).json({ message: 'Invalid session token.' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT s.id AS sid, u.id, u.username, u.email, u.role
       FROM user_sessions s
       JOIN auth_users u ON u.id = s.user_id
       WHERE s.id = $1
         AND s.user_id = $2
         AND s.revoked_at IS NULL
         AND s.expires_at > NOW()
       LIMIT 1`,
      [decoded.sid, decoded.id]
    );

    if (rows.length === 0) {
      return res.status(401).json({ message: 'Session expired or revoked. Please sign in again.' });
    }

    req.user = rows[0];
    return next();
  } catch (err) {
    console.error('Session lookup error:', err?.message || err);
    return res.status(503).json({ message: 'Authentication service temporarily unavailable.' });
  }
}

/**
 * Allow only admins (role === 'admin')
 */
export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ message: 'Forbidden: Admin access required.' });
  }
  next();
}
