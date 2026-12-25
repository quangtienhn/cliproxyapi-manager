import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { GeminiAdapter } from '../src/providers/gemini.js';
import { createProviderRegistry } from '../src/providers/index.js';
import { createServer } from '../src/server.js';
import { createMockCLIProxyAPI } from './mock_cliproxyapi.js';

const originalFetch = globalThis.fetch;

function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options);
  };
  return calls;
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  };
}

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('Gemini adapter is a real browser_redirect provider (not deferred)', () => {
  const adapter = new GeminiAdapter({ cliProxyApiUrl: 'http://core.local', managementKey: 'test-key' });
  assert.equal(adapter.getLoginFlow(), 'browser_redirect');
  assert.equal(adapter.type, 'gemini');
});

test('initiateOAuth calls Core v8 antigravity auth-url with management auth', async () => {
  const calls = stubFetch(async () => jsonResponse(200, {
    url: 'https://accounts.google.com/o/oauth2/auth?state=stub-state',
    state: 'stub-state',
    status: 'ok'
  }));
  const adapter = new GeminiAdapter({ cliProxyApiUrl: 'http://core.local', managementKey: 'test-key' });
  const result = await adapter.initiateOAuth();
  assert.equal(result.success, true);
  assert.equal(result.flow, 'browser_redirect');
  assert.equal(result.state, 'stub-state');
  assert.match(result.authUrl, /^https:\/\/accounts\.google\.com\//);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://core.local/v8/management/oauth/auth-url?provider=antigravity');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.provider, 'antigravity');
  assert.equal(body.is_webui, true);
});

test('initiateOAuth surfaces Core errors without leaking a URL/state', async () => {
  stubFetch(async () => jsonResponse(400, { error: 'unsupported provider' }));
  const adapter = new GeminiAdapter({ cliProxyApiUrl: 'http://core.local', managementKey: 'test-key' });
  const result = await adapter.initiateOAuth();
  assert.equal(result.success, false);
  assert.match(result.error, /400/);
  assert.equal(result.state, undefined);
});

test('checkOAuthStatus maps wait/ok and cancel deletes the Core session', async () => {
  const calls = stubFetch(async (url, options) => {
    if (options.method === 'DELETE') return jsonResponse(200, {});
    return jsonResponse(200, { status: 'wait' });
  });
  const adapter = new GeminiAdapter({ cliProxyApiUrl: 'http://core.local', managementKey: 'test-key' });
  const waiting = await adapter.checkOAuthStatus('st ate');
  assert.equal(waiting.status, 'wait');
  assert.match(calls[0].url, /oauth\/status\?state=st%20ate$/);
  assert.equal(await adapter.cancelOAuth('st ate'), true);
  assert.equal(calls[1].options.method, 'DELETE');
  assert.match(calls[1].url, /oauth\/session\?state=st%20ate$/);
});

test('submitOAuthCallback forwards paste-back URL to Core v8 callback endpoint only', async () => {
  const calls = stubFetch(async () => jsonResponse(200, { status: 'ok' }));
  const adapter = new GeminiAdapter({ cliProxyApiUrl: 'http://core.local', managementKey: 'test-key' });
  const redirectUrl = 'http://localhost:51121/oauth-callback?state=abc&code=xyz';
  const result = await adapter.submitOAuthCallback(redirectUrl);
  assert.equal(result.success, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://core.local/v8/management/oauth/callback');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.provider, 'antigravity');
  assert.equal(body.redirect_url, redirectUrl);
  // Result must not echo the URL/code/state back.
  assert.equal(JSON.stringify(result).includes('xyz'), false);
  assert.equal(JSON.stringify(result).includes('abc'), false);
});

test('GUI exposes provider-specific authorize label and paste-back field', () => {
  const appJs = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'style.css'), 'utf8');
  const serverJs = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'server.js'), 'utf8');
  assert.match(appJs, /Authorize Google Gemini Account/);
  assert.match(appJs, /Authorize OpenAI Account/);
  assert.match(html, /id="oauth-callback-url"/);
  assert.match(html, /id="btn-submit-callback"/);
  assert.match(html, /id="oauth-paste-box" class="oauth-paste-box"/);
  assert.match(appJs, /\/api\/oauth\/callback/);
  // Stale-cache regression guards: assets are versioned and served no-store,
  // and tall modal content scrolls instead of clipping below the fold.
  assert.match(html, /\/app\.js\?v=2/);
  assert.match(html, /\/style\.css\?v=2/);
  assert.match(serverJs, /'Cache-Control': 'no-store'/);
  assert.match(css, /\.modal-content \{[^}]*max-height: 92vh[^}]*overflow-y: auto/s);
  assert.match(css, /\.oauth-paste-box \{/);
});

