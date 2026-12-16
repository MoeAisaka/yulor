import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateAutoReloadGuard } from './autoReloadGuard';
import { isRefreshCliRequest, readAutoReloadRequest } from './engineSwitchRequest';
import {
    applyLastKnownGoodMcpSnapshot,
    clearLastKnownGoodMcpSnapshot,
    loadLastKnownGoodMcpSnapshot,
    saveLastKnownGoodMcpSnapshot,
} from '@/modules/marketplace/mcpLkgSnapshot';
import type { MarketplaceRuntimeBundle } from '@/modules/marketplace/marketplaceRuntime';

const tempDirs: string[] = [];
afterEach(() => {
    while (tempDirs.length > 0) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
});

function makeBundle(overrides: Partial<MarketplaceRuntimeBundle> = {}): MarketplaceRuntimeBundle {
    return {
        revision: 5,
        hotRevision: 'hotrev0000000001',
        mcpRevision: 'mcprev0000000002',
        accountId: 'acct-1',
        builtinRequiredMcps: ['lmc'],
        mcpServers: [
            {
                itemId: 'remote-ok',
                name: 'Remote OK',
                serverName: 'remote-ok',
                transport: 'http',
                locked: false,
                blindProxy: false,
                url: 'https://mcp.example.com/sse',
            },
        ],
        skills: [],
        workflows: [],
        managedEnv: {},
        summary: {
            revision: 5,
            mcpCount: 2,
            skillCount: 0,
            workflowCount: 0,
            activeMcps: [],
            activeSkills: [],
            activeWorkflows: [],
        },
        ...overrides,
    };
}

