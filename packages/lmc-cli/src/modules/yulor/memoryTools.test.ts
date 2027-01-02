import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startHappyServer } from '@/claude/utils/startHappyServer';
import { computeMarketplaceCatalogFingerprint, renderMarketplaceCatalogPromptBlock, applySpecialistCapabilityAllowlist, type MarketplaceRuntimeBundle } from '@/modules/marketplace/marketplaceRuntime';
import { hubCodexMcpTools } from '@/modules/orchestration/hubGuard';
import { isGroupSafeMcpPermissionRequest, isSpecialistAuthorizedPermissionRequest } from '@/agy/AgyAcpSession';
import { GROUP_MEMORY_TOOLS, MEMORY_READS, MEMORY_TOOLS, MEMORY_WRITES, bridgeMemoryTools, memoryTools, runMemoryTool } from './memoryTools';

describe('native memory bridge', () => {
    it('keeps absent capabilities and rollback closed', () => {
        expect(memoryTools(undefined, false)).toEqual([]);
        expect(memoryTools('external-nmem', false)).toEqual([]);
        expect(bridgeMemoryTools(undefined, false)).toEqual([]);
        expect(bridgeMemoryTools(MEMORY_TOOLS.join(','), true)).toEqual(GROUP_MEMORY_TOOLS);
        expect(memoryTools('dual-shadow', false, true)).toEqual(MEMORY_READS);
    });
    it('forwards validated requests without accepting actor overrides or exposing upstream errors', async () => {
        const marketplaceRequest = vi.fn().mockResolvedValue({ items: [] });
        const port = { marketplaceRequest };
        expect((await runMemoryTool(port, 'memory_get', { id: 'id', role: 'admin' })).isError).toBe(true);
        for (const tool of [...MEMORY_WRITES, 'memory_browse'] as const) {
            expect((await runMemoryTool({ ...port, isGroupBot: true }, tool, {})).isError).toBe(true);
        }
        expect(marketplaceRequest).not.toHaveBeenCalled();
        const args = { query: 'test', spaceId: 'shared-all' };
        expect((await runMemoryTool(port, 'memory_search', args)).isError).toBe(false);
        expect(marketplaceRequest).toHaveBeenCalledWith('POST', '/v1/lmc/memory/search', args);
        marketplaceRequest.mockRejectedValueOnce(new Error('private detail'));
        expect((await runMemoryTool(port, 'memory_list_spaces', {})).text).not.toContain('private detail');
    });
    it('isolates the distillation helper from shared sessions and allows only fixed admin actions', async () => {
        const marketplaceRequest = vi.fn().mockResolvedValue({ candidates: [] });
        const admin = { marketplaceRequest, actorRole: 'admin' as const };
        for (const port of [{ marketplaceRequest }, { ...admin, isSharedRuntime: true },
            { ...admin, actorRole: 'member' as const }, { ...admin, isGroupBot: true }]) {
            expect((await runMemoryTool(port, 'memory_distill', { action: 'extract' })).isError).toBe(true);
        }
        for (const args of [{ action: 'commit' }, { action: 'extract', role: 'admin' }, { action: 'import' },
            { action: 'runs', reset_cursor: true }, { action: 'extract', reset_cursor: 'true' },
            { action: 'commit', watermark: 'batch', items: [], reset_cursor: false }]) {
            expect((await runMemoryTool(admin, 'memory_distill', args)).isError).toBe(true);
        }
        expect(marketplaceRequest).not.toHaveBeenCalled();
        expect(bridgeMemoryTools('memory_distill', false)).toEqual([]);
        expect(bridgeMemoryTools('memory_distill', true, true)).toEqual([]);
        for (const args of [{ action: 'extract', limit: 3 }, { action: 'runs' },
            { action: 'extract', limit: 2, reset_cursor: true },
            { action: 'commit', watermark: 'batch', items: [], dryRun: true }]) {
            expect((await runMemoryTool(admin, 'memory_distill', args)).isError).toBe(false);
        }
        expect(marketplaceRequest.mock.calls).toEqual([
            ['POST', '/v1/lmc/memory/distill/extract', { limit: 3 }],
            ['GET', '/v1/lmc/memory/distill/runs'],
            ['POST', '/v1/lmc/memory/distill/extract', { limit: 2, resetCursor: true }],
            ['POST', '/v1/lmc/memory/distill/commit', { watermark: 'batch', items: [], dryRun: true }],
        ]);
    });
    it('never offers distillation to a member and keeps it outside specialist pre-approval', async () => {
        const server = await startHappyServer({ sessionId: 'test' } as Parameters<typeof startHappyServer>[0], null, null,
            { machineId: 'node', cwd: process.cwd(), memoryBackend: 'native', memoryEnabled: true, actorRole: 'member' });
        try { expect(server.toolNames).not.toContain('memory_distill'); } finally { server.stop(); }
        const request = { toolCall: { name: 'mcp__lmc__memory_distill', rawInput: { action: 'extract' } } };
        expect(isSpecialistAuthorizedPermissionRequest(request, {
            mode: 'default', allowedServers: new Set(), nativeMemory: true,
        })).toBe(false);
        expect(hubCodexMcpTools(null, null, ['memory_distill'])).toBeUndefined();
    });

    it('binds shared sessions to the built-in relay with only the selected operation', async () => {
        const marketplaceRequest = vi.fn().mockResolvedValue({ jsonrpc: '2.0', id: 1,
            result: { content: [{ type: 'text', text: '[]' }] } });
        const result = await runMemoryTool({ marketplaceRequest, isSharedRuntime: true }, 'memory_get', { id: 'item' });
        expect(result).toEqual({ text: '[]', isError: false });
        expect(marketplaceRequest).toHaveBeenCalledWith('POST', '/v1/lmc/marketplace/mcp-relay/lmc', {
            jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_get', arguments: { id: 'item' } },
        });
    });
    it('auto-approves only the matching Codex and AGY reads', () => {
        expect(Object.keys(hubCodexMcpTools(null, null, MEMORY_TOOLS)!)).toEqual(MEMORY_READS);
        for (const tool of MEMORY_TOOLS) {
            const request = { toolCall: { name: 'mcp__lmc__' + tool, rawInput: {} } };
            const group = (nativeMemory: boolean) => isGroupSafeMcpPermissionRequest(request,
                new Set(), new Set(), false, { groupSafeOnly: true, nativeMemory });
            expect(group(false), tool).toBe(false);
            expect(group(true), tool).toBe(GROUP_MEMORY_TOOLS.some(t => t === tool));
            expect(isSpecialistAuthorizedPermissionRequest(request, { mode: 'read-only', allowedServers: new Set(), nativeMemory: true }))
                .toBe(MEMORY_READS.some(t => t === tool));
        }
    });
    it.each(['native', 'dual-shadow'] as const)('honors disabled %s memory in prompts', memoryBackend => {
        const bundle = { memoryBackend, memoryEnabled: false, builtinRequiredMcps: ['lmc'],
            catalogDigest: [{ id: 'lmc', name: 'core', description: 'core', kind: 'mcp' as const, enabled: true, category: 'core', requiresConfig: false }] };
        const prompt = renderMarketplaceCatalogPromptBlock(bundle);
        expect(prompt).toContain('Personal Memory Disabled');
        const enabled = { ...bundle, memoryEnabled: true };
        expect(computeMarketplaceCatalogFingerprint(enabled)).not.toBe(computeMarketplaceCatalogFingerprint(bundle));
        const spec = { ...enabled, specialistServiceOnly: true, mcpServers: [], skills: [], workflows: [],
            managedEnv: {}, summary: { activeMcps: [], activeSkills: [], activeWorkflows: [] } } as unknown as MarketplaceRuntimeBundle;
        expect(applySpecialistCapabilityAllowlist(spec, 'lmc').memoryEnabled).toBe(false);
        expect(applySpecialistCapabilityAllowlist(spec, 'nowledge-mem').memoryEnabled).toBe(true);
        expect(prompt).not.toMatch(/memory_(add|list_spaces|search)/);
        expect(renderMarketplaceCatalogPromptBlock({ ...bundle, memoryEnabled: true })).toContain('memory_search');
    });

    it.each([['native', true], ['dual-shadow', true], ['external-nmem', true], ['native', false], ['dual-shadow', false]] as const)(
        'registers the same %s tools (enabled=%s) over Claude HTTP and both stdio entry points', async (memoryBackend, memoryEnabled) => {
        const group = memoryBackend === 'dual-shadow';
        const server = await startHappyServer({ sessionId: 'test' } as Parameters<typeof startHappyServer>[0], null, null,
            { machineId: 'node', cwd: process.cwd(), memoryBackend, memoryEnabled, isGroupBot: group });
        const expected: string[] = memoryEnabled ? [...memoryTools(memoryBackend, group)].sort() : [];
        if (memoryEnabled && !group && memoryBackend !== 'external-nmem') expected.push('memory_distill');
        expected.sort();
        const names = server.toolNames.filter(s => s.startsWith('memory_')).sort();
        try {
            expect(names).toEqual(expected);
            const bridge = resolve('dist/codex/happyMcpStdioBridge.mjs');
            const env = {
                HAPPY_HTTP_MCP_URL: server.url, HAPPY_HTTP_MCP_TOKEN: server.authToken,
                LMC_MCP_MEMORY_TOOLS: names.join(','), LMC_AGY_MCP_MODULE: bridge,
                ...(group ? { LMC_MCP_GROUP_TOOLS: server.toolNames.join(',') } : {}),
            };
            for (const transport of [
                new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: { Authorization: 'Bearer ' + server.authToken } } }),
                new StdioClientTransport({ command: process.execPath, args: [bridge], env }),
                new StdioClientTransport({ command: process.execPath, args: [resolve('scripts/antigravity-mcp.cjs')], env }),
            ]) {
                const client = new Client({ name: 'registry-test', version: '1' });
                try {
                    await client.connect(transport);
                    const result = await client.listTools();
                    expect(result.tools.map(t => t.name).filter(n => n.startsWith('memory_')).sort()).toEqual(expected);
                } finally { await client.close(); }
            }
        } finally { server.stop(); }
    }, 30000);
});
