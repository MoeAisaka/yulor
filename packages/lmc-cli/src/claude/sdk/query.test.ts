import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn(() => ({})) }));
vi.mock('@/runtime/managedRuntime', () => ({ runtimeRelease: () => null, sdkRequire: vi.fn() }));
vi.mock('./lmcEntrypoint', () => ({ resolveLmcEntrypoint: () => '/fixture/claude.cjs' }));
vi.mock('../utils/proxyBypass', () => ({ ensureLocalProxyBypass: vi.fn() }));
import { prepareSdkMcpConfig, query } from './query';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';

describe('Claude permission capability at the real SDK adapter', () => {
    it('passes the explicit browser choice without forwarding arbitrary CLI flags', () => {
        query({ prompt: 'fixture only', options: { chrome: true } as any });
        expect(vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options?.extraArgs).toEqual({ chrome: null });
        query({ prompt: 'fixture only', options: { chrome: false } as any });
        expect(vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options?.extraArgs).toEqual({ 'no-chrome': null });
        query({ prompt: 'fixture only' });
        expect(vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options?.extraArgs).toBeUndefined();
    });
    it('passes the bypass capability explicitly; setting the mode alone is insufficient', () => {
        query({ prompt: 'fixture only', options: { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true } as any });
        // Assert only the relevant scalars: a full options diff contains env.
        expect(vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options?.permissionMode).toBe('bypassPermissions');
        expect(vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options?.allowDangerouslySkipPermissions).toBe(true);
        query({ prompt: 'fixture only', options: { permissionMode: 'default' } });
        expect(vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options?.allowDangerouslySkipPermissions).toBeUndefined();
    });
});

it('keeps LMC reconnect identity out of the Claude SDK and its tools', () => {
    vi.stubEnv('HAPPY_RECONNECT_SESSION_ID', 'fixture-owner');
    vi.stubEnv('HAPPY_RECONNECT_ENCRYPTION_KEY', 'fixture-key');
    try {
        query({ prompt: 'fixture only' });
        const env = vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options?.env;
        expect(env?.HAPPY_RECONNECT_SESSION_ID).toBeUndefined();
        expect(env?.HAPPY_RECONNECT_ENCRYPTION_KEY).toBeUndefined();
    } finally { vi.unstubAllEnvs(); }
});

describe('Claude SDK MCP config file isolation (P1-1)', () => {
    it('prepareSdkMcpConfig writes external MCP servers to a 0o600 temp file and keeps sdk servers in-process', () => {
        const fakeSdkServer = { type: 'sdk', name: 'inproc', instance: {} } as any;
        const prepared = prepareSdkMcpConfig({
            happy: {
                type: 'http',
                url: 'http://127.0.0.1:41234',
                headers: { Authorization: 'Bearer super-secret-session-token' },
            },
            inproc: fakeSdkServer,
        });

        try {
            expect(prepared.tempMcpConfigPath).toBeTruthy();
            expect(existsSync(prepared.tempMcpConfigPath!)).toBe(true);
            if (process.platform !== 'win32') {
                expect(statSync(prepared.tempMcpConfigPath!).mode & 0o777).toBe(0o600);
            }
            const diskJson = JSON.parse(readFileSync(prepared.tempMcpConfigPath!, 'utf8'));
            expect(diskJson.mcpServers.happy.headers.Authorization).toBe('Bearer super-secret-session-token');
            expect(diskJson.mcpServers.inproc).toBeUndefined();

            expect(prepared.sdkOnlyMcpServers).toEqual({ inproc: fakeSdkServer });
            expect((prepared.sdkOnlyMcpServers as any)?.happy).toBeUndefined();
        } finally {
            prepared.cleanup();
        }
        expect(existsSync(prepared.tempMcpConfigPath!)).toBe(false);
    });

    it('query() passes external MCP config via extraArgs["mcp-config"] alongside chrome and cleans up on completion, return, throw, close, and sync throw', async () => {
        const mcpServers = {
            happy: {
                type: 'http' as const,
                url: 'http://127.0.0.1:41234',
                headers: { Authorization: 'Bearer top-secret-token' },
            },
        };

        // 1. Clean completion via async iteration (`next` -> done: true)
        vi.mocked(sdkQuery).mockImplementationOnce((() => {
            let emitted = false;
            return {
                [Symbol.asyncIterator]() { return this; },
                async next() {
                    if (!emitted) {
                        emitted = true;
                        return { value: { type: 'system' }, done: false };
                    }
                    return { value: undefined, done: true };
                },
                async return() { return { value: undefined, done: true }; },
                async throw(e: unknown) { throw e; },
                close() {},
            };
        }) as any);

        const q1 = query({ prompt: 'run', options: { chrome: false, mcpServers } as any });
        const call1 = vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options;
        expect(call1?.mcpServers).toBeUndefined();
        expect(call1?.extraArgs?.['no-chrome']).toBeNull();
        const cfg1 = call1?.extraArgs?.['mcp-config'];
        expect(typeof cfg1).toBe('string');
        expect(existsSync(cfg1!)).toBe(true);
        const items: unknown[] = [];
        for await (const msg of q1) items.push(msg);
        expect(items).toHaveLength(1);
        expect(existsSync(cfg1!)).toBe(false);

        // 2. Cleanup via `return()`
        vi.mocked(sdkQuery).mockImplementationOnce((() => ({
            [Symbol.asyncIterator]() { return this; },
            async next() { return { value: undefined, done: false }; },
            async return() { return { value: undefined, done: true }; },
            async throw(e: unknown) { throw e; },
        })) as any);
        const q2 = query({ prompt: 'run', options: { mcpServers } as any });
        const cfg2 = vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options?.extraArgs?.['mcp-config']!;
        expect(existsSync(cfg2)).toBe(true);
        await q2.return(undefined as any);
        expect(existsSync(cfg2)).toBe(false);

        // 3. Cleanup via `close()`
        const closeSpy = vi.fn();
        vi.mocked(sdkQuery).mockImplementationOnce((() => ({
            [Symbol.asyncIterator]() { return this; },
            async next() { return { value: undefined, done: false }; },
            close: closeSpy,
        })) as any);
        const q3 = query({ prompt: 'run', options: { mcpServers } as any });
        const cfg3 = vi.mocked(sdkQuery).mock.calls.at(-1)?.[0].options?.extraArgs?.['mcp-config']!;
        expect(existsSync(cfg3)).toBe(true);
        (q3 as any).close();
        expect(closeSpy).toHaveBeenCalledTimes(1);
        expect(existsSync(cfg3)).toBe(false);

        // 4. Cleanup on synchronous sdkQuery throw
        let capturedCfg4 = '';
        vi.mocked(sdkQuery).mockImplementationOnce(((params: any) => {
            capturedCfg4 = params.options?.extraArgs?.['mcp-config'] ?? '';
            expect(existsSync(capturedCfg4)).toBe(true);
            throw new Error('sdk init failed');
        }) as any);
        expect(() => query({ prompt: 'run', options: { mcpServers } as any })).toThrow('sdk init failed');
        expect(capturedCfg4).toBeTruthy();
        expect(existsSync(capturedCfg4)).toBe(false);
    });
});
