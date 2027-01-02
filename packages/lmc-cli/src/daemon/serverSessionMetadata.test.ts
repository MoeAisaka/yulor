import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { MissingSessionBackoff } from '@/modules/common/missingSessionBackoff';
import { archiveEmptyServerSession, fetchSessionMetadata } from './serverSessionMetadata';
import { decrypt, encrypt } from '@/api/encryption';

vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@/configuration', () => ({ configuration: { serverUrl: 'https://server.test', currentCliVersion: '1.2.261' } }));
vi.mock('@/api/encryption', () => ({
    decodeBase64: (value: string) => Buffer.from(value, 'base64'),
    encodeBase64: (value: Uint8Array) => Buffer.from(value).toString('base64'),
    decrypt: vi.fn(),
    encrypt: vi.fn((_k: Uint8Array, _v: string, data: unknown) => Buffer.from(JSON.stringify(data), 'utf8')),
}));
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }));

beforeEach(() => vi.clearAllMocks());

it('reads only the requested session, without enumerating an account-wide metadata page', async () => {
    const key = new Uint8Array([1, 2, 3]);
    const metadata = { flavor: 'agy', hostPid: 42, agyConversationId: 'native-conversation' };
    vi.mocked(axios.get).mockResolvedValueOnce({ data: { session: { id: 'old-session', metadata: 'ZW5jcnlwdGVk' } } });
    vi.mocked(decrypt).mockReturnValueOnce(metadata);

    expect(await fetchSessionMetadata('old-session', key, 'dataKey', 'test-token')).toEqual(metadata);
    expect(axios.get).toHaveBeenCalledExactlyOnceWith('https://server.test/v1/sessions/old-session', {
        headers: { Authorization: 'Bearer test-token' }, timeout: 10_000,
    });
    expect(decrypt).toHaveBeenCalledWith(key, 'dataKey', Buffer.from('encrypted'));
});

it('keeps the current session when the exact lookup fails', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(new Error('request timed out'));
    expect(await fetchSessionMetadata('session', new Uint8Array(), 'legacy', 'test-token')).toBeNull();
    expect(decrypt).not.toHaveBeenCalled();
});