describe('evaluateAutoReloadGuard & LKG MCP rollback', () => {
    it('accepts autoReload fields in isRefreshCliRequest while rejecting arbitrary keys', () => {
        expect(isRefreshCliRequest({ refreshCli: true, autoReload: true, expectedMcpRevision: 'm2' })).toBe(true);
        expect(isRefreshCliRequest({ refreshCli: true, autoReload: 'yes' })).toBe(false);
        expect(isRefreshCliRequest({ refreshCli: true, unexpected: 1 })).toBe(false);
        expect(readAutoReloadRequest({ refreshCli: true, autoReload: true, expectedMcpRevision: 'm2' })).toEqual({
            autoReload: true,
            expectedMcpRevision: 'm2',
        });
        expect(readAutoReloadRequest({ refreshCli: true })).toBeNull();
    });

    it('passes through manual refresh requests untouched', async () => {
        const res = await evaluateAutoReloadGuard({ refreshCli: true }, { isIdle: () => false });
        expect(res).toEqual({ decision: 'manual' });
    });

    it('skips Claude local terminal mode, busy turns, and worker sessions without interrupting live work', async () => {
        expect(
            await evaluateAutoReloadGuard({ refreshCli: true, autoReload: true, expectedMcpRevision: 'm2' }, {
                isIdle: () => true,
                isLocalMode: true,
            }),
        ).toEqual({ decision: 'skip', response: { status: 'skipped', reason: 'local_mode' } });

        expect(
            await evaluateAutoReloadGuard({ refreshCli: true, autoReload: true, expectedMcpRevision: 'm2' }, {
                isIdle: () => false,
            }),
        ).toEqual({ decision: 'skip', response: { status: 'skipped', reason: 'session_busy' } });

        expect(
            await evaluateAutoReloadGuard({ refreshCli: true, autoReload: true, expectedMcpRevision: 'm2' }, {
                isIdle: () => true,
                isWorkerSession: true,
            }),
        ).toEqual({ decision: 'skip', response: { status: 'skipped', reason: 'session_busy' } });
    });

    it('skips when appliedMcpRevision already matches expectedMcpRevision (multi-tab dedupe)', async () => {
        const res = await evaluateAutoReloadGuard(
            { refreshCli: true, autoReload: true, expectedMcpRevision: 'mcprev0000000002' },
            {
                isIdle: () => true,
                appliedMcpRevision: 'mcprev0000000002',
            },
        );
        expect(res).toEqual({ decision: 'skip', response: { status: 'skipped', reason: 'already_current' } });

        // Server/CLI rollback latch blocks retrying the exact revision that previously rolled back
        const latched = await evaluateAutoReloadGuard(
            { refreshCli: true, autoReload: true, expectedMcpRevision: 'mcprev-failed-99' },
            {
                isIdle: () => true,
                appliedMcpRevision: 'mcprev-good-01',
                lastFailedAutoReloadMcpRevision: 'mcprev-failed-99',
            },
        );
        expect(latched).toEqual({
            decision: 'skip',
            response: { status: 'skipped', reason: 'preflight_failed', failedMcpIds: [] },
        });
    });

    it('blocks broken MCP configs in Gate A preflight before stopping the live session (missing binary, server preflight error, offline fetch)', async () => {
        // Offline / fetchFailed fails closed on reload (preserves live session)
        expect(
            await evaluateAutoReloadGuard(
                { refreshCli: true, autoReload: true, expectedMcpRevision: 'mcprev0000000002' },
                {
                    isIdle: () => true,
                    appliedMcpRevision: 'mcprev0000000001',
                    fetchBundle: async () => ({ bundle: null, fetchFailed: true }),
                },
            ),
        ).toEqual({ decision: 'skip', response: { status: 'skipped', reason: 'preflight_failed', failedMcpIds: [] } });

        // Server-reported failedPreflightMcpIds
        expect(
            await evaluateAutoReloadGuard(
                { refreshCli: true, autoReload: true, expectedMcpRevision: 'mcprev0000000002' },
                {
                    isIdle: () => true,
                    appliedMcpRevision: 'mcprev0000000001',
                    fetchBundle: async () => ({
                        bundle: makeBundle({ failedPreflightMcpIds: ['broken-server-mcp'] }),
                        fetchFailed: false,
                    }),
                },
            ),
        ).toEqual({
            decision: 'skip',
            response: { status: 'skipped', reason: 'preflight_failed', failedMcpIds: ['broken-server-mcp'] },
        });

        // Host-side missing stdio executable
        expect(
            await evaluateAutoReloadGuard(
                { refreshCli: true, autoReload: true, expectedMcpRevision: 'mcprev0000000002' },
                {
                    isIdle: () => true,
                    appliedMcpRevision: 'mcprev0000000001',
                    fetchBundle: async () => ({
                        bundle: makeBundle({
                            mcpServers: [
                                {
                                    itemId: 'missing-bin-mcp',
                                    name: 'Missing Binary',
                                    serverName: 'missing-bin',
                                    transport: 'stdio',
                                    command: 'definitely-nonexistent-yulor-binary-xyz-9999',
                                    locked: false,
                                    blindProxy: false,
                                },
                            ],
                        }),
                        fetchFailed: false,
                    }),
                },
            ),
        ).toEqual({
            decision: 'skip',
            response: { status: 'skipped', reason: 'preflight_failed', failedMcpIds: ['missing-bin-mcp'] },
        });

        // Healthy HTTP + real host executable passes Gate A
        const okRes = await evaluateAutoReloadGuard(
            { refreshCli: true, autoReload: true, expectedMcpRevision: 'mcprev0000000002' },
            {
                isIdle: () => true,
                appliedMcpRevision: 'mcprev0000000001',
                fetchBundle: async () => ({
                    bundle: makeBundle({
                        mcpServers: [
                            ...makeBundle().mcpServers,
                            {
                                itemId: 'node-stdio',
                                name: 'Node Stdio',
                                serverName: 'node-stdio',
                                transport: 'stdio',
                                command: process.execPath,
                                locked: false,
                                blindProxy: false,
                            },
                            {
                                itemId: 'sql-mysql2',
                                name: 'MySQL2 Readonly',
                                serverName: 'sql-mysql2',
                                transport: 'sql',
                                url: 'mysql2://readonly:pw@db.internal:3306/app',
                                locked: false,
                                blindProxy: true,
                            },
                        ],
                    }),
                    fetchFailed: false,
                }),
            },
        );
        expect(okRes).toEqual({
            decision: 'proceed',
            autoReload: { autoReload: true, expectedMcpRevision: 'mcprev0000000002' },
        });
    });

    it('saves secret-free LKG MCP allowlists, preserves revoked builtins on rollback, and cleans up on session exit', () => {
        const home = mkdtempSync(join(tmpdir(), 'yulor-lkg-'));
        tempDirs.push(home);
        const goodBundle = makeBundle({
            mcpRevision: 'rev-good-0001',
            builtinRequiredMcps: ['lmc', 'yulor-desktop'],
            mcpServers: [
                {
                    itemId: 'remote-ok',
                    name: 'Remote OK',
                    serverName: 'remote-ok',
                    transport: 'http',
                    locked: false,
                    blindProxy: true,
                    url: 'https://mcp.example.com/sse',
                    headers: { Authorization: 'Bearer super-secret-token-never-on-disk' },
                },
            ],
        });
        expect(saveLastKnownGoodMcpSnapshot('sess-123', goodBundle, { lmcHomeDir: home })).toBe(true);

        // Verify zero secrets or builtins are written to disk
        const snapshotPath = join(home, 'mcp-lkg', 'sess-123.json');
        const rawDisk = readFileSync(snapshotPath, 'utf8');
        expect(rawDisk).not.toContain('super-secret-token-never-on-disk');
        expect(rawDisk).not.toContain('yulor-desktop');
        expect(rawDisk).not.toContain('https://mcp.example.com/sse');

        const loaded = loadLastKnownGoodMcpSnapshot('sess-123', { lmcHomeDir: home });
        expect(loaded?.mcpRevision).toBe('rev-good-0001');
        expect(loaded?.healthyMcpItemIds).toEqual(['remote-ok']);

        // Rollback filters fresh bundle to healthy item IDs while keeping revoked builtins (no yulor-desktop!) and updated style
        const brokenNext = makeBundle({
            mcpRevision: 'rev-broken-0002',
            builtinRequiredMcps: ['lmc'],
            mcpServers: [
                ...goodBundle.mcpServers,
                {
                    itemId: 'bad',
                    name: 'Bad',
                    serverName: 'bad',
                    transport: 'stdio',
                    command: 'bad-cmd',
                    locked: false,
                    blindProxy: false,
                },
            ],
            aiPersonalization: {
                baseStyle: 'concise',
                warmth: 'default',
                enthusiasm: 'less',
                headersAndLists: 'default',
                emoji: 'less',
                customInstructions: 'Keep updated style even after MCP rollback.',
            },
        });
        const rolledBack = applyLastKnownGoodMcpSnapshot(brokenNext, loaded);
        expect(rolledBack?.mcpRevision).toBe('rev-good-0001');
        expect(rolledBack?.mcpServers.map((s) => s.serverName)).toEqual(['remote-ok']);
        expect(rolledBack?.builtinRequiredMcps).toEqual(['lmc']);
        expect(rolledBack?.aiPersonalization?.customInstructions).toBe('Keep updated style even after MCP rollback.');

        expect(clearLastKnownGoodMcpSnapshot('sess-123', { lmcHomeDir: home })).toBe(true);
        expect(existsSync(snapshotPath)).toBe(false);
    });
});
