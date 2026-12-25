// Frontend Application Logic
let appState = {
  csrfToken: null,
  username: null,
  activeOAuth: null, // { provider, state, pollTimer }
};

const el = id => document.getElementById(id);

function showAlert(message, type = 'danger') {
  const alertBox = el('alert-box');
  alertBox.className = `alert alert-${type}`;
  alertBox.textContent = message;
  alertBox.classList.remove('hidden');
  setTimeout(() => {
    alertBox.classList.add('hidden');
  }, 6000);
}

// Global API Request wrapper with CSRF injection
async function api(path, options = {}) {
  const headers = options.headers || {};
  if (appState.csrfToken && ['POST', 'PUT', 'DELETE', 'PATCH'].includes(options.method)) {
    headers['x-csrf-token'] = appState.csrfToken;
  }
  options.headers = headers;

  const resp = await fetch(path, options);
  if (resp.status === 401 && !path.includes('/api/status') && !path.includes('/api/login')) {
    showView('login');
    throw new Error('Unauthorized');
  }
  return resp;
}

// Switch UI views
function showView(viewName) {
  el('view-setup').classList.add('hidden');
  el('view-login').classList.add('hidden');
  el('view-dashboard').classList.add('hidden');
  el('header-user').classList.add('hidden');

  if (viewName === 'setup') {
    el('view-setup').classList.remove('hidden');
  } else if (viewName === 'login') {
    el('view-login').classList.remove('hidden');
  } else if (viewName === 'dashboard') {
    el('view-dashboard').classList.remove('hidden');
    el('header-user').classList.remove('hidden');
    el('user-display').textContent = `User: ${appState.username}`;
    loadDashboard();
  }
}

// Initial status check
async function checkAuthStatus() {
  try {
    const res = await api('/api/status');
    const data = await res.json();

    if (data.requiresSetup) {
      showView('setup');
    } else if (data.authenticated) {
      appState.username = data.username;
      appState.csrfToken = data.csrfToken;
      showView('dashboard');
    } else {
      showView('login');
    }
  } catch (err) {
    showAlert(`Failed to connect to backend: ${err.message}`);
    showView('login');
  }
}

// 1. Setup Form Submit
el('form-setup').addEventListener('submit', async e => {
  e.preventDefault();
  const username = el('setup-username').value.trim();
  const password = el('setup-password').value;
  const confirm = el('setup-confirm').value;

  if (password !== confirm) {
    showAlert('Passwords do not match');
    return;
  }

  try {
    const res = await api('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Setup failed');
    showAlert('Administrator setup complete! Please login.', 'success');
    showView('login');
  } catch (err) {
    showAlert(err.message);
  }
});

// 2. Login Form Submit
el('form-login').addEventListener('submit', async e => {
  e.preventDefault();
  const username = el('login-username').value.trim();
  const password = el('login-password').value;

  try {
    const res = await api('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Login failed');

    appState.username = data.username;
    appState.csrfToken = data.csrfToken;
    showView('dashboard');
  } catch (err) {
    showAlert(err.message);
  }
});

// 3. Logout
el('btn-logout').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST' });
  } finally {
    appState.username = null;
    appState.csrfToken = null;
    showView('login');
  }
});

// Gemini Image Adapter effective state (reflects the shared state file,
// not a UI-only toggle). Missing/invalid state is fail-closed (blocked).
let imageAdapterEnabled = null;

async function loadImageAdapterStatus() {
  const stateEl = el('image-adapter-state');
  const btn = el('btn-toggle-image-adapter');
  try {
    const res = await api('/api/gemini/image-adapter/status');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to read Image Adapter state');
    imageAdapterEnabled = data.enabled === true;
    const label = data.state === 'enabled' ? 'Enabled'
      : data.state === 'disabled' ? 'Disabled'
      : `Blocked (${data.state || 'unknown'})`;
    if (stateEl) stateEl.textContent = label;
    if (btn) {
      btn.disabled = false;
      btn.textContent = imageAdapterEnabled
        ? 'Disable Gemini Image Adapter'
        : 'Enable Gemini Image Adapter';
    }
  } catch (err) {
    imageAdapterEnabled = null;
    if (stateEl) stateEl.textContent = 'Unavailable';
    if (btn) btn.disabled = true;
    showAlert(`Gemini Image Adapter state unavailable: ${err.message}`);
  }
}

