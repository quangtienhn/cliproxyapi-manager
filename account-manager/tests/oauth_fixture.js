import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { createMockCLIProxyAPI } from './mock_cliproxyapi.js';

export const newGemini = 'antigravity-mock-binding-1.json';

export function callbackUrl(state, provider = 'gemini') {
  const url = new URL(provider === 'codex'
    ? 'http://localhost:1455/auth/callback' : 'http://localhost:51121/oauth-callback');
  url.searchParams.set('state', state);
  url.searchParams.set('code', randomUUID());
  return url;
}

// A real Manager and an isolated, file-backed mock Core. A name collision
// exercises an actual OS write failure, including when running as root.
export async function oauthFixture(t, { collision = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-oauth-'));
  const authDir = path.join(root, 'auths');
  const auditLogPath = path.join(root, 'audit.log');
  fs.mkdirSync(authDir);
  const email = collision ? 'fixture1@example.com' : 'paused@example.com';
  const paused = collision ? newGemini : `antigravity-${email}.json`;
  const pausedPath = path.join(authDir, paused);
  const original = JSON.stringify({ type: 'antigravity', email, disabled: true });
  fs.writeFileSync(pausedPath, original, { mode: 0o600 });
  const mtime = fs.statSync(pausedPath).mtimeMs;
  const core = createMockCLIProxyAPI(0, [{ id: paused, provider: 'antigravity', email, disabled: true }], authDir);
  await core.listen();
  const { server, authStore } = createServer({
    cliProxyApiUrl: core.url, cliProxyApiManagementKey: '', authDir, auditLogPath,
    imageAdapterStateFile: path.join(root, 'unused'), dataDir: path.join(root, 'data'),
    adminUsername: 'admin', adminPasswordHash: '', cookieSecure: false
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await core.close();
    try {
      assert.ok(fs.readFileSync(pausedPath, 'utf8') === original, 'paused file changed');
      assert.equal(fs.statSync(pausedPath).mtimeMs, mtime);
      assert.equal(authStore.getAccount(paused)?.state, 'paused');
      assert.ok(core.isDisabled(paused));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'Content-Type': 'application/json' };
  const admin = { username: 'admin', password: randomUUID() };
  const login = { method: 'POST', headers, body: JSON.stringify(admin) };
  assert.equal((await fetch(`${baseUrl}/api/setup`, login)).status, 200);
  const res = await fetch(`${baseUrl}/api/login`, login);
  assert.equal(res.status, 200);
  headers.Cookie = res.headers.get('set-cookie').split(';')[0];
  headers['x-csrf-token'] = (await res.json()).csrfToken;

  async function api(route, method = 'GET', body, expected = 200) {
    const response = await fetch(`${baseUrl}/api/${route}`, { method, headers, body: JSON.stringify(body) });
    assert.equal(response.status, expected, `${method} ${route.split('?')[0]}`);
    return response.json();
  }

  async function assertNoNewAccount() {
    assert.deepEqual(fs.readdirSync(authDir), [paused]);
    assert.deepEqual(core.accountIds, [paused]);
    const { accounts } = await api('accounts');
    assert.deepEqual(accounts.map(a => [a.filename, a.state]), [[paused, 'paused']]);
  }

  // Only the harness knows the exact synthetic identity. Never infer success
  // from the presence of an older Gemini row or the session outcome alone.
  async function assertGeminiDiscovered() {
    assert.ok(newGemini !== paused && fs.existsSync(path.join(authDir, newGemini)),
      'OAuth completed without a new Gemini auth file');
    assert.ok(core.accountIds.includes(newGemini), 'mock Core did not register the new account');
    assert.equal(authStore.getAccount(newGemini)?.provider, 'antigravity', 'LocalAuthStore discovery failed');
    const { accounts } = await api('accounts');
    const added = accounts.find(a => a.filename === newGemini);
    assert.ok(added, 'Gemini auth file missing from Manager account list');
    assert.equal(added.provider, 'antigravity');
    assert.equal(added.status, 'active');
    assert.equal(added.state, 'active');
    assert.equal(added.emailMasked, 'fix***@example.com');
    assert.equal(accounts.find(a => a.filename === paused)?.state, 'paused');
  }

  return {
    baseUrl, admin, core, authStore, auditLogPath, paused, api, assertNoNewAccount, assertGeminiDiscovered,
    init: (provider = 'gemini') => api('oauth/init', 'POST', { provider }),
    submit: (url, expected = 200, provider = 'gemini') =>
      api('oauth/callback', 'POST', { provider, redirect_url: String(url) }, expected),
    poll: (state, provider = 'gemini') => api(`oauth/status?provider=${provider}&state=${encodeURIComponent(state)}`),
    cancel: state => api(`oauth/session?provider=gemini&state=${encodeURIComponent(state)}`, 'DELETE')
  };
}
