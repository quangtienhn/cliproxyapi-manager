# Google Gemini (Antigravity) account connection

## What changed

Before this change the GUI showed **Google Gemini (Antigravity): Deferred**
because the Manager's provider adapter (`GeminiDeferredAdapter`) was a stub
that returned `unsupported` for every operation. CLIProxyAPI Core v8.1.36
already implements the full Antigravity OAuth flow, so no Core change was
needed — the Manager now talks to it.

## Flow (Core-owned, browser redirect)

1. In the Manager GUI: **+ Add Account** → select **Google Gemini
   (Antigravity)** → **Start Authentication Flow**.
2. The Manager calls Core:
   `POST /v8/management/oauth/auth-url?provider=antigravity`
   with `{"provider":"antigravity","is_webui":true}` and the Management key
   (server-side only).
3. Core returns a Google authorization URL (`accounts.google.com`) and a
   session `state`. The GUI opens that URL and polls
   `GET /v8/management/oauth/status?state=…` every 3 seconds.
4. The user completes Google sign-in/consent in the browser. Core handles
   the callback, PKCE/state validation, token exchange and writes the
   credential file under the Core auth directory
   (provider `antigravity`, filename derived from the account email).
5. When polling reports `ok`, the GUI closes the modal and refreshes the
   account list; the new account appears with provider `gemini`/
   `antigravity` (detected from the auth file, masked identity only).
6. Cancel (modal close / Cancel button) deletes the pending Core session
   via `DELETE /v8/management/oauth/session?state=…`. A failed or cancelled
   flow creates no account record.

### Remote browser (paste-back) — read this if the browser shows an error page

Google redirects to `http://localhost:51121/oauth-callback?...`. That
`localhost` is **your PC**, but the callback listener runs on the TX3 host —
so a remote browser shows `ERR_CONNECTION_REFUSED` even though sign-in
succeeded. This is expected and harmless:

1. Click the address bar and copy the **full** URL (it contains
   `state=…&code=…` even on the error page).
2. Paste it into **Complete sign-in with copied URL** in the Manager modal
   and submit. The Manager validates the URL shape and forwards it to
   Core (`POST /v8/management/oauth/callback`), which re-validates
   state/provider against the pending session before accepting it.
3. Keep the modal open: polling confirms completion within seconds.

The copied URL/code is never logged or displayed by the Manager. The same
paste-back works for the Codex browser flow (`localhost:1455/auth/callback`).

## Security notes

- Authorization codes, access/refresh tokens and cookies never pass through
  the Manager GUI, logs or API responses; the Manager only relays Core's
  status (`wait`/`ok`/`error`, `saved`/`adopted` booleans).
- Upstream error text is truncated/redacted before display.
- No existing Codex/xAI accounts or flows are modified; pausing an account
  remains the existing Management API status toggle.

## Verification status

- Unit + HTTP-flow tests against a mock Core: PASS
  (`account-manager/tests/gemini_oauth_adapter.test.js`, part of the
  45-test suite).
- Live TX3 Core probe (start session → poll → cancel, no login): PASS —
  Core returned HTTP 200 with a Google authorization URL and state.
- Real Google sign-in: **requires the operator's browser consent** in the
  GUI flow above. Until that is completed, no new account is authenticated
  and this document does not claim otherwise.
- Deployed: Manager commit `3cab86d` on TX3 (2026-12-25). Post-deploy checks
  on TX3 confirmed the registry reports Gemini as `browser_redirect`/
  supported, the deployed adapter successfully initiated a session against
  the live Core (Google URL + state), polling returned `wait`, and cancel
  succeeded — with no credential written and no secret in output.
  Authenticated GUI click-through and real Google consent remain operator
  actions (see flow above).
- Paste-back deployed (Manager commit `24fd700`, TX3 2026-12-25): during a
  pending session ss showed Core (`cliproxyapi`) listening on `*:51121`
  (gone afterwards); a wrong-state submission was rejected (404), a
  correct-state dummy-code submission was accepted by Core (200) and the
  session then resolved to `error` at token exchange with no credential
  written. Real consent still requires the operator's browser sign-in.
