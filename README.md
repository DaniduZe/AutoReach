# AutoReach v2.0

Automated birthday wishes, special event campaigns, flyer management, and delivery tracking built with React, Express, PostgreSQL, and a security-hardened MCP server.

## What's New in v2.0

- **PostgreSQL 16 Migration:** Replaced MongoDB with relational PostgreSQL tables (`auth_users`, `user_sessions`, `users`, `special_events`, `settings`, `email_logs`, `mcp_audit_logs`) using `TIMESTAMPTZ` columns and safe `DATE` parsing.
- **Hardened Authentication & Sessions:** Server-backed, revocable `HttpOnly` JWT sessions stored in PostgreSQL, bcrypt (12 rounds), timing-safe login guard, IP-based login rate limiting, Origin/Referer mutation checks, and security headers.
- **Special Events Scheduler:** Schedule one-off campaigns with custom subjects, bodies, flyers, and targeted or broadcast recipients using `node-cron`.
- **Customizations Studio:** Configure birthday templates, bold/italic formatting, CC/BCC mode, sender display name, and send schedule from the dashboard.
- **Security-Hardened MCP Server (`mcp/`):** Local Stdio MCP server with fail-closed token auth, capability flags, 2-step confirmation tokens, strict flyer path containment, magic-byte validation, and PostgreSQL audit logging (see [mcp/README.md](mcp/README.md)).
- **Automated CI/CD:** GitHub Actions workflow with secret/PII leak checks, build & `npm audit` gates, ephemeral Postgres integration smoke tests, and SSH deployment over pinned host keys.

## Architecture

```text
Browser ──► Nginx (:80/:443)
              ├── /            ──► React/Vite SPA static build (/var/www/autoreach)
              ├── /api/        ──► Express API (127.0.0.1:5000, managed by PM2)
              └── /flyers/     ──► Authenticated flyer static files (/opt/autoreach/shared/flyers)
                                       │
                                       ├── PostgreSQL 16 (localhost:5432, least-privilege role)
                                       └── SMTP provider (node-cron birthday & event jobs)
```

## Local Development

### Prerequisites
- Node.js 22 LTS
- PostgreSQL 16+
- SMTP credentials (optional for local UI development)

### Setup

1. Copy `.env.example` to `backend/.env` and fill in your local PostgreSQL, JWT, MCP, and SMTP values:
   ```bash
   cp .env.example backend/.env
   ```
2. Install dependencies and initialize the database:
   ```bash
   cd backend
   npm ci
   npm run init-db
   npm run dev
   ```
3. In a second terminal, start the frontend:
   ```bash
   cd frontend
   npm ci
   npm run dev
   ```
4. *(Optional)* Run the MCP smoke test suite:
   ```bash
   cd mcp
   npm ci
   npm test
   ```

## Environment Variables

See [.env.example](.env.example) for the full template:

| Variable | Description |
|---|---|
| `NODE_ENV` | `development` or `production` |
| `HOST` / `PORT` | Express bind host (`127.0.0.1` in production) and port (`5000`) |
| `TRUST_PROXY` | Set to `1` when running behind Nginx |
| `COOKIE_SECURE` | `true` for HTTPS; `false` only for temporary plain-HTTP deployments |
| `FRONTEND_URL` | Exact allowed origin for CORS and CSRF Origin checks |
| `PG_HOST` / `PG_PORT` / `PG_USER` / `PG_PASSWORD` / `PG_DATABASE` | PostgreSQL connection details |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | 32+ char secret (64 hex chars recommended) and session TTL |
| `MCP_API_KEY` | 32+ char shared token for the local Stdio MCP server |
| `ADMIN_USERNAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Initial admin seed (required >= 12 chars in production when no admin exists) |
| `EMAIL_HOST` / `EMAIL_PORT` / `EMAIL_USER` / `EMAIL_PASS` / `FROM_NAME` / `FROM_EMAIL` | SMTP settings |
| `TIMEZONE` | Scheduler timezone (default `Asia/Colombo`) |

## Security Notes (Public Repository)

- **No secrets or personal media in Git:** `.env*`, private keys, spreadsheets (`*.xlsx`/`*.csv`), and member flyers (`backend/flyers/*`) are gitignored and checked in CI.
- **No default admin password in production:** `npm run init-db` refuses to create a missing admin account when `NODE_ENV=production` unless `ADMIN_PASSWORD` is at least 12 characters.
- **Database & API isolation:** Express binds to `127.0.0.1` and PostgreSQL listens on `localhost` only; Nginx exposes port 80 (or 443 with TLS).
- **Persistent flyers:** Production uploads live in `/opt/autoreach/shared/flyers` and are symlinked into the app directory so deploys never overwrite them.
- **HTTPS note:** If deploying on a raw HTTP IP initially, set `COOKIE_SECURE=false` so browsers accept session cookies; switch to `COOKIE_SECURE=true` as soon as you attach a domain and TLS certificate.

## CI/CD & GitHub Secrets

Every push or pull request to `main` runs `.github/workflows/deploy.yml`:
1. **`ci` job:** Leak check, `node --check`, Vite production build, `npm audit --omit=dev --audit-level=high`, `init-db`, and MCP smoke tests against an ephemeral Postgres 16 container.
2. **`deploy` job** (`push` to `main` or manual dispatch): Uploads `backend` and `frontend/dist` over built-in OpenSSH with pinned `known_hosts`, writes `/opt/autoreach/shared/.env` (`chmod 600`) from secrets, installs production dependencies, runs `init-db`, reloads PM2, and verifies `/api/health`.

Configure these under **Settings → Secrets and variables → Actions**:

| Secret | Purpose |
|---|---|
| `VM_HOST` | Server IP or hostname (kept out of public workflow files) |
| `VM_USER` | SSH user (e.g., `ubuntu`) |
| `VM_SSH_KEY` | Dedicated `ed25519` deploy private key |
| `VM_SSH_KNOWN_HOSTS` | Verified output of `ssh-keyscan -H <VM_HOST>` |
| `FRONTEND_URL` | Public URL (`http://<VM_IP>` or `https://yourdomain.com`) |
| `COOKIE_SECURE` | `false` for plain HTTP IP, `true` for HTTPS |
| `PG_HOST` / `PG_PORT` / `PG_USER` / `PG_PASSWORD` / `PG_DATABASE` | Dedicated least-privilege Postgres app credentials |
| `JWT_SECRET` | Random 64-char hex string |
| `MCP_API_KEY` | Random 64-char hex string |
| `ADMIN_USERNAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Initial admin credentials |
| `EMAIL_HOST` / `EMAIL_PORT` / `EMAIL_USER` / `EMAIL_PASS` / `FROM_NAME` / `FROM_EMAIL` | SMTP credentials |
| `TIMEZONE` | Optional scheduler timezone (defaults to `Asia/Colombo`) |
| `JWT_EXPIRES_IN` | Optional session TTL (defaults to `7d`) |
