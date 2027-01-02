import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ token: 'web-token' as string | null }));
vi.mock('./serverConfig', () => ({ getServerUrl: () => 'https://example.test' }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => (session.token ? { token: session.token, secret: 's' } : null) } }));

import * as api from './apiMemory';
import { isMemoryAborted, MemoryApiError } from './apiMemory';

const request = vi.fn();
const answer = (body: unknown, status = 200) => request.mockResolvedValueOnce(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
/** What the last call sent, the way the server's routes read it. */
const sent = () => {
    const [url, init] = request.mock.calls.at(-1)!;
    return [init.method, url.replace('https://example.test/v1/lmc/memory/', ''), init.body === undefined ? undefined : JSON.parse(init.body)];
};

beforeEach(() => { session.token = 'web-token'; request.mockReset(); vi.stubGlobal('fetch', request); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the memory client', () => {
    it('sends each call to the route and in the shape the server takes', async () => {
        const calls: [() => Promise<unknown>, unknown, unknown[]][] = [
            [() => api.listMemorySpaces(), { spaces: [] }, ['GET', 'spaces', undefined]],
            [() => api.createMemorySubspace('lab'), { spaces: [] }, ['POST', 'spaces', { subspace: 'lab' }]],
            [() => api.getWorkingMemory(), { snapshots: [], items: [] }, ['POST', 'context-bundle', { limit: 1 }]],
            [() => api.getWorkingMemory('dept:42'), { snapshots: [], items: [] }, ['POST', 'context-bundle', { spaceId: 'dept:42', limit: 1 }]],
            [() => api.updateWorkingMemory('personal:a', { summary: 's', highlights: ['h'] }), {}, ['PUT', 'spaces/personal%3Aa/working-memory', { summary: 's', highlights: ['h'] }]],
            [() => api.searchMemories({ query: 'q', labels: ['a'], includeSuperseded: true }), { items: [] }, ['POST', 'search', { query: 'q', labels: ['a'], includeSuperseded: true }]],
            [() => api.browseMemories({ spaceId: 's', cursor: 'c' }), { items: [] }, ['POST', 'browse', { spaceId: 's', cursor: 'c' }]],
            [() => api.getMemoryById({ id: 'm', spaceId: 's' }), {}, ['POST', 'get', { id: 'm', spaceId: 's' }]],
            [() => api.addMemory({ title: 't', content: 'c', spaceId: 's' }), {}, ['POST', 'memories', { title: 't', content: 'c', spaceId: 's' }]],
            [() => api.updateMemory({ id: 'm', spaceId: 's', patch: { title: 't' } }), {}, ['PATCH', 'memories', { id: 'm', spaceId: 's', patch: { title: 't' } }]],
            [() => api.archiveMemory('m', 's'), {}, ['PATCH', 'memories', { id: 'm', spaceId: 's', patch: { lifecycleState: 'archived' } }]],
            [() => api.restoreArchivedMemory('m', 's'), {}, ['PATCH', 'memories', { id: 'm', spaceId: 's', patch: { lifecycleState: 'active' } }]],
            [() => api.evolveMemory({ id: 'm', spaceId: 's', relation: 'enriches', memory: { title: 't', content: 'c' } }), {}, ['POST', 'evolve', { id: 'm', spaceId: 's', relation: 'enriches', memory: { title: 't', content: 'c' } }]],
            [() => api.listMcpTokens(), { tokens: [] }, ['GET', 'mcp-tokens', undefined]],
            [() => api.listMcpTokens('service'), { tokens: [] }, ['GET', 'mcp-tokens/service', undefined]],
            [() => api.createPersonalMcpToken({ name: 'n', expiresInDays: 30 }), {}, ['POST', 'mcp-tokens', { name: 'n', expiresInDays: 30 }]],
            [() => api.createServiceMcpToken({ name: 'n', ownSpaceId: 'bot', readOnlySpaceIds: ['shared-all'] }), {}, ['POST', 'mcp-tokens/service', { name: 'n', ownSpaceId: 'bot', readOnlySpaceIds: ['shared-all'] }]],
            [() => api.revokeMcpToken({ id: 'k', tokenKind: 'personal' }), { revoked: true }, ['DELETE', 'mcp-tokens/k', undefined]],
            [() => api.revokeMcpToken({ id: 'k', tokenKind: 'service' }), { revoked: true }, ['DELETE', 'mcp-tokens/service/k', undefined]],
            [() => api.getMemoryConfig(), {}, ['GET', 'config', undefined]],
            [() => api.updateMemoryConfig({ memoryBackend: 'dual-shadow' }), {}, ['PUT', 'config', { memoryBackend: 'dual-shadow' }]],
            [() => api.importFromNmem({ spaceId: 's', sourceSpaceId: 'default', dryRun: true, memories: [] }), {}, ['POST', 'import', { spaceId: 's', sourceSpaceId: 'default', dryRun: true, memories: [] }]],
            [() => api.exportMemoryBackup('personal:a'), {}, ['GET', 'export?spaceId=personal%3Aa', undefined]],
            [() => api.restoreMemoryBackup('{"format":"x"}'), {}, ['POST', 'restore', { format: 'x' }]],
            [() => api.resyncResourceHubToMemory(true), {}, ['POST', 'resource-hub/resync', { dryRun: true }]],
            [() => api.listDistillRuns(5), { runs: [] }, ['GET', 'distill/runs?limit=5', undefined]],
            [() => api.runShadowCompare({ queries: ['q'], spaceId: 's', limit: 5 }), {}, ['POST', 'shadow-compare', { queries: ['q'], spaceId: 's', limit: 5 }]],
        ];
        for (const [call, body, expected] of calls) {
            answer(body);
            await call();
            expect(sent()).toEqual(expected);
        }
        expect(request.mock.calls.every(([, init]) => init.headers.Authorization === 'Bearer web-token' && init.cache === 'no-store')).toBe(true);
    });

    it('hands over the reasons the privacy check gave', async () => {
        answer({ error: 'memory_privacy_blocked', reasons: ['secret', 7], recordId: 'r1' }, 422);
        await expect(api.addMemory({ title: 't', content: 'c' })).rejects.toMatchObject({ status: 422, code: 'memory_privacy_blocked', reasons: ['secret'], recordId: 'r1' });
        answer('<html>bad gateway</html>', 502);
        await expect(api.listMemorySpaces()).rejects.toMatchObject({ status: 502, code: 'unknown' });
    });

    it('keeps the address and the token out of a failure', async () => {
        request.mockRejectedValueOnce(new TypeError('Failed to fetch https://example.test web-token'));
        const failure = await api.listMemorySpaces().catch((error) => error);
        expect(failure).toMatchObject({ status: 0, code: 'network' });
        expect(String(failure)).not.toMatch(/example|web-token/);
    });

    it('drops an answer nobody waits for, or that belongs to another account', async () => {
        const controller = new AbortController();
        request.mockImplementationOnce(async () => { controller.abort(); return new Response('{"items":[]}'); });
        expect(isMemoryAborted(await api.searchMemories({}, controller.signal).catch((error) => error))).toBe(true);
        request.mockImplementationOnce(async () => { session.token = 'someone-else'; return new Response('{"spaces":[]}'); });
        expect(isMemoryAborted(await api.listMemorySpaces().catch((error) => error))).toBe(true);
        session.token = null;
        await expect(api.listMemorySpaces()).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('walks the whole index queue and waits while the server is busy', async () => {
        vi.useFakeTimers();
        answer({ queued: 2, nextCursor: 'b' }); answer({ queued: 0, nextCursor: 'b' }); answer({ queued: 1, nextCursor: null });
        const progress = vi.fn();
        const total = api.reindexMemoryEmbeddings(['s'], { onProgress: progress });
        await vi.advanceTimersByTimeAsync(1_100);
        expect(await total).toBe(3);
        expect(sent()).toEqual(['POST', 'reindex-embeddings', { spaceId: 's', cursor: 'b' }]);
        expect(progress.mock.calls.flat()).toEqual([2, 2, 3]);
    });

    it('stops indexing at once when nobody waits or another account signs in', async () => {
        vi.useFakeTimers();
        const controller = new AbortController();
        answer({ queued: 0, nextCursor: 'b' });
        const left = api.reindexMemoryEmbeddings(['s', 't'], { signal: controller.signal }).catch((error) => error);
        await vi.advanceTimersByTimeAsync(10);
        controller.abort();
        expect(isMemoryAborted(await left)).toBe(true);
        answer({ queued: 0, nextCursor: 'b' });
        const switched = api.reindexMemoryEmbeddings(['s', 't']).catch((error) => error);
        await vi.advanceTimersByTimeAsync(10);
        session.token = 'someone-else';
        await vi.advanceTimersByTimeAsync(1_100);
        expect(isMemoryAborted(await switched)).toBe(true);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('commits a remote preview by its token, for the named records, without a key', async () => {
        answer({});
        await api.importFromNmem({ spaceId: 's', sourceSpaceId: 'default', dryRun: false, remote: { baseUrl: 'https://old.test' }, previewToken: 'tok', previewDigest: 'd'.repeat(64), overwriteRecordIds: ['a'] });
        expect(sent()[2]).toEqual({ spaceId: 's', sourceSpaceId: 'default', dryRun: false, remote: { baseUrl: 'https://old.test' }, previewToken: 'tok', previewDigest: 'd'.repeat(64), overwriteRecordIds: ['a'] });
    });

    it('knows a closed door from a passing failure', () => {
        const lost = (status: number, code: string) => api.isMemoryAccessLost(new MemoryApiError(status, code));
        expect([lost(401, 'unauthorized'), lost(403, 'memory_forbidden'), lost(409, 'native_memory_disabled')]).toEqual([true, true, true]);
        expect([lost(409, 'memory_conflict'), lost(404, 'memory_not_found'), lost(0, 'network'), lost(500, 'unknown')]).toEqual([false, false, false, false]);
    });

    it('is an error of its own kind', () => expect(new MemoryApiError(409, 'memory_conflict')).toBeInstanceOf(Error));
});
