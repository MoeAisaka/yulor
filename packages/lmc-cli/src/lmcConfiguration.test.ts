import { afterEach, expect, it, vi } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'lmc-config-'));
afterEach(()=>{vi.unstubAllEnvs();vi.resetModules();});
it('keeps candidate identity separate and uses only the configured center',async()=>{
 vi.stubEnv('LMC_HOME_DIR',directory);vi.stubEnv('LMC_SERVER_URL','http://127.0.0.1:4193');
 vi.stubEnv('HAPPY_SERVER_URL','https://api.cluster-fluster.com');
 // Cleared, not set: the point of the last assertion is that webappUrl falls
 // back to serverUrl when it is not configured. Left inherited, this test reads
 // the real machine's center whenever it runs inside an LMC session.
 vi.stubEnv('LMC_WEBAPP_URL', undefined);
 const {configuration}=await import('./configuration');
 expect(configuration.lmcHomeDir).toBe(directory);expect(configuration.serverUrl).toBe('http://127.0.0.1:4193');expect(configuration.webappUrl).toBe(configuration.serverUrl);
});

it('normalizes self-hosted origins, updates endpoints, and rejects upstream Happy hosts', async () => {
 vi.stubEnv('LMC_HOME_DIR', directory);
 vi.stubEnv('LMC_SERVER_URL', undefined);
 vi.stubEnv('LMC_WEBAPP_URL', undefined);
 const { configuration, normalizeSelfHostedOrigin } = await import('./configuration');
 const { extractServerUrlFromArgs, looksLikeServerUrl } = await import('./commands/connectServer');

 expect(normalizeSelfHostedOrigin('https://yulor.example.com/settings/account')).toBe('https://yulor.example.com');
 expect(normalizeSelfHostedOrigin('localhost:4193/')).toBe('http://localhost:4193');
 expect(normalizeSelfHostedOrigin('yulor.example.com')).toBe('https://yulor.example.com');
 expect(() => normalizeSelfHostedOrigin('https://api.cluster-fluster.com')).toThrow();
 expect(() => normalizeSelfHostedOrigin('https://app.happy.engineering')).toThrow();

 expect(looksLikeServerUrl('https://yulor.example.com')).toBe(true);
 expect(looksLikeServerUrl('localhost:4193')).toBe(true);
 expect(looksLikeServerUrl('codex')).toBe(false);
 expect(looksLikeServerUrl('--force')).toBe(false);

 expect(extractServerUrlFromArgs(['--server', 'https://yulor.example.com', '--force'])).toEqual({
  serverUrl: 'https://yulor.example.com',
  rest: ['--force'],
 });
 expect(extractServerUrlFromArgs(['http://127.0.0.1:4193', '--no-daemon'])).toEqual({
  serverUrl: 'http://127.0.0.1:4193',
  rest: ['--no-daemon'],
 });

 const updated = configuration.setEndpoints('https://yulor.example.com/');
 expect(updated).toEqual({ serverUrl: 'https://yulor.example.com', webappUrl: 'https://yulor.example.com' });
 expect(configuration.serverUrl).toBe('https://yulor.example.com');
 expect(configuration.webappUrl).toBe('https://yulor.example.com');
});