describe('archiveEmptyServerSession', () => {
    const key = new Uint8Array([1, 2, 3]);
    const emptyMeta = { flavor: 'agy', machineId: 'm1', lifecycleState: 'running', engineAuth: { status: 'required', checkedAt: 10 } };

    it('reversibly archives an inactive zero-message unstarted session with optimistic version check', async () => {
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: { session: { id: 's-empty', active: false, shared: false, seq: 0, metadata: 'ZW5j', metadataVersion: 4 } } })
            .mockResolvedValueOnce({ data: { messages: [] } });
        vi.mocked(decrypt).mockReturnValueOnce(emptyMeta);
        vi.mocked(axios.post).mockResolvedValueOnce({ data: { success: true } });
        const emitMetadataUpdate = vi.fn(async () => ({ result: 'success' }));

        expect(await archiveEmptyServerSession('s-empty', key, 'dataKey', 'tok', { emitMetadataUpdate })).toBe(true);
        expect(emitMetadataUpdate).toHaveBeenCalledTimes(1);
        expect(emitMetadataUpdate).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's-empty',
            expectedVersion: 4,
        }));
        const archivedArg = vi.mocked(encrypt).mock.calls[0]?.[2] as Record<string, unknown>;
        expect(archivedArg).toMatchObject({ lifecycleState: 'archived', archivedBy: 'daemon' });
        expect(axios.post).toHaveBeenCalledWith('https://server.test/v1/sessions/s-empty/archive', {}, expect.any(Object));
    });

    it.each([
        ['active session', { id: 's1', active: true, shared: false, seq: 0, metadata: 'ZW5j', metadataVersion: 1 }],
        ['shared session', { id: 's1', active: false, shared: true, seq: 0, metadata: 'ZW5j', metadataVersion: 1 }],
        ['non-zero seq', { id: 's1', active: false, shared: false, seq: 1, metadata: 'ZW5j', metadataVersion: 1 }],
    ])('fails closed for %s without emitting metadata update', async (_label, session) => {
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { session } });
        const emitMetadataUpdate = vi.fn();
        expect(await archiveEmptyServerSession('s1', key, 'dataKey', 'tok', { emitMetadataUpdate })).toBe(false);
        expect(emitMetadataUpdate).not.toHaveBeenCalled();
    });

    it('fails closed when messages exist, metadata has orchestration/handoff, version mismatches, or update is rejected', async () => {
        const emitMetadataUpdate = vi.fn();

        // Non-empty messages
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: { session: { id: 's1', active: false, shared: false, seq: 0, metadata: 'ZW5j', metadataVersion: 2 } } })
            .mockResolvedValueOnce({ data: { messages: [{ id: 'm1' }] } });
        vi.mocked(decrypt).mockReturnValueOnce(emptyMeta);
        expect(await archiveEmptyServerSession('s1', key, 'dataKey', 'tok', { emitMetadataUpdate })).toBe(false);
        expect(emitMetadataUpdate).not.toHaveBeenCalled();

        // Bound worker orchestration metadata
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { session: { id: 's2', active: false, shared: false, seq: 0, metadata: 'ZW5j', metadataVersion: 2 } } });
        vi.mocked(decrypt).mockReturnValueOnce({ ...emptyMeta, orchestration: { role: 'worker', hub: { sessionId: 'h1' } } });
        expect(await archiveEmptyServerSession('s2', key, 'dataKey', 'tok', { emitMetadataUpdate })).toBe(false);
        expect(emitMetadataUpdate).not.toHaveBeenCalled();

        // Optimistic concurrency version-mismatch (concurrent edit / resume raced in)
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: { session: { id: 's3', active: false, shared: false, seq: 0, metadata: 'ZW5j', metadataVersion: 3 } } })
            .mockResolvedValueOnce({ data: { messages: [] } });
        vi.mocked(decrypt).mockReturnValueOnce(emptyMeta);
        emitMetadataUpdate.mockResolvedValueOnce({ result: 'version-mismatch' });
        expect(await archiveEmptyServerSession('s3', key, 'dataKey', 'tok', { emitMetadataUpdate })).toBe(false);

        // Unauthorized / member session error or network timeout
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: { session: { id: 's4', active: false, shared: false, seq: 0, metadata: 'ZW5j', metadataVersion: 3 } } })
            .mockResolvedValueOnce({ data: { messages: [] } });
        vi.mocked(decrypt).mockReturnValueOnce(emptyMeta);
        emitMetadataUpdate.mockResolvedValueOnce({ result: 'error' });
        expect(await archiveEmptyServerSession('s4', key, 'dataKey', 'tok', { emitMetadataUpdate })).toBe(false);

        vi.mocked(axios.get).mockRejectedValueOnce(new Error('timeout'));
        expect(await archiveEmptyServerSession('s5', key, 'dataKey', 'tok', { emitMetadataUpdate })).toBe(false);
    });
});

it('backs off only polling reads after a missing session, never explicit identity checks', async () => {
    vi.useFakeTimers();
    try {
        const backoff = new MissingSessionBackoff();
        const read = (guard?: MissingSessionBackoff) => fetchSessionMetadata('gone', new Uint8Array(), 'legacy', 'test-token', guard);
        vi.mocked(axios.get).mockRejectedValueOnce({ response: { status: 404 } }).mockRejectedValueOnce(new Error('offline'));
        await read(backoff);
        await read(backoff);
        expect(axios.get).toHaveBeenCalledOnce();
        await read();
        expect(axios.get).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(60_000);
        vi.mocked(axios.get).mockRejectedValueOnce(new Error('offline'));
        await read(backoff);
        expect(backoff.paused).toBe(false);
    } finally { vi.useRealTimers(); }
});