async function toggleImageAdapter() {
  const target = imageAdapterEnabled ? 'disable' : 'enable';
  const btn = el('btn-toggle-image-adapter');
  if (btn) btn.disabled = true;
  try {
    const res = await api(`/api/gemini/image-adapter/${target}`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'State change failed');
    // Re-read the effective state; never trust the POST response alone.
    await loadImageAdapterStatus();
    showAlert(`Gemini Image Adapter ${imageAdapterEnabled ? 'enabled' : 'disabled'}.`, 'success');
  } catch (err) {
    showAlert(`Gemini Image Adapter state change failed: ${err.message}`);
    await loadImageAdapterStatus();
  }
}

if (el('btn-toggle-image-adapter')) {
  el('btn-toggle-image-adapter').addEventListener('click', toggleImageAdapter);
}

// 4. Load Dashboard Data
async function loadDashboard() {
  loadAccounts();
  loadModels();
  loadImageAdapterStatus();
}

// A paused account is shown as Paused even if its credential is healthy.
// Expired/corrupted credentials keep their own warning badge.
function accountBadge(acc) {
  if (acc.status === 'corrupted') return { text: 'Corrupted', cls: 'badge-danger' };
  if (acc.state === 'paused') return { text: 'Paused', cls: 'badge-warning' };
  if (acc.status === 'expired') return { text: 'Expired', cls: 'badge-danger' };
  if (acc.state === 'active') return { text: 'Active', cls: 'badge-success' };
  return { text: 'Unknown', cls: 'badge-warning' };
}

