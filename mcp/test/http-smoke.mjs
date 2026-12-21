import assert from 'assert';
import crypto from 'crypto';
import path from 'path';
import dotenv from 'dotenv';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { pool } from '../../backend/src/config/pgdb.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mcpRoot = path.resolve(__dirname, '..');
const httpEntry = path.join(mcpRoot, 'src', 'http.js');

dotenv.config({ path: path.resolve(mcpRoot, '..', 'backend', '.env') });

const PORT = 5059;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CLIENT_ID = 'smoke-gemini-client';
const CLIENT_SECRET = crypto.randomBytes(24).toString('hex');
const REDIRECT_URI = 'https://oauth-redirect.googleusercontent.com/r/smoke-test';
const TEST_ADMIN_USER = `mcp_oauth_smoke_${Date.now()}`;
const TEST_ADMIN_PASS = crypto.randomBytes(16).toString('hex');

async function waitForHealth(timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/mcp/health`);
      if (res.ok) return;
    } catch {
      // still starting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('HTTP MCP server failed to start within timeout');
}

function makePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function extractHidden(html, name) {
  const re = new RegExp(`name="${name}" value="([^"]+)"`);
  const match = html.match(re);
  assert(match, `Missing hidden form field ${name}`);
  return match[1];
}

async function run() {
  // Ensure test admin exists in auth_users (cleaned up in finally)
  const hash = await bcrypt.hash(TEST_ADMIN_PASS, 4);
  const { rows: adminRows } = await pool.query(
    `INSERT INTO auth_users (username, email, password_hash, role)
     VALUES ($1, $2, $3, 'admin') RETURNING id`,
    [TEST_ADMIN_USER, `${TEST_ADMIN_USER}@example.com`, hash]
  );
  const adminId = adminRows[0].id;

  const child = spawn('node', [httpEntry], {
    cwd: mcpRoot,
    env: {
      ...process.env,
      MCP_PUBLIC_URL: BASE_URL,
      MCP_HTTP_HOST: '127.0.0.1',
      MCP_HTTP_PORT: String(PORT),
      MCP_OAUTH_CLIENT_ID: CLIENT_ID,
      MCP_OAUTH_CLIENT_SECRET: CLIENT_SECRET,
      AUTOREACH_MCP_READ_ONLY: 'true',
      AUTOREACH_MCP_ALLOW_SEND: 'false',
      AUTOREACH_MCP_ALLOW_DELETE: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += d.toString();
  });

  try {
    await waitForHealth();
    console.log('✅ HTTP Test 1 passed: Streamable HTTP server started and passed /mcp/health');

    // 2. OAuth metadata discovery
    const asMetaRes = await fetch(`${BASE_URL}/.well-known/oauth-authorization-server`);
    assert.strictEqual(asMetaRes.status, 200);
    const asMeta = await asMetaRes.json();
    assert.strictEqual(asMeta.issuer, BASE_URL);
    assert.strictEqual(asMeta.authorization_response_iss_parameter_supported, true);
    assert(asMeta.code_challenge_methods_supported.includes('S256'));

    const prmRes = await fetch(`${BASE_URL}/.well-known/oauth-protected-resource/mcp`);
    assert.strictEqual(prmRes.status, 200);
    const prm = await prmRes.json();
    assert.strictEqual(prm.resource, `${BASE_URL}/mcp`);
    console.log('✅ HTTP Test 2 passed: OAuth & Protected Resource metadata discovered');

    // 3. Unauthenticated /mcp must return 401 with WWW-Authenticate resource_metadata
    const unauthRes = await fetch(`${BASE_URL}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    });
    assert.strictEqual(unauthRes.status, 401);
    const wwwAuth = unauthRes.headers.get('www-authenticate') || '';
    assert(wwwAuth.includes('resource_metadata='), `Expected resource_metadata in ${wwwAuth}`);
    console.log('✅ HTTP Test 3 passed: Unauthenticated /mcp rejected with 401 + resource_metadata');

    // 4. Disallowed redirect_uri rejected with 400
    const pkce = makePkce();
    const evilParams = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: 'https://evil.example.com/steal',
      response_type: 'code',
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      state: 'xyz'
    });
    const evilRes = await fetch(`${BASE_URL}/oauth/authorize?${evilParams}`, { redirect: 'manual' });
    assert.strictEqual(evilRes.status, 400);
    console.log('✅ HTTP Test 4 passed: Disallowed redirect_uri rejected');

    // 5. Full OAuth 2.1 + PKCE S256 authorize flow
    const authParams = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      state: 'test-state-123',
      scope: 'autoreach:mcp'
    });
    const formRes = await fetch(`${BASE_URL}/oauth/authorize?${authParams}`);
    assert.strictEqual(formRes.status, 200);
    const setCookie = formRes.headers.get('set-cookie') || '';
    const csrfCookie = setCookie.split(';')[0];
    const html = await formRes.text();
    const reqId = extractHidden(html, 'req_id');
    const csrf = extractHidden(html, 'csrf');

    // Wrong password rejected with 401
    const badLoginRes = await fetch(`${BASE_URL}/oauth/authorize`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: csrfCookie
      },
      body: new URLSearchParams({
        req_id: reqId,
        csrf,
        username: TEST_ADMIN_USER,
        password: 'wrong-password',
        decision: 'approve'
      }),
      redirect: 'manual'
    });
    assert.strictEqual(badLoginRes.status, 401);

    // Correct password redirects with code, state, and iss
    const goodLoginRes = await fetch(`${BASE_URL}/oauth/authorize`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: csrfCookie
      },
      body: new URLSearchParams({
        req_id: reqId,
        csrf,
        username: TEST_ADMIN_USER,
        password: TEST_ADMIN_PASS,
        decision: 'approve'
      }),
      redirect: 'manual'
    });
    assert.strictEqual(goodLoginRes.status, 302);
    const loc = new URL(goodLoginRes.headers.get('location'));
    assert.strictEqual(loc.origin + loc.pathname, REDIRECT_URI);
    assert.strictEqual(loc.searchParams.get('state'), 'test-state-123');
    assert.strictEqual(loc.searchParams.get('iss'), BASE_URL);
    const authCode = loc.searchParams.get('code');
    assert(authCode, 'Expected authorization code in redirect');
    console.log('✅ HTTP Test 5 passed: OAuth consent rejected bad password and issued code + iss');

    // 6. Token exchange with PKCE verification (bad verifier fails, good verifier succeeds)
    const badTokenRes = await fetch(`${BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        code: authCode,
        code_verifier: 'wrong-verifier',
        redirect_uri: REDIRECT_URI
      })
    });
    assert.strictEqual(badTokenRes.status, 400);

    // Re-authorize since code is single-use
    const formRes2 = await fetch(`${BASE_URL}/oauth/authorize?${authParams}`);
    const csrfCookie2 = (formRes2.headers.get('set-cookie') || '').split(';')[0];
    const html2 = await formRes2.text();
    const loginRes2 = await fetch(`${BASE_URL}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrfCookie2 },
      body: new URLSearchParams({
        req_id: extractHidden(html2, 'req_id'),
        csrf: extractHidden(html2, 'csrf'),
        username: TEST_ADMIN_USER,
        password: TEST_ADMIN_PASS,
        decision: 'approve'
      }),
      redirect: 'manual'
    });
    const authCode2 = new URL(loginRes2.headers.get('location')).searchParams.get('code');

    const tokenRes = await fetch(`${BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode2,
        code_verifier: pkce.verifier,
        redirect_uri: REDIRECT_URI
      })
    });
    assert.strictEqual(tokenRes.status, 200);
    const tokens = await tokenRes.json();
    assert(tokens.access_token && tokens.refresh_token);
    console.log('✅ HTTP Test 6 passed: PKCE S256 token exchange & Basic client auth worked');

    // 7. Authenticated Streamable HTTP MCP client connects & calls tool
    const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/mcp`), {
      requestInit: {
        headers: {
          authorization: `Bearer ${tokens.access_token}`
        }
      }
    });
    const client = new Client({ name: 'autoreach-http-smoke', version: '2.0.0' });
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert(tools.length >= 21, `Expected >= 21 tools, got ${tools.length}`);
    const customRes = await client.callTool({ name: 'get_customizations', arguments: {} });
    assert(!customRes.isError);
    const custom = JSON.parse(customRes.content.find((c) => c.type === 'text').text);
    assert.strictEqual(custom.mcpPolicy.readOnly, true);
    assert.strictEqual(custom.mcpPolicy.allowSend, false);
    await client.close();
    console.log(`✅ HTTP Test 7 passed: Streamable HTTP client listed ${tools.length} tools & read settings`);

    // 8. Refresh token rotation
    const refreshRes = await fetch(`${BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        refresh_token: tokens.refresh_token
      })
    });
    assert.strictEqual(refreshRes.status, 200);
    const rotated = await refreshRes.json();
    assert(rotated.access_token && rotated.refresh_token !== tokens.refresh_token);

    const replayRes = await fetch(`${BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        refresh_token: tokens.refresh_token
      })
    });
    assert.strictEqual(replayRes.status, 400);
    console.log('✅ HTTP Test 8 passed: Refresh token rotation prevented replay');

    // 9. Revocation invalidates access token
    const revokeRes = await fetch(`${BASE_URL}/oauth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        token: rotated.access_token
      })
    });
    assert.strictEqual(revokeRes.status, 200);

    const afterRevoke = await fetch(`${BASE_URL}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rotated.access_token}`
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    });
    assert.strictEqual(afterRevoke.status, 401);
    console.log('✅ HTTP Test 9 passed: Token revocation immediately blocked /mcp');
  } finally {
    child.kill('SIGTERM');
    await pool.query('DELETE FROM mcp_oauth_tokens WHERE user_id = $1', [adminId]).catch(() => {});
    await pool.query('DELETE FROM auth_users WHERE id = $1', [adminId]).catch(() => {});
    await pool.end().catch(() => {});
  }

  if (stderr.includes('Error:')) {
    console.warn('Server stderr:', stderr);
  }
}

run().catch((err) => {
  console.error('❌ HTTP smoke test failed:', err);
  process.exit(1);
});
