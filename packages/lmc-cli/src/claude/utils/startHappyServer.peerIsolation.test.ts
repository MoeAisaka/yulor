import { describe, expect, it, vi } from 'vitest';
import { createMcpServer } from './startHappyServer';
import type { AgentMailClient, DirectoryEntry } from '@/modules/agentMail/agentMail';
import type { YulorToolPort } from '@/modules/yulor/tools';

async function callTool(mcp: ReturnType<typeof createMcpServer>, name: string, args: Record<string, unknown> = {}) {
    const tools = (mcp as any)._registeredTools as Record<string, { handler: (input: any, extra: any) => Promise<any> }>;
    const tool = tools[name];
    if (!tool) throw new Error(`Tool ${name} not registered`);
    return tool.handler(args, {});
}

function makeMail(entries: DirectoryEntry[], opts?: { failChecked?: boolean }): AgentMailClient {
    return {
        list: vi.fn(async () => (opts?.failChecked ? [] : entries)),
        listChecked: vi.fn(async () => (opts?.failChecked ? { ok: false as const } : { ok: true as const, entries })),
        send: vi.fn(async () => ({ ok: true as const, id: 'm1' })),
    } as unknown as AgentMailClient;
}

function makeYulorPort(entries: DirectoryEntry[]): YulorToolPort {
    return {
        sessionId: 'self',
        sessionTitle: () => 'Current',
        machineId: () => 'm1',
        webappUrl: 'https://yulor.example',
        kv: { get: async () => null, put: async () => ({ version: 1 }) } as any,
        listDirectorySessions: vi.fn(async () => entries),
        sendMail: vi.fn(async () => ({ ok: true })),
        readLocalQuota: vi.fn(async () => null),
        queryUsage: vi.fn(async () => ({})),
        fetchMachines: vi.fn(async () => []),
        fetchPublishedFiles: vi.fn(async () => []),
        marketplaceRequest: vi.fn(async () => ({})),
        sendNotification: vi.fn(async () => ({ ok: true })),
    } as unknown as YulorToolPort;
}

const sampleEntries: DirectoryEntry[] = [
    { sessionId: 'peer-open', active: true, updatedAt: '2026-12-23T00:00:00.000Z', descriptor: { machine: 'm1', engine: 'Antigravity', title: 'Open Peer', path: '/a' } },
    { sessionId: 'peer-priv', active: true, updatedAt: '2026-12-23T00:00:00.000Z', descriptor: { machine: 'm1', engine: 'Antigravity', title: 'Private Peer', path: '/b', isolated: true } },
    { sessionId: 'peer-offline-priv', active: false, updatedAt: '2026-12-23T00:00:00.000Z', descriptor: { machine: 'm1', engine: 'Antigravity', title: 'Stale Offline', path: '/c' } },
    { sessionId: 'bound-worker', active: true, updatedAt: '2026-12-23T00:00:00.000Z', descriptor: { machine: 'm1', engine: 'Claude', title: 'Worker', path: '/d', role: 'worker', isolated: true } },
];

