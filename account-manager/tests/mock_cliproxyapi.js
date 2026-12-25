import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Supply the Manager's temporary authDir for OAuth persistence or status writes.
export function createMockCLIProxyAPI(port = 8399, accountOverrides = null, authDir = null) {
  const accounts = accountOverrides || [
    {
      id: 'codex-mock-user@example.com-hash.json',
      provider: 'codex',
      label: 'OpenAI Mock Account',
      email: 'mock-user@example.com',
      storage: {
        access_token: 'synthetic_mock_access_token_12345',
        refresh_token: 'synthetic_mock_refresh_token_67890',
        plan_type: 'free'
      }
    },
    {
      id: 'xai-mock-grok@example.com-hash.json',
      provider: 'xai',
      label: 'xAI Grok Mock',
      email: 'mock-grok@example.com',
      storage: {
        access_token: 'synthetic_mock_grok_token_99999',
        refresh_token: 'synthetic_mock_grok_refresh_88888'
      }
    }
  ];

  const models = [
    { id: 'gpt-4o-mini', object: 'model' },
    { id: 'gpt-4o', object: 'model' },
    { id: 'o1-preview', object: 'model' },
    { id: 'grok-2', object: 'model' },
    { id: 'grok-2-mini', object: 'model' }
  ];

  // Test-only state for CLIProxyAPI's native disabled flag.
  const disabledAccounts = new Map(accounts.map(a => [a.id, a.disabled === true]));

  // Only the test driver advances the worker. Neither polling nor accepting a
  // redirect can run the exchange. Keep no callback URLs, codes or tokens.
  const sessions = new Map();
  let nextAccount = 1;
  function fail(session, error) {
    session.phase = 'error';
    session.error = error;
    return false;
  }

  const oauth = {
    finishExchange(state, { failExchange = false } = {}) {
      const session = sessions.get(state);
      if (!session || !['exchanging', 'awaiting_device'].includes(session.phase)) return false;
      if (session.denied) return fail(session, 'Authentication failed');
      if (failExchange) return fail(session, 'Failed to exchange token');
      session.phase = 'persisting';
      return true;
    },
    persist(state) {
      const session = sessions.get(state);
      if (session?.phase !== 'persisting') return false;
      const { id, provider, email } = session;
      if (!authDir) return fail(session, 'Missing mock auth directory');
      try {
        // Exclusive creation protects existing (including paused) fixtures.
        fs.writeFileSync(path.join(authDir, id), JSON.stringify({ type: provider, email }), {
          flag: 'wx', mode: 0o600
        });
      } catch {
        return fail(session, 'Failed to save token to file');
      }
      accounts.push({ id, provider, email });
      session.phase = 'completed';
      return true;
    },
    timeout(state) {
      const session = sessions.get(state);
      if (session && !['completed', 'error'].includes(session.phase)) fail(session, 'OAuth flow timed out');
    }
  };

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try { resolve(body ? JSON.parse(body) : {}); } catch (err) { reject(err); }
      });
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = req.method;

    function sendJson(code, data) {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    }

    // 1. /v1/models
    if (method === 'GET' && pathname === '/v1/models') {
      return sendJson(200, { data: models });
    }

    // 2. /v1/chat/completions - simulate CLIProxyAPI account selection:
    // disabled credentials are never chosen for a new request.
    if (method === 'POST' && pathname === '/v1/chat/completions') {
      const selected = accounts.find(a => disabledAccounts.get(a.id) !== true);
      if (!selected) {
        return sendJson(503, { error: 'no enabled credentials available' });
      }
      return sendJson(200, {
        id: 'chatcmpl-mock-123',
        model: 'gpt-4o-mini',
        selected: selected.id,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Mock response: Hello from mock CLIProxyAPI gateway!' }
          }
        ]
      });
    }

    // 2a. /v8/management/credentials/status (CLIProxyAPI v8.0.61 compatible)
    if (method === 'PATCH' && pathname === '/v8/management/credentials/status') {
      let body;
      try {
        body = await readBody(req);
      } catch {
        return sendJson(400, { error: 'invalid request body' });
      }
      if (!body.name || typeof body.disabled !== 'boolean') {
        return sendJson(400, { error: 'name and disabled are required' });
      }
      if (!accounts.some(a => a.id === body.name)) {
        return sendJson(404, { error: 'auth file not found' });
      }
      // Test-only failure injection; no credentials are involved.
      if (body.name.includes('failing')) {
        return sendJson(500, { error: 'simulated management failure' });
      }
      disabledAccounts.set(body.name, body.disabled);
      if (authDir) {
        const filePath = path.join(authDir, path.basename(body.name));
        if (fs.existsSync(filePath)) {
          try {
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            // Mirror CLIProxyAPI v8: authoritative top-level flag plus the
            // legacy metadata copy (which it does not clean up).
            data.disabled = body.disabled;
            if (!data.metadata || typeof data.metadata !== 'object') data.metadata = {};
            data.metadata.disabled = body.disabled;
            fs.writeFileSync(filePath, JSON.stringify(data), { mode: 0o600 });
          } catch {
            return sendJson(500, { error: 'simulated auth file write failure' });
          }
        }
      }
      return sendJson(200, { status: 'ok', disabled: body.disabled });
    }

    // 3. /v8/management/oauth/auth-url
    if (method === 'POST' && pathname === '/v8/management/oauth/auth-url') {
      const provider = parsedUrl.searchParams.get('provider');
      if (!['antigravity', 'codex', 'xai'].includes(provider)) {
        return sendJson(400, { error: 'unsupported provider' });
      }
      const state = `mock-${randomUUID()}`;
      const number = nextAccount++;
      const email = `fixture${number}@example.com`;
      sessions.set(state, {
        provider, email,
        // Fresh v8 Antigravity logins can use an opaque binding, not the email.
        id: provider === 'antigravity' ? `antigravity-mock-binding-${number}.json` : `${provider}-${email}.json`,
        phase: provider === 'xai' ? 'awaiting_device' : 'awaiting_callback'
      });

      if (provider === 'xai') {
        return sendJson(200, {
          status: 'ok',
          flow: 'device',
          state,
          url: 'https://auth.x.ai/activate',
          user_code: 'MCK-9999',
          expires_in: 1800
        });
      } else {
        return sendJson(200, {
          status: 'ok',
          state,
          url: provider === 'antigravity'
            ? `https://accounts.google.com/o/oauth2/v2/auth?state=${state}`
            : `https://auth.openai.com/authorize?state=${state}`
        });
      }
    }

    // 4. /v8/management/oauth/status
    if (method === 'GET' && pathname === '/v8/management/oauth/status') {
      const session = sessions.get(parsedUrl.searchParams.get('state'));
      if (!session) return sendJson(200, { status: 'error', error: 'unknown or expired state' });
      if (session.phase === 'error') return sendJson(200, { status: 'error', error: session.error });
      if (session.phase !== 'completed') return sendJson(200, { status: 'wait' });
      // Untargeted Antigravity logins complete without outcome fields in v8.1.36.
      if (session.provider === 'codex') {
        return sendJson(200, { status: 'ok', saved: true, adopted: true });
      }
      return sendJson(200, { status: 'ok' });
    }

    // 4b. /v8/management/oauth/callback (paste-back submission)
    if (method === 'POST' && pathname === '/v8/management/oauth/callback') {
      let provider, query;
      try {
        const body = await readBody(req);
        provider = body.provider;
        query = new URL(body.redirect_url).searchParams;
      } catch {
        return sendJson(400, { status: 'error', error: 'invalid redirect_url' });
      }
      const state = query.get('state')?.trim();
      const denied = Boolean(query.get('error')?.trim() || query.get('error_description')?.trim());
      if (!state || !/^[\w.-]{1,128}$/.test(state) || state.includes('..') ||
          query.getAll('state').length !== 1 || query.getAll('code').length > 1 ||
          query.getAll('error').length + query.getAll('error_description').length > 1 ||
          (!query.get('code')?.trim() && !denied)) {
        return sendJson(400, { status: 'error', error: 'invalid state, code or error' });
      }
      const session = sessions.get(state);
      if (!session) return sendJson(404, { status: 'error', error: 'unknown or expired state' });
      if (provider !== session.provider || provider === 'xai') {
        return sendJson(400, { status: 'error', error: 'provider does not match state' });
      }
      if (session.phase !== 'awaiting_callback') {
        return sendJson(409, { status: 'error', error: 'oauth flow is not pending' });
      }
      // A provider denial is also a valid callback. The worker consumes it as
      // a failure, even if a code was sent alongside the error.
      session.denied = denied;
      session.phase = 'exchanging';
      return sendJson(200, { status: 'ok' });
    }

    // 5. /v8/management/oauth/session
    if (method === 'DELETE' && pathname === '/v8/management/oauth/session') {
      sessions.delete(parsedUrl.searchParams.get('state'));
      return sendJson(200, { success: true });
    }

    // 404
    sendJson(404, { error: 'Not found on mock server' });
  });

  return {
    server,
    listen: () => new Promise(resolve => server.listen(port, '127.0.0.1', resolve)),
    close: () => new Promise(resolve => server.close(resolve)),
    get url() { return `http://127.0.0.1:${server.address()?.port ?? port}`; },
    get accountIds() { return accounts.map(a => a.id); },
    oauth,
    isDisabled: (name) => disabledAccounts.get(name) === true
  };
}