async function loadAccounts() {
  const tbody = el('accounts-tbody');
  try {
    const res = await api('/api/accounts');
    const data = await res.json();
    const accounts = data.accounts || [];

    // Paused accounts must not count as Active.
    const activeCount = accounts.filter(a => a.state === 'active' && a.status === 'active').length;
    const pausedCount = accounts.filter(a => a.state === 'paused').length;
    el('stat-active').textContent = activeCount;
    if (el('stat-paused')) el('stat-paused').textContent = pausedCount;

    if (accounts.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">No provider accounts found. Click "+ Add Account" to configure one.</td></tr>';
      return;
    }

    tbody.innerHTML = accounts.map(acc => {
      const badge = accountBadge(acc);
      const lastRefreshStr = acc.lastRefresh ? new Date(acc.lastRefresh).toLocaleString() : 'N/A';
      const safeName = escapeHtml(acc.filename);
      const pauseButton = acc.state === 'paused'
        ? `<button class="btn btn-sm btn-secondary" onclick="setAccountState('${safeName}', 'active')">Resume</button>`
        : `<button class="btn btn-sm btn-secondary" onclick="setAccountState('${safeName}', 'paused')">Pause</button>`;
      return `
        <tr>
          <td><strong>${escapeHtml(acc.provider.toUpperCase())}</strong></td>
          <td>${escapeHtml(acc.emailMasked)}</td>
          <td>${escapeHtml(acc.planType)}</td>
          <td><span class="badge ${badge.cls}">${badge.text}</span></td>
          <td><code>${safeName}</code></td>
          <td>${escapeHtml(lastRefreshStr)}</td>
          <td>
            ${pauseButton}
            <button class="btn btn-sm btn-danger" onclick="deleteAccount('${safeName}')">Delete</button>
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-danger text-center">Failed to load accounts: ${err.message}</td></tr>`;
  }
}

async function loadModels() {
  const container = el('models-list');
  try {
    const res = await api('/api/models');
    const data = await res.json();
    const models = data.models || [];

    el('stat-models').textContent = models.length;

    if (models.length === 0) {
      container.innerHTML = '<span class="text-muted">No models returned from CLIProxyAPI.</span>';
      return;
    }

    container.innerHTML = models.map(m => {
      const id = typeof m === 'string' ? m : m.id;
      return `<span class="model-tag">${escapeHtml(id)}</span>`;
    }).join('');
  } catch (err) {
    container.innerHTML = `<span class="text-danger">Failed to load models: ${err.message}</span>`;
  }
}

// 5. Delete Account
window.deleteAccount = async function(filename) {
  const confirmed = confirm(`Are you sure you want to delete credential file "${filename}"?\n\nThis will remove this AI provider account from CLIProxyAPI. An automatic backup will be created.`);
  if (!confirmed) return;

  try {
    const res = await api(`/api/accounts?filename=${encodeURIComponent(filename)}`, {
      method: 'DELETE'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to delete account');
    showAlert(`Account ${filename} removed successfully.`, 'success');
    loadAccounts();
  } catch (err) {
    showAlert(err.message);
  }
};

// 5a. Pause / Resume Account
window.setAccountState = async function(filename, targetState) {
  const pausing = targetState === 'paused';
  if (pausing) {
    const confirmed = confirm(
      `Pause account "${filename}"?\n\nCLIProxyAPI will stop using it for new requests. ` +
      `Requests already in progress may finish. No credentials are removed; you can Resume later.`
    );
    if (!confirmed) return;
  }

  try {
    const endpoint = pausing ? '/api/accounts/pause' : '/api/accounts/resume';
    const res = await api(`${endpoint}?filename=${encodeURIComponent(filename)}`, {
      method: 'POST'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to change account state');
    showAlert(data.message || (pausing ? 'Account paused.' : 'Account resumed.'), 'success');
    loadAccounts();
  } catch (err) {
    showAlert(err.message);
  }
};

// 6. Test Inference
el('form-test-provider').addEventListener('submit', async e => {
  e.preventDefault();
  const provider = el('test-provider-select').value;
  const model = el('test-model-input').value.trim();
  const resultBox = el('test-result-box');
  const btn = el('btn-run-test');

  btn.disabled = true;
  btn.textContent = 'Testing...';
  resultBox.classList.remove('hidden');
  resultBox.textContent = `Connecting to ${provider} model ${model} via CLIProxyAPI...`;

  try {
    const res = await api('/api/test-connection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, model })
    });
    const data = await res.json();

    if (data.success) {
      resultBox.textContent = `[SUCCESS] (${data.latencyMs}ms)\nStatus: 200 OK\nModel: ${data.model}\nResponse:\n${data.response}`;
      resultBox.style.borderColor = 'var(--success)';
    } else {
      resultBox.textContent = `[FAILED] (${data.latencyMs || 0}ms)\nStatus: ${data.statusCode}\nError: ${data.error}`;
      resultBox.style.borderColor = 'var(--danger)';
    }
  } catch (err) {
    resultBox.textContent = `[REQUEST ERROR]\n${err.message}`;
    resultBox.style.borderColor = 'var(--danger)';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run Inference Test';
  }
});

// 7. OAuth Modal & Flows
el('btn-open-oauth-modal').addEventListener('click', () => {
  el('oauth-step-select').classList.remove('hidden');
  el('oauth-step-progress').classList.add('hidden');
  el('flow-device-code').classList.add('hidden');
  el('flow-browser').classList.add('hidden');
  el('modal-oauth').classList.remove('hidden');
});

el('btn-close-modal').addEventListener('click', () => {
  cancelActiveOAuth();
  el('modal-oauth').classList.add('hidden');
});

el('btn-cancel-oauth').addEventListener('click', () => {
  cancelActiveOAuth();
  el('oauth-step-select').classList.remove('hidden');
  el('oauth-step-progress').classList.add('hidden');
});

el('btn-start-oauth').addEventListener('click', async () => {
  const selectedProvider = document.querySelector('input[name="oauth-provider"]:checked').value;
  const btn = el('btn-start-oauth');
  btn.disabled = true;
  btn.textContent = 'Starting...';

  try {
    const res = await api('/api/oauth/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: selectedProvider })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to start OAuth');

    el('oauth-step-select').classList.add('hidden');
    el('oauth-step-progress').classList.remove('hidden');

    if (data.flow === 'device_code') {
      // Device Code Flow (xAI)
      el('flow-device-code').classList.remove('hidden');
      el('device-user-code').textContent = data.userCode || '----';
      el('device-auth-url').href = data.verificationUri || 'https://auth.x.ai/activate';
    } else {
      // Browser Flow (Codex, Gemini/Antigravity) — provider-specific text.
      el('flow-browser').classList.remove('hidden');
      el('browser-auth-url').href = data.authUrl;
      const isGemini = selectedProvider === 'gemini' || selectedProvider === 'antigravity';
      el('browser-flow-intro').textContent = isGemini
        ? 'Click the button below to authorize with Google Gemini:'
        : 'Click the button below to authorize with OpenAI:';
      el('browser-auth-url').textContent = isGemini
        ? 'Authorize Google Gemini Account →'
        : 'Authorize OpenAI Account →';
      // Make sure the paste-back box is actually in view inside the modal.
      const pasteBox = el('oauth-paste-box');
      if (pasteBox) pasteBox.scrollIntoView({ block: 'nearest' });
    }

    // Start polling
    startOAuthPolling(selectedProvider, data.state);
  } catch (err) {
    showAlert(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Start Authentication Flow';
  }
});

// Remote-browser paste-back: submit the full localhost redirect URL from
// the user's address bar to the Manager, which forwards it to Core for
// state/provider validation. The URL itself is never logged or displayed.
el('btn-submit-callback').addEventListener('click', async () => {
  if (!appState.activeOAuth) {
    showAlert('No active authentication flow. Start the flow again.');
    return;
  }
  const input = el('oauth-callback-url');
  const redirectUrl = input.value.trim();
  if (!redirectUrl) {
    showAlert('Paste the full callback URL from your browser address bar first.');
    return;
  }
  const btn = el('btn-submit-callback');
  btn.disabled = true;
  try {
    const res = await api('/api/oauth/callback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: appState.activeOAuth.provider, redirect_url: redirectUrl })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Callback was rejected');
    input.value = '';
    showAlert('Callback received — waiting for authentication confirmation…', 'success');
  } catch (err) {
    showAlert(`Callback not accepted: ${err.message}. You can paste again or Cancel the flow.`);
  } finally {
    btn.disabled = false;
  }
});

function startOAuthPolling(provider, state) {
  cancelActiveOAuth();
  appState.activeOAuth = {
    provider,
    state,
    pollTimer: setInterval(async () => {
      try {
        const res = await api(`/api/oauth/status?provider=${provider}&state=${encodeURIComponent(state)}`);
        const status = await res.json();

        if (status.status === 'ok') {
          cancelActiveOAuth();
          showAlert(`Authentication successful! Account has been added to CLIProxyAPI.`, 'success');
          el('modal-oauth').classList.add('hidden');
          loadAccounts();
          loadModels();
        } else if (status.status === 'error') {
          cancelActiveOAuth();
          showAlert(`Authentication failed: ${status.error || 'Unknown error'}`);
          el('oauth-step-select').classList.remove('hidden');
          el('oauth-step-progress').classList.add('hidden');
        }
      } catch (err) {
        console.error('Polling error:', err);
      }
    }, 3000)
  };
}

function cancelActiveOAuth() {
  if (appState.activeOAuth) {
    if (appState.activeOAuth.pollTimer) {
      clearInterval(appState.activeOAuth.pollTimer);
    }
    api(`/api/oauth/session?provider=${appState.activeOAuth.provider}&state=${encodeURIComponent(appState.activeOAuth.state)}`, {
      method: 'DELETE'
    }).catch(() => {});
    appState.activeOAuth = null;
  }
}

// Refresh buttons
el('btn-refresh-accounts').addEventListener('click', loadAccounts);
el('btn-refresh-models').addEventListener('click', loadModels);

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Initialize on page load
checkAuthStatus();
