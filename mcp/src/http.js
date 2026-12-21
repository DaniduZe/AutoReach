import './env.js';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { pool } from '../../backend/src/config/pgdb.js';
import { createMcpServer } from './index.js';
import { createOAuthModule, loadOAuthConfig } from './oauth.js';

let config;
try {
  config = loadOAuthConfig();
} catch (err) {
  console.error(`[AutoReach MCP HTTP] ${err.message}`);
  process.exit(1);
}

const host = (process.env.MCP_HTTP_HOST || '127.0.0.1').trim() || '127.0.0.1';
const port = parseInt(process.env.MCP_HTTP_PORT || '5050', 10) || 5050;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', parseInt(process.env.TRUST_PROXY || '1', 10) || 1);

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.get('/mcp/health', (_req, res) => {
  res.json({ ok: true, mode: 'streamable-http' });
});

const oauth = createOAuthModule(config);
app.use(oauth.router);

const jsonParser = express.json({ limit: '20mb' });

app.post('/mcp', oauth.requireBearerAuth, jsonParser, async (req, res) => {
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined
  });

  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('[AutoReach MCP HTTP] Request error:', err.message);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null
      });
    }
  }
});

const methodNotAllowed = (_req, res) => {
  res.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed in stateless Streamable HTTP mode.' },
    id: null
  });
};

app.get('/mcp', oauth.requireBearerAuth, methodNotAllowed);
app.delete('/mcp', oauth.requireBearerAuth, methodNotAllowed);

const httpServer = app.listen(port, host, () => {
  console.log(`[AutoReach MCP HTTP] Listening on http://${host}:${port}/mcp (public: ${config.mcpResourceUrl})`);
});

const shutdown = async () => {
  httpServer.close(() => {});
  await pool.end().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