describe('startHappyServer bidirectional peer isolation gates', () => {
    it('blocks isolated targets (directory & offline local metadata), fails closed on directory errors, and keeps bound hub-worker open', async () => {
        const mail = makeMail(sampleEntries);
        const otherReader = vi.fn(async () => ({ entries: [{ seq: 1, body: { role: 'user', content: { type: 'text', text: 'hello' } } }], hasMore: false }));
        const mcp = createMcpServer(
            async () => ({ success: true }),
            mail,
            null,
            otherReader,
            (id) => (id === 'bound-worker' ? 'worker' : null),
            null,
            { metadata: () => ({ path: '/a', host: 'm1' }) as any } as any,
            () => otherReader,
            null,
            null,
            makeYulorPort(sampleEntries),
            null,
            {
                inspectTargetIsolation: async (id) => (id === 'peer-offline-priv' ? 'isolated' : 'allowed'),
            },
        );

        // list_sessions hides isolated non-bound peer but keeps open peer and bound worker.
        const listed = await callTool(mcp, 'list_sessions', {});
        expect(listed.content[0].text).toContain('peer-open');
        expect(listed.content[0].text).toContain('bound-worker');
        expect(listed.content[0].text).not.toContain('peer-priv');

        // send_to_session blocks directory-isolated and offline-metadata-isolated targets, allows open & bound.
        expect((await callTool(mcp, 'send_to_session', { sessionId: 'peer-priv', text: 'hi' })).isError).toBe(true);
        expect((await callTool(mcp, 'send_to_session', { sessionId: 'peer-offline-priv', text: 'hi' })).isError).toBe(true);
        expect((await callTool(mcp, 'send_to_session', { sessionId: 'peer-open', text: 'hi' })).isError).toBe(false);
        expect((await callTool(mcp, 'send_to_session', { sessionId: 'bound-worker', text: 'hi' })).isError).toBe(false);

        // read_session_transcript & recall_interactive_block block isolated targets (including offline local metadata).
        expect((await callTool(mcp, 'read_session_transcript', { session_id: 'peer-priv' })).isError).toBe(true);
        expect((await callTool(mcp, 'read_session_transcript', { session_id: 'peer-offline-priv' })).isError).toBe(true);
        expect((await callTool(mcp, 'recall_interactive_block', { id: 'b1', session_id: 'peer-priv' })).isError).toBe(true);
        expect((await callTool(mcp, 'recall_interactive_block', { id: 'b1', session_id: 'peer-offline-priv' })).isError).toBe(true);
        expect((await callTool(mcp, 'read_session_transcript', { session_id: 'peer-open' })).isError).toBe(false);

        // Fail-closed when directory check fails.
        const failMail = makeMail([], { failChecked: true });
        const failMcp = createMcpServer(
            async () => ({ success: true }),
            failMail,
            null,
            otherReader,
            () => null,
            null,
            { metadata: () => ({ path: '/a', host: 'm1' }) as any } as any,
            () => otherReader,
            null,
            null,
            makeYulorPort([]),
            null,
        );
        expect((await callTool(failMcp, 'send_to_session', { sessionId: 'peer-open', text: 'hi' })).isError).toBe(true);
        expect((await callTool(failMcp, 'read_session_transcript', { session_id: 'peer-open' })).isError).toBe(true);
    });

    it('blocks isolated or PIN-locked callers from listing peers, searching, recaps, sending, and reading peer transcripts', async () => {
        const mail = makeMail(sampleEntries);
        const otherReader = vi.fn(async () => ({ entries: [], hasMore: false }));
        const mcp = createMcpServer(
            async () => ({ success: true }),
            mail,
            null,
            otherReader,
            (id) => (id === 'bound-worker' ? 'worker' : null),
            null,
            { metadata: () => ({ path: '/a', host: 'm1', peerCollaborationLocked: true }) as any } as any,
            () => otherReader,
            null,
            null,
            makeYulorPort(sampleEntries),
            null,
        );

        const listed = await callTool(mcp, 'list_sessions', {});
        expect(listed.content[0].text).not.toContain('peer-open');
        expect(listed.content[0].text).toContain('bound-worker');
        expect((await callTool(mcp, 'send_to_session', { sessionId: 'peer-open', text: 'hi' })).isError).toBe(true);
        expect((await callTool(mcp, 'read_session_transcript', { session_id: 'peer-open' })).isError).toBe(true);
        expect((await callTool(mcp, 'search_sessions', {})).isError).toBe(true);
        expect((await callTool(mcp, 'get_workspace_recap', {})).isError).toBe(true);
        expect((await callTool(mcp, 'get_reflect_recap', {})).isError).toBe(true);
        expect((await callTool(mcp, 'team_liaison', { action: 'directory' })).isError).toBe(true);
        expect((await callTool(mcp, 'executive_intel_search', { query: 'test' })).isError).toBe(true);
        // Reading own transcript still works cleanly.
        expect((await callTool(mcp, 'read_session_transcript', {})).isError).toBe(false);
    });

    it('allows executive confidential sessions to run executive_intel_search and read-only resource_hub_sync while staying isolated from peer sessions', async () => {
        const mail = makeMail(sampleEntries);
        const requests: string[] = [];
        const port = {
            ...makeYulorPort(sampleEntries),
            marketplaceRequest: async (method: string, path: string) => {
                requests.push(`${method} ${path}`);
                return { ok: true };
            },
        };
        const mcp = createMcpServer(
            async () => ({ success: true }),
            mail,
            null,
            null,
            () => null,
            null,
            { metadata: () => ({ path: '/a', host: 'm1', confidential: { mode: 'executive' } }) as any } as any,
            null,
            null,
            null,
            port as any,
            null,
            { isConfidential: true },
        );

        expect((await callTool(mcp, 'executive_intel_search', { sources: ['member_sessions'], member: '张三' })).isError).toBe(false);
        expect((await callTool(mcp, 'resource_hub_sync', { action: 'search', query: '周报' })).isError).toBe(false);
        expect((await callTool(mcp, 'resource_hub_sync', { action: 'auto_sync_html', file_path: '/tmp/a.html', stage: 'final' })).isError).toBe(true);
        expect(requests.some((r) => r.startsWith('GET /v1/lmc/executive/intelligence'))).toBe(true);
    });
});

it('keeps a native group on exactly four shared reads even with an admin host', async () => {
    const port = makeYulorPort([]);
    const server = createMcpServer(async () => ({ success: true }), null, null, null, undefined,
        null, null, null, null, null, port, null, { role: 'admin', memoryBackend: 'native', isGroupBot: true });
    try {
        const tools = (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
        expect(Object.keys(tools).filter(s => s.startsWith('memory_')).sort()).toEqual([
            'memory_context_bundle', 'memory_get', 'memory_list_spaces', 'memory_search',
        ]);
        await callTool(server, 'memory_list_spaces');
        expect(port.marketplaceRequest).toHaveBeenCalledWith('POST', '/v1/lmc/marketplace/mcp-relay/lmc', {
            jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_list_spaces', arguments: {} },
        });
    } finally { await server.close(); }
});
