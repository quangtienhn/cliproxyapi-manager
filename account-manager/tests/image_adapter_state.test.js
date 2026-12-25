import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createServer } from '../src/server.js';

const PORT = 8361;
const baseUrl = `http://127.0.0.1:${PORT}`;

test('Gemini Image Adapter state: fail-closed status, enable/disable, loopback account status', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-image-adapter-test-'));
  const authDir = path.join(tempDir, 'auths');
  fs.mkdirSync(authDir, { recursive: true });
  const geminiFile = 'antigravity-tester@example.com.json';
  fs.writeFileSync(path.join(authDir, geminiFile), JSON.stringify({
    type: 'antigravity',
    email: 'tester@example.com',
    access_token: 'should-never-be-exposed',
    refresh_token: 'should-never-be-exposed'
  }));
  const stateFile = path.join(tempDir, 'data', 'image_adapter_enabled');

  const { server } = createServer({
    port: PORT,
    host: '127.0.0.1',
    cliProxyApiUrl: 'http://127.0.0.1:9',
    dataDir: path.join(tempDir, 'data'),
    authDir,
    auditLogPath: path.join(tempDir, 'audit.log'),
    adminUsername: 'admin',
    adminPasswordHash: '',
    imageAdapterStateFile: stateFile
  });
  await new Promise(resolve => server.listen(PORT, '127.0.0.1', resolve));

  try {
    // Loopback account status works without a session (adapter process only).
    const resLoopback = await fetch(`${baseUrl}/api/gemini/accounts/${encodeURIComponent(geminiFile)}`);
    assert.equal(resLoopback.status, 200);
    const loopbackData = await resLoopback.json();
    assert.equal(loopbackData.state, 'active');
    assert.equal(loopbackData.status, 'active');
    assert.equal(JSON.stringify(loopbackData).includes('should-never-be-exposed'), false);

    // Setup + login.
    const resSetup = await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'MasterPassword123!' })
    });
    assert.equal(resSetup.status, 200);
    const resLogin = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'MasterPassword123!' })
    });
    assert.equal(resLogin.status, 200);
    const loginData = await resLogin.json();
    const sessionCookie = resLogin.headers.get('set-cookie').split(';')[0];
    const authHeaders = { Cookie: sessionCookie, 'x-csrf-token': loginData.csrfToken };

    // Missing state must be fail-closed.
    const resMissing = await fetch(`${baseUrl}/api/gemini/image-adapter/status`, { headers: authHeaders });
    assert.equal(resMissing.status, 200);
    const missingData = await resMissing.json();
    assert.equal(missingData.enabled, false);
    assert.equal(missingData.state, 'missing');
    assert.equal(missingData.blocked, true);

    // Unauthenticated status access is rejected.
    const resUnauth = await fetch(`${baseUrl}/api/gemini/image-adapter/status`);
    assert.equal(resUnauth.status, 401);

    // Enable writes explicit state and verifies it.
    const resEnable = await fetch(`${baseUrl}/api/gemini/image-adapter/enable`, { method: 'POST', headers: authHeaders });
    assert.equal(resEnable.status, 200);
    const enableData = await resEnable.json();
    assert.equal(enableData.enabled, true);
    assert.equal(enableData.state, 'enabled');
    assert.equal(fs.readFileSync(stateFile, 'utf8').trim(), '1');

    // Disable writes explicit state.
    const resDisable = await fetch(`${baseUrl}/api/gemini/image-adapter/disable`, { method: 'POST', headers: authHeaders });
    assert.equal(resDisable.status, 200);
    const disableData = await resDisable.json();
    assert.equal(disableData.enabled, false);
    assert.equal(disableData.state, 'disabled');
    assert.equal(fs.readFileSync(stateFile, 'utf8').trim(), '0');

    // Corrupt state is reported fail-closed, never enabled.
    fs.writeFileSync(stateFile, 'garbage-not-a-state');
    const resCorrupt = await fetch(`${baseUrl}/api/gemini/image-adapter/status`, { headers: authHeaders });
    const corruptData = await resCorrupt.json();
    assert.equal(corruptData.enabled, false);
    assert.equal(corruptData.state, 'invalid');
    assert.equal(corruptData.blocked, true);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
