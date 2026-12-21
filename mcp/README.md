# AutoReach MCP Server

Local Stdio MCP server giving Gemini / Antigravity controlled access to AutoReach members, flyer photos, special events, customizations, and delivery logs.

## Security Model

1. **Fail-Closed Auth Token (`AUTOREACH_MCP_TOKEN`)**
   - `src/index.js` compares `AUTOREACH_MCP_TOKEN` against `MCP_API_KEY` in `backend/.env` using `crypto.timingSafeEqual`. It exits immediately if missing or invalid.
2. **Least-Privilege Capability Flags**
   - `AUTOREACH_MCP_READ_ONLY="true"` blocks all writes, uploads, deletes, and sends.
   - `AUTOREACH_MCP_ALLOW_SEND="false"` (safe default) blocks real SMTP sends via `send_birthday_email` / `send_special_event` until you explicitly switch it to `"true"`.
   - `AUTOREACH_MCP_ALLOW_DELETE="false"` disables member/event deletion.
   - `AUTOREACH_MCP_MAX_SENDS_PER_HOUR="5"` caps MCP-triggered email sends per hour.
3. **Two-Step Confirmation (`confirmToken`)**
   - `send_birthday_email`, `send_special_event`, `delete_member`, and `delete_event` require calling once without `confirmToken` (returns preview + warnings + single-use 120s `confirmToken`) and again with that `confirmToken`.
4. **Photo Containment & Gemini Resizing**
   - All reads/writes canonicalize paths with `fs.realpathSync` strictly inside `backend/flyers/`, rejecting `..`, slashes, and symlinks outside the folder.
   - Uploads verify PNG/JPEG/WebP magic bytes (blocks SVG/XSS) up to 15 MB.
   - `get_flyer_photo` resizes 6–9 MB PNG flyers into `<= 800px` JPEGs via `sharp` before returning MCP `image` blocks for Gemini vision.
5. **Audit Trail & No Credential Exposure**
   - `auth_users`, `user_sessions`, and `.env` secrets are never exposed.
   - Every tool invocation is logged to PostgreSQL `mcp_audit_logs`.

## Connect to Antigravity / Gemini

Copy the snippet in `mcp_config.example.json` into `~/.gemini/config/mcp_config.json` and paste your `MCP_API_KEY` from `backend/.env` into `AUTOREACH_MCP_TOKEN`. Keep `AUTOREACH_MCP_ALLOW_SEND` set to `"false"` until you want Gemini to send live emails.

## Smoke Test

```sh
cd mcp
npm test
```
