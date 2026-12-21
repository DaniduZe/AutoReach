import crypto from 'crypto';
import express from 'express';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { pool } from '../../backend/src/config/pgdb.js';
import { verifyAdminCredentials } from '../../backend/src/controllers/auth.controller.js';
import {
  clearLoginFailures,
  loginRateLimiter,
  parseCookies,
  recordLoginFailure
} from '../../backend/src/middleware/auth.js';

const AUTH_REQUEST_TTL_MS = 5 * 60 * 1000;
const AUTH_CODE_TTL_MS = 2 * 60 * 1000;
const MAX_PENDING_ENTRIES = 500;
const CSRF_COOKIE_NAME = 'autoreach_oauth_csrf';

const GOOGLE_REDIRECT_PREFIXES = [
  'https://oauth-redirect.googleusercontent.com/r/',
  'https://oauth-redirect-sandbox.googleusercontent.com/r/',
  'https://oauth-redirect-test.googleusercontent.com/r/'
];
const GOOGLE_EXACT_REDIRECTS = new Set([
  'https://vertexaisearch.cloud.google.com/oauth-redirect'
]);

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function sha256Base64Url(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('base64url');
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ah = crypto.createHash('sha256').update(a, 'utf8').digest();
  const bh = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ah, bh);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function pruneMap(map) {
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now > v.expiresAt) map.delete(k);
  }
  while (map.size >= MAX_PENDING_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function loadOAuthConfig() {
  const rawPublicUrl = (process.env.MCP_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const clientId = (process.env.MCP_OAUTH_CLIENT_ID || '').trim();
  const clientSecret = (process.env.MCP_OAUTH_CLIENT_SECRET || '').trim();

  if (!rawPublicUrl) {
    throw new Error('MCP_PUBLIC_URL must be set (e.g. https://autoreach.duckdns.org).');
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(rawPublicUrl);
  } catch {
    throw new Error('MCP_PUBLIC_URL must be a valid URL.');
  }
  const isLoopback = ['localhost', '127.0.0.1'].includes(parsedUrl.hostname);
  if (parsedUrl.protocol !== 'https:' && !isLoopback) {
    throw new Error('MCP_PUBLIC_URL must use https:// (except localhost/127.0.0.1 for tests).');
  }
  if (parsedUrl.search || parsedUrl.hash) {
    throw new Error('MCP_PUBLIC_URL must not contain query parameters or fragments.');
  }
  if (clientId.length < 8) {
    throw new Error('MCP_OAUTH_CLIENT_ID must be at least 8 characters.');
  }
  if (clientSecret.length < 32) {
    throw new Error('MCP_OAUTH_CLIENT_SECRET must be at least 32 characters.');
  }

  const extraRedirects = new Set(
    (process.env.MCP_OAUTH_REDIRECT_URIS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const accessTtlSec = Math.max(
    300,
    parseInt(process.env.MCP_OAUTH_ACCESS_TTL_SEC || '3600', 10) || 3600
  );
  const refreshTtlSec = Math.max(
    accessTtlSec,
    parseInt(process.env.MCP_OAUTH_REFRESH_TTL_SEC || String(30 * 24 * 60 * 60), 10) ||
      30 * 24 * 60 * 60
  );

  return {
    issuer: parsedUrl.origin,
    mcpResourceUrl: `${parsedUrl.origin}/mcp`,
    resourceMetadataUrl: `${parsedUrl.origin}/.well-known/oauth-protected-resource/mcp`,
    isHttps: parsedUrl.protocol === 'https:',
    clientId,
    clientSecret,
    extraRedirects,
    accessTtlSec,
    refreshTtlSec
  };
}

function isAllowedRedirectUri(rawUri, extraRedirects) {
  if (typeof rawUri !== 'string' || !rawUri) return false;
  let parsed;
  try {
    parsed = new URL(rawUri);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.hash) return false;
  if (extraRedirects.has(rawUri)) return true;
  if (parsed.protocol !== 'https:' || parsed.port !== '') return false;
  if (GOOGLE_EXACT_REDIRECTS.has(rawUri)) return true;
  return GOOGLE_REDIRECT_PREFIXES.some((prefix) => rawUri.startsWith(prefix));
}

function extractClientCredentials(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Basic ')) {
    const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep >= 0) {
      return {
        clientId: decodeURIComponent(decoded.slice(0, sep)),
        clientSecret: decodeURIComponent(decoded.slice(sep + 1))
      };
    }
  }
  return {
    clientId: typeof req.body?.client_id === 'string' ? req.body.client_id : '',
    clientSecret: typeof req.body?.client_secret === 'string' ? req.body.client_secret : ''
  };
}

function renderAuthorizePage({ reqId, csrf, scope, error = '' }) {
  const scopeText = scope ? escapeHtml(scope) : 'autoreach:mcp';
  const errorBlock = error
    ? `<div class="err" role="alert">${escapeHtml(error)}</div>`
    : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Authorize AutoReach MCP</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#e2e8f0;font:15px/1.5 system-ui,-apple-system,sans-serif;padding:16px}
    .card{width:100%;max-width:380px;background:#1e293b;border:1px solid #334155;border-radius:14px;padding:28px;box-shadow:0 20px 50px rgba(0,0,0,.4)}
    h1{margin:0 0 8px;font-size:20px;color:#f8fafc}
    p{margin:0 0 18px;color:#94a3b8;font-size:14px}
    .scope{background:#0f172a;border:1px solid #334155;border-radius:8px;padding:10px 12px;margin-bottom:18px;font-size:13px;color:#cbd5e1}
    label{display:block;font-size:13px;margin:0 0 6px;color:#cbd5e1}
    input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:10px 12px;margin-bottom:14px;border-radius:8px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:14px}
    .actions{display:flex;gap:10px;margin-top:6px}
    button{flex:1;padding:10px 14px;border:0;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer}
    .approve{background:#2563eb;color:#fff}
    .deny{background:#334155;color:#e2e8f0}
    .err{background:#7f1d1d;color:#fecaca;border:1px solid #dc2626;border-radius:8px;padding:10px 12px;margin-bottom:14px;font-size:13px}
  </style>
</head>
<body>
  <main class="card">
    <h1>Connect AutoReach MCP</h1>
    <p>Sign in with your AutoReach admin account to allow this client to access your MCP tools.</p>
    <div class="scope">Requested scope: <strong>${scopeText}</strong></div>
    ${errorBlock}
    <form method="post" action="/oauth/authorize" autocomplete="off">
      <input type="hidden" name="req_id" value="${escapeHtml(reqId)}">
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
      <label for="username">Admin username</label>
      <input id="username" name="username" type="text" required autofocus autocomplete="username">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required autocomplete="current-password">
      <div class="actions">
        <button class="deny" type="submit" name="decision" value="deny" formnovalidate>Deny</button>
        <button class="approve" type="submit" name="decision" value="approve">Authorize</button>
      </div>
    </form>
  </main>
</body>
</html>`;
}

function redirectWithParams(res, redirectUri, params) {
  const target = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') target.searchParams.set(k, v);
  }
  return res.redirect(302, target.href);
}

async function issueTokenPair({ clientId, userId, scope, resource, config }) {
  const accessToken = crypto.randomBytes(32).toString('base64url');
  const refreshToken = crypto.randomBytes(32).toString('base64url');
  const accessExpiresAt = new Date(Date.now() + config.accessTtlSec * 1000);
  const refreshExpiresAt = new Date(Date.now() + config.refreshTtlSec * 1000);

  await pool.query(
    `INSERT INTO mcp_oauth_tokens (
       access_token_hash, refresh_token_hash, client_id, user_id, scope, resource,
       access_expires_at, refresh_expires_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      sha256Hex(accessToken),
      sha256Hex(refreshToken),
      clientId,
      userId,
      scope || '',
      resource || config.mcpResourceUrl,
      accessExpiresAt,
      refreshExpiresAt
    ]
  );

  // Opportunistically prune old expired/revoked tokens
  await pool
    .query(
      `DELETE FROM mcp_oauth_tokens
       WHERE (refresh_expires_at < NOW() - INTERVAL '1 day')
          OR (revoked_at IS NOT NULL AND revoked_at < NOW() - INTERVAL '1 day')`
    )
    .catch(() => {});

  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: config.accessTtlSec,
    refresh_token: refreshToken,
    scope: scope || 'autoreach:mcp'
  };
}

export function createOAuthModule(config) {
  // shortcut: pending auth requests and 2-min auth codes live in memory (single PM2 instance); move to Postgres/Redis if scaled out
  const pendingAuthRequests = new Map();
  const authCodes = new Map();

  const router = express.Router();
  const urlencoded = express.urlencoded({ extended: false, inflate: false });

  const oauthMetadata = {
    issuer: config.issuer,
    authorization_endpoint: `${config.issuer}/oauth/authorize`,
    token_endpoint: `${config.issuer}/oauth/token`,
    revocation_endpoint: `${config.issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
    scopes_supported: ['autoreach:mcp'],
    authorization_response_iss_parameter_supported: true
  };

  const protectedResourceMetadata = {
    resource: config.mcpResourceUrl,
    authorization_servers: [config.issuer],
    scopes_supported: ['autoreach:mcp'],
    bearer_methods_supported: ['header'],
    resource_name: 'AutoReach MCP Server'
  };

  router.get(
    [
      '/.well-known/oauth-authorization-server',
      '/.well-known/openid-configuration'
    ],
    cors(),
    (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(oauthMetadata);
    }
  );

  router.get(
    [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp'
    ],
    cors(),
    (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(protectedResourceMetadata);
    }
  );

  const authRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false
  });

  const tokenRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false
  });

  const setHtmlSecurityHeaders = (res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
    );
  };

  router.get('/oauth/authorize', authRateLimiter, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id : '';
    const redirectUri = typeof req.query.redirect_uri === 'string' ? req.query.redirect_uri : '';
    const responseType = typeof req.query.response_type === 'string' ? req.query.response_type : '';
    const codeChallenge =
      typeof req.query.code_challenge === 'string' ? req.query.code_challenge : '';
    const codeChallengeMethod =
      typeof req.query.code_challenge_method === 'string'
        ? req.query.code_challenge_method
        : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const scope = typeof req.query.scope === 'string' ? req.query.scope : 'autoreach:mcp';
    const resource = typeof req.query.resource === 'string' ? req.query.resource : '';

    if (!safeEqual(clientId, config.clientId)) {
      return res.status(400).json({ error: 'invalid_client', error_description: 'Invalid client_id.' });
    }
    if (!isAllowedRedirectUri(redirectUri, config.extraRedirects)) {
      return res.status(400).json({
        error: 'invalid_request',
        error_description: 'Unregistered or disallowed redirect_uri.'
      });
    }
    if (responseType !== 'code') {
      return redirectWithParams(res, redirectUri, {
        error: 'unsupported_response_type',
        state,
        iss: config.issuer
      });
    }
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge) || codeChallengeMethod !== 'S256') {
      return redirectWithParams(res, redirectUri, {
        error: 'invalid_request',
        error_description: 'PKCE S256 code_challenge is required.',
        state,
        iss: config.issuer
      });
    }

    pruneMap(pendingAuthRequests);
    const reqId = crypto.randomBytes(16).toString('hex');
    const csrf = crypto.randomBytes(24).toString('base64url');
    pendingAuthRequests.set(reqId, {
      clientId,
      redirectUri,
      codeChallenge,
      state,
      scope: scope.slice(0, 200),
      resource: resource.slice(0, 300),
      csrf,
      expiresAt: Date.now() + AUTH_REQUEST_TTL_MS
    });

    res.cookie(CSRF_COOKIE_NAME, csrf, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isHttps,
      path: '/oauth/authorize',
      maxAge: AUTH_REQUEST_TTL_MS
    });
    setHtmlSecurityHeaders(res);
    return res.status(200).send(renderAuthorizePage({ reqId, csrf, scope }));
  });

  router.post('/oauth/authorize', authRateLimiter, loginRateLimiter, urlencoded, async (req, res) => {
    setHtmlSecurityHeaders(res);
    const reqId = typeof req.body?.req_id === 'string' ? req.body.req_id : '';
    const csrfField = typeof req.body?.csrf === 'string' ? req.body.csrf : '';
    const decision = typeof req.body?.decision === 'string' ? req.body.decision : '';
    const cookies = parseCookies(req.headers.cookie);
    const csrfCookie = cookies[CSRF_COOKIE_NAME] || '';

    const pending = pendingAuthRequests.get(reqId);
    if (!pending || Date.now() > pending.expiresAt) {
      pendingAuthRequests.delete(reqId);
      return res.status(400).send('Authorization request expired. Please restart from Gemini.');
    }
    if (!csrfField || !csrfCookie || !safeEqual(csrfField, pending.csrf) || !safeEqual(csrfCookie, pending.csrf)) {
      return res.status(403).send('Invalid CSRF token. Please restart from Gemini.');
    }

    if (decision === 'deny') {
      pendingAuthRequests.delete(reqId);
      res.clearCookie(CSRF_COOKIE_NAME, { path: '/oauth/authorize' });
      return redirectWithParams(res, pending.redirectUri, {
        error: 'access_denied',
        state: pending.state,
        iss: config.issuer
      });
    }

    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const user = await verifyAdminCredentials(username, password);
    if (!user) {
      recordLoginFailure(req.ip);
      return res.status(401).send(
        renderAuthorizePage({
          reqId,
          csrf: pending.csrf,
          scope: pending.scope,
          error: 'Invalid admin credentials.'
        })
      );
    }

    clearLoginFailures(req.ip);
    pendingAuthRequests.delete(reqId);
    res.clearCookie(CSRF_COOKIE_NAME, { path: '/oauth/authorize' });

    pruneMap(authCodes);
    const code = crypto.randomBytes(32).toString('base64url');
    authCodes.set(code, {
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      scope: pending.scope,
      resource: pending.resource,
      userId: user.id,
      expiresAt: Date.now() + AUTH_CODE_TTL_MS
    });

    return redirectWithParams(res, pending.redirectUri, {
      code,
      state: pending.state,
      iss: config.issuer
    });
  });

  router.post('/oauth/token', cors(), tokenRateLimiter, urlencoded, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { clientId, clientSecret } = extractClientCredentials(req);
    if (!safeEqual(clientId, config.clientId) || !safeEqual(clientSecret, config.clientSecret)) {
      return res.status(401).json({
        error: 'invalid_client',
        error_description: 'Client authentication failed.'
      });
    }

    const grantType = typeof req.body?.grant_type === 'string' ? req.body.grant_type : '';

    try {
      if (grantType === 'authorization_code') {
        const code = typeof req.body?.code === 'string' ? req.body.code : '';
        const codeVerifier = typeof req.body?.code_verifier === 'string' ? req.body.code_verifier : '';
        const redirectUri = typeof req.body?.redirect_uri === 'string' ? req.body.redirect_uri : '';

        const entry = authCodes.get(code);
        authCodes.delete(code);

        if (!entry || Date.now() > entry.expiresAt) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid or expired authorization code.' });
        }
        if (!safeEqual(entry.clientId, clientId)) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'Client mismatch.' });
        }
        if (redirectUri && entry.redirectUri !== redirectUri) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'redirect_uri mismatch.' });
        }
        if (!codeVerifier || !safeEqual(sha256Base64Url(codeVerifier), entry.codeChallenge)) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid PKCE code_verifier.' });
        }

        const tokens = await issueTokenPair({
          clientId,
          userId: entry.userId,
          scope: entry.scope,
          resource: entry.resource || config.mcpResourceUrl,
          config
        });
        return res.status(200).json(tokens);
      }

      if (grantType === 'refresh_token') {
        const refreshToken = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token : '';
        if (!refreshToken) {
          return res.status(400).json({ error: 'invalid_request', error_description: 'refresh_token is required.' });
        }

        const rotated = await pool.query(
          `UPDATE mcp_oauth_tokens
           SET revoked_at = NOW()
           WHERE refresh_token_hash = $1
             AND client_id = $2
             AND revoked_at IS NULL
             AND refresh_expires_at > NOW()
           RETURNING user_id, scope, resource`,
          [sha256Hex(refreshToken), clientId]
        );
        if (rotated.rowCount === 0) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid or expired refresh token.' });
        }

        const row = rotated.rows[0];
        const tokens = await issueTokenPair({
          clientId,
          userId: row.user_id,
          scope: row.scope,
          resource: row.resource || config.mcpResourceUrl,
          config
        });
        return res.status(200).json(tokens);
      }

      return res.status(400).json({
        error: 'unsupported_grant_type',
        error_description: 'Only authorization_code and refresh_token are supported.'
      });
    } catch (err) {
      console.error('[AutoReach MCP OAuth] Token error:', err.message);
      return res.status(500).json({ error: 'server_error', error_description: 'Token issuance failed.' });
    }
  });

  router.post('/oauth/revoke', cors(), tokenRateLimiter, urlencoded, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { clientId, clientSecret } = extractClientCredentials(req);
    if (!safeEqual(clientId, config.clientId) || !safeEqual(clientSecret, config.clientSecret)) {
      return res.status(401).json({ error: 'invalid_client' });
    }

    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    if (token) {
      const tokenHash = sha256Hex(token);
      await pool
        .query(
          `UPDATE mcp_oauth_tokens
           SET revoked_at = NOW()
           WHERE client_id = $1
             AND revoked_at IS NULL
             AND (access_token_hash = $2 OR refresh_token_hash = $2)`,
          [clientId, tokenHash]
        )
        .catch(() => {});
    }
    return res.status(200).json({});
  });

  const requireBearerAuth = async (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const send401 = (errCode, description) => {
      res.setHeader(
        'WWW-Authenticate',
        `Bearer realm="autoreach-mcp", error="${errCode}", error_description="${description}", resource_metadata="${config.resourceMetadataUrl}"`
      );
      return res.status(401).json({ error: errCode, error_description: description });
    };

    if (!authHeader.startsWith('Bearer ')) {
      return send401('invalid_token', 'Bearer token required');
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      return send401('invalid_token', 'Bearer token required');
    }

    try {
      const { rows } = await pool.query(
        `SELECT t.client_id, t.user_id, t.scope, t.resource, t.access_expires_at, u.username
         FROM mcp_oauth_tokens t
         JOIN auth_users u ON u.id = t.user_id
         WHERE t.access_token_hash = $1
           AND t.revoked_at IS NULL
           AND t.access_expires_at > NOW()
           AND u.role = 'admin'
         LIMIT 1`,
        [sha256Hex(token)]
      );
      if (rows.length === 0) {
        return send401('invalid_token', 'Token is invalid or expired');
      }
      const row = rows[0];
      req.auth = {
        token,
        clientId: row.client_id,
        scopes: row.scope ? row.scope.split(/\s+/).filter(Boolean) : [],
        expiresAt: Math.floor(new Date(row.access_expires_at).getTime() / 1000),
        resource: row.resource ? new URL(row.resource) : undefined,
        extra: { userId: row.user_id, username: row.username }
      };
      return next();
    } catch (err) {
      console.error('[AutoReach MCP OAuth] Auth check error:', err.message);
      return res.status(500).json({ error: 'server_error' });
    }
  };

  return { router, requireBearerAuth };
}
