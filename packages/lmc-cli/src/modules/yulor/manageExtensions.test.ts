import { afterEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { runManageExtensions, type YulorToolPort } from './tools';
import { fetchMarketplaceRuntimeBundleWithStatus } from '@/modules/marketplace/marketplaceRuntime';
import { prepareAgySharedAccountIsolation } from '@/daemon/sharedAccountIsolation';

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
    while (servers.length > 0) {
        const srv = servers.pop()!;
        await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    while (tmpDirs.length > 0) {
        const dir = tmpDirs.pop()!;
        try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
});

function makeStubPort(overrides: Partial<YulorToolPort> = {}): YulorToolPort {
    return {
        sessionId: 'sess-1',
        sessionTitle: () => 'Test',
        machineId: () => 'm-1',
        webappUrl: 'https://yulor.example',
        kv: {} as any,
        listDirectorySessions: async () => [],
        sendMail: async () => ({ ok: true }),
        readLocalQuota: async () => null,
        readPoeBalance: async () => null,
        fetchMachines: async () => [],
        queryUsage: async () => ({}),
        sendPushEvent: async () => ({}),
        listFiles: async () => ({}),
        dispatchRoutinePrompt: async () => ({ delivered: true }),
        marketplaceRequest: async () => ({}),
        ...overrides,
    };
}

describe('runManageExtensions probe & validation error formatting', () => {
    it('routes probe action to POST /v1/lmc/marketplace/items/:id/probe', async () => {
        const marketplaceRequest = vi.fn(async () => ({
            itemId: 'dingtalk-docs',
            serverName: 'dingtalk-docs',
            ok: false,
            status: 'auth_failed',
            httpStatus: 401,
            latencyMs: 38,
            hint: '鉴权失败',
            checkedAt: 1700000000000,
        }));
        const res = await runManageExtensions(makeStubPort({ marketplaceRequest }), {
            action: 'probe',
            item_id: 'dingtalk-docs',
        });
        expect(res.isError).toBe(false);
        expect(marketplaceRequest).toHaveBeenCalledWith(
            'POST',
            '/v1/lmc/marketplace/items/dingtalk-docs/probe',
            {},
        );
        expect(res.text).toContain('auth_failed');
        expect(res.text).toContain('401');
    });

    it('surfaces structured validation issues from HTTP 400 responses', async () => {
        const axiosErr = new AxiosError(
            'Request failed with status code 400',
            'ERR_BAD_REQUEST',
            undefined,
            undefined,
            {
                status: 400,
                statusText: 'Bad Request',
                headers: {},
                config: {} as any,
                data: {
                    error: '输入参数格式无效',
                    code: 'invalid_input',
                    issues: [
                        { path: 'mcp.serverName', code: 'invalid_string', message: 'Invalid format' },
                        { path: 'extra', code: 'unrecognized_keys', message: '包含未支持的字段: extra' },
                    ],
                },
            },
        );
        const res = await runManageExtensions(
            makeStubPort({
                marketplaceRequest: async () => {
                    throw axiosErr;
                },
            }),
            { action: 'create_custom', payload: { kind: 'mcp' } },
        );
        expect(res.isError).toBe(true);
        expect(res.text).toContain('HTTP 400');
        expect(res.text).toContain('mcp.serverName: Invalid format');
        expect(res.text).toContain('包含未支持的字段: extra');
    });
});

describe('fetchMarketplaceRuntimeBundleWithStatus & restart MCP preservation', () => {
    it('retries transient 503 during server restart and succeeds once server recovers', async () => {
        let attempts = 0;
        const srv = http.createServer((_req, res) => {
            attempts += 1;
            if (attempts < 3) {
                res.statusCode = 503;
                res.end('restarting');
                return;
            }
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
                revision: 7,
                accountId: 'acct-1',
                builtinRequiredMcps: ['lmc'],
                mcpServers: [],
                skills: [],
                workflows: [],
                managedEnv: {},
                summary: { revision: 7, activeMcps: [], activeSkills: [], activeWorkflows: [] },
            }));
        });
        servers.push(srv);
        await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
        const port = (srv.address() as { port: number }).port;

        const out = await fetchMarketplaceRuntimeBundleWithStatus('tok-test', {
            serverUrl: `http://127.0.0.1:${port}`,
            maxAttempts: 3,
            retryDelayMs: 5,
        });
        expect(attempts).toBe(3);
        expect(out.fetchFailed).toBe(false);
        expect(out.bundle?.revision).toBe(7);
    });

    it('marks HTTP 500 as fetchFailed=true (preserving last-known MCPs) while keeping 401 authoritative', async () => {
        const srv = http.createServer((req, res) => {
            res.statusCode = req.headers.authorization === 'Bearer err500' ? 500 : 401;
            res.end('err');
        });
        servers.push(srv);
        await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
        const port = (srv.address() as { port: number }).port;

        const r500 = await fetchMarketplaceRuntimeBundleWithStatus('err500', {
            serverUrl: `http://127.0.0.1:${port}`,
            maxAttempts: 2,
            retryDelayMs: 1,
        });
        expect(r500.bundle).toBeNull();
        expect(r500.fetchFailed).toBe(true);

        const r401 = await fetchMarketplaceRuntimeBundleWithStatus('err401', {
            serverUrl: `http://127.0.0.1:${port}`,
            maxAttempts: 2,
            retryDelayMs: 1,
        });
        expect(r401.bundle).toBeNull();
        expect(r401.fetchFailed).toBe(false);
    });

    it('preserves previously mounted managed MCPs when preserveManagedMcpsOnMissingBundle is true and updates on recovery', () => {
        const root = mkdtempSync(join(os.tmpdir(), 'yulor-mcp-preserve-'));
        tmpDirs.push(root);
        const lmcHomeDir = join(root, 'lmc-home');
        const hostHomeDir = join(root, 'host-home');
        const wsDir = join(root, 'ws');

        // Initial healthy boot mounts `dingtalk-docs`
        const first = prepareAgySharedAccountIsolation({
            accountId: 'member_restart_test',
            workspaceDir: wsDir,
            lmcHomeDir,
            hostHomeDir,
            managedMcpServers: {
                'dingtalk-docs': { serverUrl: 'https://mcp.example.com/dingtalk' },
            },
        });
        const firstCfg = JSON.parse(readFileSync(first.mcpConfigPath, 'utf8'));
        expect(firstCfg.mcpServers['dingtalk-docs']).toBeDefined();
        expect(firstCfg.mcpServers.lmc).toBeDefined();

        // Reconnect while server is transiently down (managedMcpServers empty + preserve flag)
        const duringRestart = prepareAgySharedAccountIsolation({
            accountId: 'member_restart_test',
            workspaceDir: wsDir,
            lmcHomeDir,
            hostHomeDir,
            managedMcpServers: {},
            preserveManagedMcpsOnMissingBundle: true,
        });
        const duringCfg = JSON.parse(readFileSync(duringRestart.mcpConfigPath, 'utf8'));
        expect(duringCfg.mcpServers['dingtalk-docs']).toBeDefined();
        expect(duringCfg.mcpServers.lmc).toBeDefined();

        // Once server recovers, updateManagedMcpServers cleanly applies authoritative servers
        duringRestart.updateManagedMcpServers(
            { 'new-mcp': { serverUrl: 'https://mcp.example.com/new' } },
            { preserveOnEmpty: false },
        );
        const afterCfg = JSON.parse(readFileSync(duringRestart.mcpConfigPath, 'utf8'));
        expect(afterCfg.mcpServers['dingtalk-docs']).toBeUndefined();
        expect(afterCfg.mcpServers['new-mcp']).toBeDefined();
        expect(afterCfg.mcpServers.lmc).toBeDefined();
    });
});
