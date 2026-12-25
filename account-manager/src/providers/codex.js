import { BaseProviderAdapter } from './base.js';

export class CodexAdapter extends BaseProviderAdapter {
  constructor(options = {}) {
    super('OpenAI Codex', 'codex');
    this.cliProxyApiUrl = options.cliProxyApiUrl;
    this.managementKey = options.managementKey;
    this.authDir = options.authDir;
  }

  getLoginFlow() {
    return 'browser_redirect';
  }

  // Uses CLIProxyAPI v8 Management API /v8/management/oauth/auth-url?provider=codex
  async initiateOAuth(options = {}) {
    const url = `${this.cliProxyApiUrl}/v8/management/oauth/auth-url?provider=codex`;
    const headers = {};
    if (this.managementKey) {
      headers['Authorization'] = `Bearer ${this.managementKey}`;
    }

    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          provider: 'codex',
          is_webui: true
        })
      });

      if (!resp.ok) {
        const errorText = await resp.text();
        return {
          success: false,
          error: `Management API error (${resp.status}): ${errorText}`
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
        error: `Failed to connect to CLIProxyAPI: ${err.message}`
      };
    }
  }

  async checkOAuthStatus(state) {
    const url = `${this.cliProxyApiUrl}/v8/management/oauth/status?state=${encodeURIComponent(state)}`;
    const headers = {};
    if (this.managementKey) {
      headers['Authorization'] = `Bearer ${this.managementKey}`;
    }

    try {
      const resp = await fetch(url, { headers });
      if (!resp.ok) {
        return { status: 'error', error: `HTTP ${resp.status}` };
      }
      const data = await resp.json();
      return {
        status: data.status || 'wait', // 'wait', 'ok', 'error'
        error: data.error || null,
        adopted: Boolean(data.adopted),
        saved: Boolean(data.saved)
      };
    } catch (err) {
      return { status: 'error', error: err.message };
    }
  }

  // Remote-browser paste-back (same Core mechanism as Gemini): forward the
  // full localhost redirect URL from the user's address bar to Core's
  // callback endpoint, which validates state/provider against the pending
  // session. The redirect URL is never logged or returned.
  async submitOAuthCallback(redirectUrl) {
    const url = `${this.cliProxyApiUrl}/v8/management/oauth/callback`;
    const truncate = (text, maxLength = 180) => String(text || '')
      .replace(/Bearer\s+[^\s"']+/gi, 'Bearer REDACTED')
      .replace(/[A-Za-z0-9_\-]{40,}/g, 'REDACTED')
      .replace(/[\r\n]+/g, ' ')
      .slice(0, maxLength);
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          ...this.authHeadersSafe(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ provider: 'codex', redirect_url: redirectUrl })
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

  authHeadersSafe() {
    const headers = {};
    if (this.managementKey) {
      headers['Authorization'] = `Bearer ${this.managementKey}`;
    }
    return headers;
  }

  async cancelOAuth(state) {
    const url = `${this.cliProxyApiUrl}/v8/management/oauth/session?state=${encodeURIComponent(state)}`;
    const headers = {};
    if (this.managementKey) {
      headers['Authorization'] = `Bearer ${this.managementKey}`;
    }

    try {
      const resp = await fetch(url, {
        method: 'DELETE',
        headers
      });
      return resp.ok;
    } catch (err) {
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
          return id.startsWith('gpt-') || id.startsWith('o1') || id.startsWith('o3') || id.startsWith('chatgpt');
        })
        .map(m => (typeof m === 'string' ? { id: m } : m));
    } catch {
      return [];
    }
  }

  async testConnection(cliProxyApiUrl, model = 'gpt-4o-mini') {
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
          error: `API returned ${resp.status}: ${text.slice(0, 150)}`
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
        error: err.message
      };
    }
  }
}
