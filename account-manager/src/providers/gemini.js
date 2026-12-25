import { BaseProviderAdapter } from './base.js';

// Core provider id for the shared v8 OAuth endpoint. CLIProxyAPI v8.1.36
// lists `antigravity` (not `gemini`) as the OAuth provider parameter for
// Google Gemini accounts; see docs/management-api-v8.md in CLIProxyAPI.
const CORE_OAUTH_PROVIDER = 'antigravity';

function truncate(text, maxLength = 180) {
  return String(text || '')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer REDACTED')
    .replace(/[A-Za-z0-9_\-]{40,}/g, 'REDACTED')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, maxLength);
}

export class GeminiAdapter extends BaseProviderAdapter {
  constructor(options = {}) {
    super('Google Gemini (Antigravity)', 'gemini');
    this.cliProxyApiUrl = options.cliProxyApiUrl;
    this.managementKey = options.managementKey;
    this.authDir = options.authDir;
  }

  getLoginFlow() {
    return 'browser_redirect';
  }

  authHeaders() {
    const headers = {};
    if (this.managementKey) {
      headers['Authorization'] = `Bearer ${this.managementKey}`;
    }
    return headers;
  }

  // Uses CLIProxyAPI v8 Management API, mirroring the Codex browser flow:
  // POST /v8/management/oauth/auth-url?provider=antigravity
  // Core owns the Google authorization URL, PKCE/state handling, callback
  // exchange and credential persistence; the Manager only starts the
  // session, opens the returned URL and polls its status.
  async initiateOAuth(options = {}) {
    const url = `${this.cliProxyApiUrl}/v8/management/oauth/auth-url?provider=${CORE_OAUTH_PROVIDER}`;
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          ...this.authHeaders(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          provider: CORE_OAUTH_PROVIDER,
          is_webui: true
        })
      });

      if (!resp.ok) {
        const errorText = await resp.text();
        return {
          success: false,
          error: `Management API error (${resp.status}): ${truncate(errorText)}`
        };
      }

      const data = await resp.json();
      return {
        success: true,
        flow: 'browser_redirect',
        authUrl: data.url || data.auth_url,
        state: data.state
      };
    } catch (err) {
      return {
        success: false,
        error: `Failed to connect to CLIProxyAPI: ${truncate(err.message)}`
      };
    }
  }

  async checkOAuthStatus(state) {
    const url = `${this.cliProxyApiUrl}/v8/management/oauth/status?state=${encodeURIComponent(state)}`;
    try {
      const resp = await fetch(url, { headers: this.authHeaders() });
      if (!resp.ok) {
        return { status: 'error', error: `HTTP ${resp.status}` };
      }
      const data = await resp.json();
      return {
        status: data.status || 'wait', // 'wait', 'ok', 'error'
        error: data.error ? truncate(data.error) : null,
        adopted: Boolean(data.adopted),
        saved: Boolean(data.saved)
      };
    } catch (err) {
      return { status: 'error', error: truncate(err.message) };
    }
  }

  // Remote-browser paste-back: Core's authorization redirect targets
  // http://localhost:51121/oauth-callback on the machine running Core,
  // which a browser on another machine cannot reach. The user copies the
  // full redirected URL from their address bar and the Manager forwards it
  // to Core's callback endpoint, which validates state/provider against
  // the pending session before accepting it. The redirect URL (containing
  // code/state) is never logged or returned.
  async submitOAuthCallback(redirectUrl) {
    const url = `${this.cliProxyApiUrl}/v8/management/oauth/callback`;
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          ...this.authHeaders(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ provider: CORE_OAUTH_PROVIDER, redirect_url: redirectUrl })
      });
      if (!resp.ok) {
        let detail = '';
        try {
          const payload = await resp.json();
          detail = payload && payload.error ? truncate(payload.error) : '';
        } catch { /* non-JSON error body */ }
        return {
          success: false,
          statusCode: resp.status,
          error: detail || `Core rejected the callback (${resp.status}).`
        };
      }
      return { success: true, statusCode: 200, error: null };
    } catch (err) {
      return {
        success: false,
        statusCode: 502,
        error: `Failed to reach CLIProxyAPI: ${truncate(err.message)}`
      };
    }
  }

  async cancelOAuth(state) {
    const url = `${this.cliProxyApiUrl}/v8/management/oauth/session?state=${encodeURIComponent(state)}`;
    try {
      const resp = await fetch(url, {
        method: 'DELETE',
        headers: this.authHeaders()
      });
      return resp.ok;
    } catch {
      return false;
    }
  }

  async getModels(cliProxyApiUrl) {
    try {
      const targetUrl = cliProxyApiUrl || this.cliProxyApiUrl;
      const resp = await fetch(`${targetUrl}/v1/models`);
      if (!resp.ok) return [];
      const data = await resp.json();
      const list = data.data || data.models || [];
      return list
        .filter(m => {
          const id = (typeof m === 'string' ? m : m.id) || '';
          return id.startsWith('gemini') || id.startsWith('antigravity');
        })
        .map(m => (typeof m === 'string' ? { id: m } : m));
    } catch {
      return [];
    }
  }

  async testConnection(cliProxyApiUrl, model = 'gemini-2.5-flash') {
    const targetUrl = cliProxyApiUrl || this.cliProxyApiUrl;
    const startTime = Date.now();
    try {
      const resp = await fetch(`${targetUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Ping' }],
          max_tokens: 5
        })
      });

      const durationMs = Date.now() - startTime;
      if (!resp.ok) {
        const text = await resp.text();
        return {
          success: false,
          statusCode: resp.status,
          latencyMs: durationMs,
          error: `API returned ${resp.status}: ${truncate(text, 150)}`
        };
      }

      const res = await resp.json();
      const content = res.choices?.[0]?.message?.content || 'No response content';
      return {
        success: true,
        statusCode: 200,
        latencyMs: durationMs,
        response: content.trim(),
        model: res.model || model
      };
    } catch (err) {
      return {
        success: false,
        statusCode: 0,
        latencyMs: Date.now() - startTime,
        error: truncate(err.message)
      };
    }
  }
}
