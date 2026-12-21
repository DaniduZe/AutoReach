import assert from 'assert';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mcpRoot = path.resolve(__dirname, '..');
const flyersDir = path.resolve(mcpRoot, '..', 'backend', 'flyers');
const serverEntry = path.join(mcpRoot, 'src', 'index.js');

dotenv.config({ path: path.resolve(mcpRoot, '..', 'backend', '.env') });

// Minimal valid 1x1 PNG used as a synthetic flyer fixture (no real member photos required)
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=';

function parseJsonResult(res) {
  assert(!res.isError, `Unexpected tool error: ${JSON.stringify(res.content)}`);
  const textPart = res.content.find((c) => c.type === 'text');
  assert(textPart, 'Expected text content block');
  return JSON.parse(textPart.text);
}

function getNonTodayDob() {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() + 6);
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(Math.min(d.getUTCDate(), 28)).padStart(2, '0');
  return `1999-${month}-${day}`;
}

async function run() {
  const apiKey = (process.env.MCP_API_KEY || '').trim();
  assert(apiKey.length >= 32, 'MCP_API_KEY must be configured in backend/.env');

  // 1. Fail-closed auth test: bad token must exit non-zero
  const badAuth = spawnSync('node', [serverEntry], {
    cwd: mcpRoot,
    env: {
      ...process.env,
      AUTOREACH_MCP_TOKEN: 'invalid-token-value'
    },
    encoding: 'utf8',
    timeout: 8000
  });
  assert(badAuth.status !== 0, 'Expected server to exit non-zero on invalid AUTOREACH_MCP_TOKEN');
  assert(
    badAuth.stderr.includes('Unauthorized'),
    `Expected Unauthorized stderr message, got: ${badAuth.stderr}`
  );
  console.log('✅ Test 1 passed: Fail-closed auth rejected invalid token');

  // 2. Connect authenticated MCP client with AUTOREACH_MCP_ALLOW_SEND=false
  const transport = new StdioClientTransport({
    command: 'node',
    args: [serverEntry],
    cwd: mcpRoot,
    env: {
      ...process.env,
      AUTOREACH_MCP_TOKEN: apiKey,
      AUTOREACH_MCP_READ_ONLY: 'false',
      AUTOREACH_MCP_ALLOW_SEND: 'false',
      AUTOREACH_MCP_ALLOW_DELETE: 'true',
      AUTOREACH_MCP_MAX_SENDS_PER_HOUR: '5'
    }
  });

  const client = new Client({ name: 'autoreach-smoke-test', version: '2.0.0' });
  await client.connect(transport);
  console.log('✅ Test 2 passed: Authenticated MCP stdio connection succeeded');

  let testMemberId = null;
  let uploadedFilename = null;

  try {
    // 3. Tool & resource discovery
    const { tools } = await client.listTools();
    assert(tools.length >= 21, `Expected >= 21 tools, got ${tools.length}`);
    const { resources } = await client.listResources();
    assert.strictEqual(resources.length, 4, `Expected 4 resources, got ${resources.length}`);
    console.log(`✅ Test 3 passed: Discovered ${tools.length} tools and ${resources.length} resources`);

    // 4. Synthetic member & flyer upload + Gemini vision image block
    const testEmail = `smoke-member-${Date.now()}@example.com`;
    const createdMember = parseJsonResult(
      await client.callTool({
        name: 'create_member',
        arguments: {
          name: 'Smoke Test User',
          fullName: 'Smoke Test User',
          email: testEmail,
          dob: getNonTodayDob()
        }
      })
    );
    testMemberId = createdMember.created.id;

    const uploadRes = parseJsonResult(
      await client.callTool({
        name: 'set_flyer_photo',
        arguments: {
          targetType: 'member',
          targetId: testMemberId,
          imageBase64: TINY_PNG_BASE64,
          originalName: 'smoke-fixture.png'
        }
      })
    );
    uploadedFilename = uploadRes.filename;

    const membersRes = parseJsonResult(await client.callTool({ name: 'list_members', arguments: {} }));
    assert(membersRes.count >= 1, 'Expected at least 1 member');

    const fetchedMember = parseJsonResult(
      await client.callTool({ name: 'get_member', arguments: { id: testMemberId } })
    );
    assert.strictEqual(fetchedMember.name, 'Smoke Test User');

    const flyersRes = parseJsonResult(await client.callTool({ name: 'list_flyers', arguments: {} }));
    assert(flyersRes.count >= 1, 'Expected at least 1 flyer');

    const photoRes = await client.callTool({
      name: 'get_flyer_photo',
      arguments: { memberId: testMemberId, maxWidth: 640 }
    });
    assert(!photoRes.isError, 'get_flyer_photo should succeed for synthetic member');
    const photoMeta = JSON.parse(photoRes.content.find((c) => c.type === 'text').text);
    const imgBlock = photoRes.content.find((c) => c.type === 'image');
    assert(imgBlock && imgBlock.mimeType === 'image/jpeg', 'Expected resized JPEG image block');
    assert(
      Buffer.from(imgBlock.data, 'base64').length < 300 * 1024,
      `Expected resized preview < 300 KB, got ${photoMeta.previewBytes}`
    );
    console.log(
      `✅ Test 4 passed: Synthetic member & flyer resized (${photoMeta.originalBytes} B -> ${photoMeta.previewBytes} B)`
    );

    // 5. Path traversal & SVG upload rejection
    const traversal = await client.callTool({
      name: 'get_flyer_photo',
      arguments: { filename: '../../.env' }
    });
    assert(traversal.isError, 'Path traversal to ../../.env must fail');

    const svgUpload = await client.callTool({
      name: 'set_flyer_photo',
      arguments: {
        targetType: 'member',
        targetId: testMemberId,
        imageBase64: Buffer.from('<svg onload="alert(1)"></svg>').toString('base64'),
        originalName: 'evil.svg'
      }
    });
    assert(svgUpload.isError, 'SVG upload must be rejected by magic-byte check');

    const corruptPngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef
    ]);
    const corruptPngUpload = await client.callTool({
      name: 'set_flyer_photo',
      arguments: {
        targetType: 'member',
        targetId: testMemberId,
        imageBase64: corruptPngHeader.toString('base64'),
        originalName: 'corrupt.png'
      }
    });
    assert(corruptPngUpload.isError, 'Corrupt PNG header payload must be rejected by sharp validation');

    const invalidDateEvent = await client.callTool({
      name: 'create_event',
      arguments: {
        title: 'Invalid Date Event',
        subject: 'Subject',
        eventDate: '2025-02-30',
        emailBody: 'Body'
      }
    });
    assert(invalidDateEvent.isError, 'Invalid calendar date 2025-02-30 must be rejected');
    console.log('✅ Test 5 passed: Path traversal, SVG/corrupt PNG uploads, and invalid dates blocked');

    // 6. Email send safety check & policy gate
    const checkRes = parseJsonResult(
      await client.callTool({ name: 'check_birthday_send', arguments: { memberId: testMemberId } })
    );
    assert(Array.isArray(checkRes.warnings) && checkRes.warnings.length > 0, 'Expected birthday warning');

    const blockedSend = await client.callTool({
      name: 'send_birthday_email',
      arguments: { memberId: testMemberId }
    });
    assert(blockedSend.isError, 'send_birthday_email must be blocked when AUTOREACH_MCP_ALLOW_SEND=false');
    console.log('✅ Test 6 passed: Pre-send warnings worked and live email send was blocked by policy');

    // 7. 2-step confirmation CRUD on Special Events
    const created = parseJsonResult(
      await client.callTool({
        name: 'create_event',
        arguments: {
          title: 'MCP Smoke Event',
          subject: 'Smoke Subject',
          eventDate: '2027-02-01',
          eventTime: '09:00',
          emailBody: 'Smoke test event body',
          recipientMode: 'custom',
          recipientEmails: ['smoke-test@example.com'],
          status: 'paused'
        }
      })
    );
    const evId = created.created.id;

    const updated = parseJsonResult(
      await client.callTool({
        name: 'update_event',
        arguments: { id: evId, title: 'MCP Smoke Event Updated' }
      })
    );
    assert.strictEqual(updated.updated.title, 'MCP Smoke Event Updated');

    const delPrompt = parseJsonResult(
      await client.callTool({ name: 'delete_event', arguments: { id: evId } })
    );
    assert.strictEqual(delPrompt.confirmationRequired, true);
    assert(delPrompt.confirmToken, 'Expected confirmToken from step 1');

    const stillThere = parseJsonResult(
      await client.callTool({ name: 'get_event', arguments: { id: evId } })
    );
    assert.strictEqual(stillThere.id, evId);

    const delDone = parseJsonResult(
      await client.callTool({
        name: 'delete_event',
        arguments: { id: evId, confirmToken: delPrompt.confirmToken }
      })
    );
    assert.strictEqual(delDone.ok, true);
    console.log('✅ Test 7 passed: Special event create/update and 2-step confirmed delete verified');

    // 8. Customizations, Resources & Audit Logs
    const custom = parseJsonResult(await client.callTool({ name: 'get_customizations', arguments: {} }));
    assert.strictEqual(custom.settings.copyMode, 'cc');
    assert.strictEqual(custom.mcpPolicy.allowSend, false);

    const resRead = await client.readResource({ uri: 'autoreach://settings' });
    assert(resRead.contents[0].text.includes('copyMode'), 'Expected settings JSON resource');

    const auditLogs = parseJsonResult(
      await client.callTool({ name: 'get_mcp_audit_logs', arguments: { limit: 15 } })
    );
    assert(auditLogs.count > 0, 'Expected audit log entries in mcp_audit_logs');
    console.log(`✅ Test 8 passed: Customizations, resources, and audit logs (${auditLogs.count} rows) verified`);
  } finally {
    if (testMemberId !== null) {
      try {
        const promptRes = await client.callTool({
          name: 'delete_member',
          arguments: { id: testMemberId }
        });
        if (!promptRes.isError) {
          const parsed = JSON.parse(promptRes.content.find((c) => c.type === 'text').text);
          if (parsed.confirmToken) {
            await client.callTool({
              name: 'delete_member',
              arguments: { id: testMemberId, confirmToken: parsed.confirmToken }
            });
          }
        }
      } catch (err) {
        console.warn('Warning: failed to clean up synthetic test member:', err.message);
      }
    }
    if (uploadedFilename) {
      const candidate = path.resolve(flyersDir, path.basename(uploadedFilename));
      if (candidate.startsWith(flyersDir + path.sep) && fs.existsSync(candidate)) {
        fs.unlinkSync(candidate);
      }
    }
    await client.close();
  }

  // 9. Fail-closed delete policy check when AUTOREACH_MCP_ALLOW_DELETE is unset
  const defaultEnv = { ...process.env, AUTOREACH_MCP_TOKEN: apiKey };
  delete defaultEnv.AUTOREACH_MCP_ALLOW_DELETE;
  const defaultTransport = new StdioClientTransport({
    command: 'node',
    args: [serverEntry],
    cwd: mcpRoot,
    env: defaultEnv
  });
  const defaultClient = new Client({ name: 'autoreach-fail-closed-test', version: '2.0.0' });
  await defaultClient.connect(defaultTransport);
  try {
    const blockedDel = await defaultClient.callTool({
      name: 'delete_event',
      arguments: { id: 999999 }
    });
    assert(blockedDel.isError, 'delete_event must fail closed when AUTOREACH_MCP_ALLOW_DELETE is unset');
    console.log('✅ Test 9 passed: Fail-closed default blocked delete_event when ALLOW_DELETE is unset');
  } finally {
    await defaultClient.close();
  }
}

run().catch((err) => {
  console.error('❌ Smoke test failed:', err);
  process.exit(1);
});