test('provider registry lists gemini as supported and resolves the antigravity alias', () => {
  const registry = createProviderRegistry({
    cliProxyApiUrl: 'http://core.local',
    cliProxyApiManagementKey: 'test-key',
    authDir: '/nonexistent'
  });
  const gemini = registry.list().find(p => p.type === 'gemini');
  assert.ok(gemini, 'gemini provider present in registry list');
  assert.equal(gemini.flow, 'browser_redirect');
  assert.equal(gemini.supported, true);
  assert.equal(registry.get('gemini')?.type, 'gemini');
  assert.equal(registry.get('antigravity')?.type, 'gemini');
  // Codex/xAI untouched.
  assert.equal(registry.list().find(p => p.type === 'codex')?.supported, true);
  assert.equal(registry.list().find(p => p.type === 'xai')?.supported, true);
});

test('HTTP flow: Manager init/poll/cancel for gemini against mock Core', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-gemini-oauth-test-'));
  const authDir = path.join(tempDir, 'auths');
  fs.mkdirSync(authDir, { recursive: true });
  const mockApi = createMockCLIProxyAPI(8419);
  await mockApi.listen();
  const { server } = createServer({
    port: 8363,
    host: '127.0.0.1',
    cliProxyApiUrl: mockApi.url,
    dataDir: path.join(tempDir, 'data'),
    authDir,
    auditLogPath: path.join(tempDir, 'audit.log'),
    adminUsername: 'admin',
    adminPasswordHash: ''
  });
  await new Promise(resolve => server.listen(8363, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:8363';
  try {
    await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'MasterPassword123!' })
    });
    const resLogin = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'MasterPassword123!' })
    });
    const loginData = await resLogin.json();
    const cookie = resLogin.headers.get('set-cookie').split(';')[0];
    const headers = { Cookie: cookie, 'x-csrf-token': loginData.csrfToken, 'Content-Type': 'application/json' };

    const resInit = await fetch(`${baseUrl}/api/oauth/init`, {
      method: 'POST', headers, body: JSON.stringify({ provider: 'gemini' })
    });
    assert.equal(resInit.status, 200);
    const initData = await resInit.json();
    assert.equal(initData.success, true);
    assert.equal(initData.flow, 'browser_redirect');
    assert.ok(initData.state);
    assert.ok(initData.authUrl);

    const resWait = await fetch(`${baseUrl}/api/oauth/status?provider=gemini&state=${encodeURIComponent(initData.state)}`, { headers });
    assert.equal((await resWait.json()).status, 'wait');

    // Remote-browser paste-back: valid localhost:51121 URL for this state.
    const goodCallback = `http://localhost:51121/oauth-callback?state=${encodeURIComponent(initData.state)}&code=dummy-code`;
    const resCb = await fetch(`${baseUrl}/api/oauth/callback`, {
      method: 'POST', headers, body: JSON.stringify({ provider: 'gemini', redirect_url: goodCallback })
    });
    assert.equal(resCb.status, 200);
    assert.equal((await resCb.json()).success, true);

    const resOk = await fetch(`${baseUrl}/api/oauth/status?provider=gemini&state=${encodeURIComponent(initData.state)}`, { headers });
    const okData = await resOk.json();
    assert.equal(okData.status, 'ok');
    assert.equal(okData.saved, true);

    // Cancel path on a fresh session.
    const resInit2 = await fetch(`${baseUrl}/api/oauth/init`, {
      method: 'POST', headers, body: JSON.stringify({ provider: 'gemini' })
    });
    const init2 = await resInit2.json();
    const resCancel = await fetch(`${baseUrl}/api/oauth/session?provider=gemini&state=${encodeURIComponent(init2.state)}`, {
      method: 'DELETE', headers
    });
    assert.equal(resCancel.status, 200);

    // Negative paste-back cases on a fresh session (all rejected, Core maps
    // unknown state without completing anything).
    const resInit3 = await fetch(`${baseUrl}/api/oauth/init`, {
      method: 'POST', headers, body: JSON.stringify({ provider: 'gemini' })
    });
    const init3 = await resInit3.json();
    const enc = encodeURIComponent(init3.state);
    const badCases = [
      `http://evil.example:51121/oauth-callback?state=${enc}&code=x`, // wrong host
      `http://localhost:9999/oauth-callback?state=${enc}&code=x`, // wrong port
      `http://localhost:51121/wrong-path?state=${enc}&code=x`, // wrong path
      `http://localhost:51121/oauth-callback?code=x`, // missing state
      `http://localhost:51121/oauth-callback?state=${enc}` // missing code/error
    ];
    for (const bad of badCases) {
      const resBad = await fetch(`${baseUrl}/api/oauth/callback`, {
        method: 'POST', headers, body: JSON.stringify({ provider: 'gemini', redirect_url: bad })
      });
      assert.equal(resBad.status, 400, bad);
    }
    const resUnknown = await fetch(`${baseUrl}/api/oauth/callback`, {
      method: 'POST', headers,
      body: JSON.stringify({ provider: 'gemini', redirect_url: 'http://localhost:51121/oauth-callback?state=no-such-state&code=x' })
    });
    assert.equal(resUnknown.status, 404);
    const resBadProvider = await fetch(`${baseUrl}/api/oauth/callback`, {
      method: 'POST', headers,
      body: JSON.stringify({ provider: 'xai', redirect_url: `http://localhost:51121/oauth-callback?state=${enc}&code=x` })
    });
    assert.equal(resBadProvider.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await mockApi.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
