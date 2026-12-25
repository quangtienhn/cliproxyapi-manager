import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GeminiAdapter } from '../src/providers/gemini.js';
import { createProviderRegistry } from '../src/providers/index.js';
import { callbackUrl, oauthFixture } from './oauth_fixture.js';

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
  const callback = callbackUrl('stub-state');
  const redirectUrl = String(callback);
  const result = await adapter.submitOAuthCallback(redirectUrl);
  assert.equal(result.success, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://core.local/v8/management/oauth/callback');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.provider, 'antigravity');
  assert.ok(body.redirect_url === redirectUrl, 'callback must be forwarded unchanged');
  // Result must not echo the URL/code/state back.
  assert.equal(JSON.stringify(result).includes(callback.searchParams.get('code')), false);
  assert.equal(JSON.stringify(result).includes('stub-state'), false);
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

test('Gemini HTTP: only persistence completes OAuth; repeated polls have no side effects', async t => {
  const f = await oauthFixture(t);
  const { state, authUrl, flow, success } = await f.init();
  assert.ok(success && state);
  assert.equal(flow, 'browser_redirect');
  assert.equal(new URL(authUrl).origin, 'https://accounts.google.com');
  assert.ok(new URL(authUrl).searchParams.get('state') === state);
  for (let i = 0; i < 3; i++) assert.equal((await f.poll(state)).status, 'wait');
  assert.equal(f.core.oauth.finishExchange(state), false);
  await f.assertNoNewAccount();

  const callback = callbackUrl(state);
  const accepted = await f.submit(callback);
  assert.equal(accepted.success, true);
  assert.match(accepted.message, /waiting/i);
  for (let i = 0; i < 3; i++) assert.equal((await f.poll(state)).status, 'wait');
  assert.equal(f.core.oauth.persist(state), false);
  await f.assertNoNewAccount();
  assert.ok(f.core.oauth.finishExchange(state));
  assert.equal((await f.poll(state)).status, 'wait');
  await f.assertNoNewAccount();

  assert.ok(f.core.oauth.persist(state));
  const raw = await fetch(`${f.core.url}/v8/management/oauth/status?state=${encodeURIComponent(state)}`);
  assert.deepEqual(Object.keys(await raw.json()), ['status']);
  assert.equal((await f.poll(state)).status, 'ok');
  await f.assertGeminiDiscovered();
  await f.submit(callback, 409);
  assert.equal(f.core.oauth.persist(state), false);
  const output = JSON.stringify(accepted) + fs.readFileSync(f.auditLogPath, 'utf8');
  assert.ok(!output.includes(callback.searchParams.get('code')) && !output.includes(callback.pathname));
});

test('Gemini HTTP: an invalid grant is accepted for processing, then exchange fails', async t => {
  const f = await oauthFixture(t);
  const { state } = await f.init();
  assert.ok((await f.submit(callbackUrl(state))).success);
  assert.equal((await f.poll(state)).status, 'wait');
  assert.equal(f.core.oauth.finishExchange(state, { failExchange: true }), false);
  const failed = await f.poll(state);
  assert.equal(failed.status, 'error');
  assert.match(failed.error, /exchange/);
  assert.equal(f.core.oauth.persist(state), false);
  await f.assertNoNewAccount();
});

test('Gemini HTTP: persistence collision fails closed and preserves the paused account', async t => {
  const f = await oauthFixture(t, { collision: true });
  const { state } = await f.init();
  assert.ok((await f.submit(callbackUrl(state))).success);
  assert.ok(f.core.oauth.finishExchange(state));
  assert.equal((await f.poll(state)).status, 'wait');
  assert.equal(f.core.oauth.persist(state), false);
  const failed = await f.poll(state);
  assert.equal(failed.status, 'error');
  assert.match(failed.error, /save/);
  await f.assertNoNewAccount();
});

test('Gemini HTTP: bare session completion with only a paused row fails the discovery check', async t => {
  const f = await oauthFixture(t);
  const { state } = await f.init();
  await f.submit(callbackUrl(state));
  // Inject a bare Complete() response outside the normal mock worker.
  stubFetch((url, options) => url.startsWith(`${f.core.url}/v8/management/oauth/status?`)
    ? jsonResponse(200, { status: 'ok' }) : originalFetch(url, options));
  assert.equal((await f.poll(state)).status, 'ok');
  await assert.rejects(f.assertGeminiDiscovered(), /without a new Gemini auth file/);
  await f.assertNoNewAccount();
});

test('Gemini HTTP: a persisted file missing from the Manager list fails the same check', async t => {
  const f = await oauthFixture(t);
  const before = f.authStore.listAccounts();
  const { state } = await f.init();
  await f.submit(callbackUrl(state));
  assert.ok(f.core.oauth.finishExchange(state) && f.core.oauth.persist(state));
  assert.equal((await f.poll(state)).status, 'ok');
  // Simulate stale API data while leaving the direct store check intact.
  stubFetch((url, options) => url === `${f.baseUrl}/api/accounts`
    ? jsonResponse(200, { accounts: before }) : originalFetch(url, options));
  await assert.rejects(f.assertGeminiDiscovered(), /missing from Manager account list/);
});

test('Gemini HTTP: timeout and cancel prevent late exchange or save, isolated by state', async t => {
  const f = await oauthFixture(t);
  const cancelled = await f.init();
  const expired = await f.init();
  await f.submit(callbackUrl(cancelled.state));
  await f.submit(callbackUrl(expired.state));
  assert.ok(f.core.oauth.finishExchange(cancelled.state));
  assert.ok((await f.cancel(cancelled.state)).success);
  assert.equal((await f.poll(cancelled.state)).status, 'error');
  await f.submit(callbackUrl(cancelled.state), 404);
  assert.equal((await f.poll(expired.state)).status, 'wait');
  f.core.oauth.timeout(expired.state);
  const failed = await f.poll(expired.state);
  assert.equal(failed.status, 'error');
  assert.match(failed.error, /timed out/);
  for (const { state } of [cancelled, expired]) {
    assert.equal(f.core.oauth.finishExchange(state), false);
    assert.equal(f.core.oauth.persist(state), false);
  }
  await f.assertNoNewAccount();
});

test('Gemini HTTP: invalid redirect, state, provider, code and error leave the session waiting', async t => {
  const f = await oauthFixture(t);
  const { state } = await f.init();
  for (const mutate of [
    u => { u.hostname = 'invalid.example'; },
    u => { u.port = '9999'; },
    u => { u.pathname = '/wrong'; },
    u => u.searchParams.delete('state'),
    u => u.searchParams.set('state', '../bad'),
    u => u.searchParams.append('state', state),
    u => u.searchParams.delete('code'),
    u => u.searchParams.set('code', '  '),
    u => u.searchParams.append('code', 'duplicate'),
    u => { u.searchParams.delete('code'); u.searchParams.set('error', ' '); },
    u => { u.searchParams.set('error', 'a'); u.searchParams.append('error', 'b'); }
  ]) {
    const url = callbackUrl(state);
    mutate(url);
    await f.submit(url, 400);
  }
  await f.submit(callbackUrl('unknown-state'), 404);
  await f.submit(callbackUrl(state), 400, 'xai');
  // The Codex URL passes Manager validation; Core must check the provider binding.
  await f.submit(callbackUrl(state, 'codex'), 400, 'codex');
  assert.equal(f.core.oauth.finishExchange(state), false);
  assert.equal((await f.poll(state)).status, 'wait');
  await f.assertNoNewAccount();
});

test('Gemini HTTP: provider denial is consumed as an error even with a code present', async t => {
  const f = await oauthFixture(t);
  for (const field of ['error', 'error_description']) {
    const { state } = await f.init();
    const url = callbackUrl(state);
    if (field === 'error') url.searchParams.delete('code');
    url.searchParams.set(field, 'access_denied');
    assert.ok((await f.submit(url)).success);
    assert.equal((await f.poll(state)).status, 'wait');
    assert.equal(f.core.oauth.finishExchange(state), false);
    assert.equal((await f.poll(state)).status, 'error');
    assert.equal(f.core.oauth.persist(state), false);
  }
  await f.assertNoNewAccount();
});

test('Codex browser callback and persistence are independent of Gemini', async t => {
  const f = await oauthFixture(t);
  const gemini = await f.init();
  const { state, authUrl } = await f.init('codex');
  assert.equal(new URL(authUrl).origin, 'https://auth.openai.com');
  await f.submit(callbackUrl(state, 'codex'), 200, 'codex');
  assert.equal((await f.poll(state, 'codex')).status, 'wait');
  assert.ok(f.core.oauth.finishExchange(state) && f.core.oauth.persist(state));
  const result = await f.poll(state, 'codex');
  assert.equal(result.status, 'ok');
  assert.ok(result.saved && result.adopted);
  assert.ok((await f.api('accounts')).accounts.some(a => a.provider === 'codex'));
  assert.equal((await f.poll(gemini.state)).status, 'wait');
});
