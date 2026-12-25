// Run separately with Playwright Core and a local Chromium browser (see docs).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { callbackUrl, newGemini, oauthFixture } from './oauth_fixture.js';

const evidenceDir = process.env.OAUTH_TEST_EVIDENCE;
const browserPath = process.env.OAUTH_TEST_BROWSER;

test('Gemini browser: Manager UI and file-backed mock Core', { timeout: 120_000 }, async t => {
  const browser = await chromium.launch({ chromiumSandbox: true, executablePath: browserPath });
  t.after(() => browser.close());

  for (const outcome of ['success', 'exchange failure', 'persistence failure', 'timeout', 'cancel', 'unverified completion']) {
    await t.test(outcome, async t => {
      const f = await oauthFixture(t, { collision: outcome === 'persistence failure' });
      const page = await browser.newPage();
      t.after(() => page.close());
      page.setDefaultTimeout(12_000);
      await page.route('**/*', route => new URL(route.request().url()).origin === f.baseUrl
        ? route.continue() : route.abort());
      const response = endpoint => page.waitForResponse(r => new URL(r.url()).pathname === `/api/${endpoint}`);
      const poll = async () => (await (await response('oauth/status')).json()).status;
      await page.goto(f.baseUrl);
      await page.fill('#login-username', f.admin.username);
      await page.fill('#login-password', f.admin.password).catch(() => assert.fail('Unable to fill test login'));
      await page.click('#form-login button');
      const paused = page.locator('#accounts-tbody tr').filter({ hasText: f.paused });
      await paused.getByText('Paused', { exact: true }).waitFor();
      await f.assertNoNewAccount();

      // Distinguish the receipt from authentication even though both use the
      // same CSS class. Keep only event names, never page
      // text, redirect input, query strings, network bodies or browser traces.
      await page.evaluate(() => {
        window.oauthEvents = [];
        const alert = document.querySelector('#alert-box');
        new MutationObserver(() => {
          if (/Callback received/.test(alert.textContent)) window.oauthEvents.push('receipt');
          if (/Authentication successful|Account has been added/.test(alert.textContent)) window.oauthEvents.push('success');
          if (/Authentication failed/.test(alert.textContent)) window.oauthEvents.push('error');
        }).observe(alert, { childList: true });
      });
      const events = () => page.evaluate(() => window.oauthEvents);
      await page.click('#btn-open-oauth-modal');
      await page.click('label:has(input[value="gemini"])');
      await page.click('#btn-start-oauth');
      const link = page.locator('#browser-auth-url');
      await link.waitFor();
      assert.match(await link.innerText(), /Authorize Google Gemini/);
      const google = new URL(await link.getAttribute('href'));
      assert.equal(google.origin, 'https://accounts.google.com');
      const state = google.searchParams.get('state');
      assert.ok(state);
      const input = page.locator('#oauth-callback-url');
      await input.waitFor();
      await input.fill(String(callbackUrl(state))).catch(() => assert.fail('Unable to fill mock callback'));
      const accepted = response('oauth/callback');
      await page.click('#btn-submit-callback');
      assert.equal((await accepted).status(), 200);
      await page.waitForFunction(() => window.oauthEvents.includes('receipt'));
      assert.ok((await input.inputValue()) === '', 'callback input was not cleared');
      if (outcome === 'success') {
        for (let i = 0; i < 2; i++) assert.equal(await poll(), 'wait');
        assert.ok(await page.isVisible('#oauth-step-progress'));
        assert.deepEqual(await events(), ['receipt']);
        await f.assertNoNewAccount();
        t.diagnostic('Google link → callback HTTP 200 → wait × 2; paused row only');
        if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, 'pending.png') });
      }

      if (outcome === 'cancel') {
        const cancelled = response('oauth/session');
        await page.click('#btn-cancel-oauth');
        assert.equal((await cancelled).status(), 200);
        assert.equal(f.core.oauth.finishExchange(state), false);
        assert.deepEqual(await events(), ['receipt']);
        await f.assertNoNewAccount();
        return;
      }
      if (outcome === 'unverified completion') {
        // Fault injection only: bypass the normal worker to model Complete()
        // without a record. The harness must reject even a positive GUI alert.
        await page.route('**/api/oauth/status?*', route => route.fulfill({ json: { status: 'ok' } }));
        const refresh = response('accounts');
        assert.equal(await poll(), 'ok');
        await refresh;
        await f.assertNoNewAccount();
        await assert.rejects(f.assertGeminiDiscovered(), /without a new Gemini auth file/);
        const claimed = (await events()).includes('success');
        t.diagnostic(`Injected ok without a record: GUI claimed success=${claimed}; discovery REJECTED`);
        return;
      }
      assert.deepEqual(await events(), ['receipt']);
      const terminal = poll();
      const refresh = outcome === 'success' ? response('accounts') : null;
      if (outcome === 'timeout') {
        f.core.oauth.timeout(state);
      } else if (outcome === 'exchange failure') {
        assert.equal(f.core.oauth.finishExchange(state, { failExchange: true }), false);
      } else {
        assert.ok(f.core.oauth.finishExchange(state));
        assert.equal(f.core.oauth.persist(state), outcome === 'success');
      }

      if (outcome !== 'success') {
        assert.equal(await terminal, 'error');
        await page.waitForFunction(() => window.oauthEvents.includes('error'));
        assert.deepEqual(await events(), ['receipt', 'error']);
        await f.assertNoNewAccount();
        return;
      }
      // Probe discovery independently before the next real GUI interval tick.
      await f.assertGeminiDiscovered();
      assert.deepEqual(await events(), ['receipt']);
      assert.equal(await terminal, 'ok');
      assert.ok((await (await refresh).json()).accounts.some(a => a.filename === newGemini));
      await page.locator('#accounts-tbody tr').filter({ hasText: newGemini }).getByText('Active', { exact: true }).waitFor();
      await paused.getByText('Paused', { exact: true }).waitFor();
      assert.ok(await page.isHidden('#modal-oauth'));
      assert.deepEqual(await events(), ['receipt', 'success']);
      assert.ok(await page.isVisible('#alert-box.alert-success'));
      t.diagnostic('Persisted → LocalAuthStore + Manager API verified → GUI poll ok → success and refreshed table');
      if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, 'success.png'), fullPage: true });
    });
  }
});
