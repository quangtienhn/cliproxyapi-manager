import { CodexAdapter } from './codex.js';
import { XAIAdapter } from './xai.js';
import { GeminiAdapter } from './gemini.js';

export function createProviderRegistry(config) {
  const providers = new Map();

  const codex = new CodexAdapter({
    cliProxyApiUrl: config.cliProxyApiUrl,
    managementKey: config.cliProxyApiManagementKey,
    authDir: config.authDir
  });

  const xai = new XAIAdapter({
    cliProxyApiUrl: config.cliProxyApiUrl,
    managementKey: config.cliProxyApiManagementKey,
    authDir: config.authDir
  });

  const gemini = new GeminiAdapter({
    cliProxyApiUrl: config.cliProxyApiUrl,
    managementKey: config.cliProxyApiManagementKey,
    authDir: config.authDir
  });

  providers.set('codex', codex);
  providers.set('xai', xai);
  providers.set('gemini', gemini);

  return {
    get(type) {
      const key = String(type).toLowerCase();
      // Core calls this provider `antigravity`; accept it as an alias without
      // duplicating the provider in list() output.
      if (key === 'antigravity') return providers.get('gemini') || null;
      return providers.get(key) || null;
    },
    list() {
      return Array.from(providers.values()).map(p => ({
        name: p.name,
        type: p.type,
        flow: p.getLoginFlow(),
        supported: p.getLoginFlow() !== 'unsupported'
      }));
    }
  };
}
