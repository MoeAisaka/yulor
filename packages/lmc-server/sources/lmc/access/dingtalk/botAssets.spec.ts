import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import type { DigitalSpecialist, SpecialistRun } from '../../specialists/types';
import { BOT_MEDIA_MAX_FILE_BYTES } from './botMedia';
import { completedDmSources, consoleDmReceipt, readScopedDingtalkAsset, readTurnAsset } from './botAssets';

const h = vi.hoisted(() => ({ find: vi.fn(), read: vi.fn(), key: new Uint8Array(32) }));
vi.mock('@/storage/db', () => ({ db: { fileAsset: { findFirst: h.find }, $transaction: (run: Function) => run({}) } }));
vi.mock('@/storage/files', () => ({ isLocalStorage: () => true, readLocalFile: h.read }));
vi.mock('../../auth', () => ({ lmcAuth: {
    withResourceKey: (_tx: unknown, _file: unknown, run: Function) => run(h.key),
} }));

const input = { id: '87749962-1368-48cb-a826-e57a5f034fc1', accountId: 'owner', sessionId: 'group-session', since: 500, directPublication: false };
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function encrypt(bytes: Buffer) {
    const nonce = nacl.randomBytes(24);
    return Buffer.concat([nonce, nacl.secretbox(bytes, nonce, h.key)]);
}

it('only reads turn-scoped encrypted parts and checks both ciphertext and manifest integrity', async () => {
    const bytes = Buffer.from('Name,Count\\nTest,2');
    const block = encrypt(bytes);
    const manifest = { version: 1, id: input.id, size: bytes.length, name: 'data.csv', mimeType: 'text/csv',
        parts: [{ size: bytes.length, sha256: hash(bytes) }] };
    const row = { id: input.id, state: 'ready', keyMode: 'sealed', accountId: input.accountId,
        runtimeSessionId: input.sessionId, createdAt: new Date(500), size: BigInt(bytes.length), partCount: 1, parts: [{ size: block.length, index: 0, sha256: hash(block) }],
        manifest: encrypt(Buffer.from(JSON.stringify(manifest))) };
    h.find.mockResolvedValue(row);
    h.read.mockResolvedValue(block);
    expect(await readTurnAsset(input)).toEqual({ name: 'data.csv', bytes, mimeType: 'text/csv' });
    expect(h.find.mock.calls[0][0].where).toMatchObject({ id: input.id, accountId: input.accountId, state: 'ready',
        createdAt: { gte: new Date(500) }, OR: [{ runtimeSessionId: input.sessionId }] });
    expect(h.read).toHaveBeenCalledWith('assets/' + input.id + '/' + hash(block) + '.enc');
    h.read.mockResolvedValueOnce(Buffer.alloc(block.length));
    expect(await readTurnAsset(input)).toBeNull();
    manifest.parts[0].sha256 = hash(Buffer.from('wrong'));
    row.manifest = encrypt(Buffer.from(JSON.stringify(manifest)));
    expect(await readTurnAsset(input)).toBeNull();
    row.manifest[0] ^= 1;
    expect(await readTurnAsset(input)).toBeNull();
    h.find.mockResolvedValueOnce(null);
    expect(await readTurnAsset({ ...input, directPublication: true })).toBeNull();
    expect(h.find.mock.calls.at(-1)![0].where.OR).toEqual([{ runtimeSessionId: input.sessionId }, { runtimeSessionId: null }]);
    h.find.mockClear();
    expect(await readTurnAsset({ ...input, id: '../other' })).toBeNull();
    expect(h.find).not.toHaveBeenCalled();
});

const spec = { id: 'sp1', serviceAccountId: 'service' } as DigitalSpecialist;
const run = { id: 'r1', specialistId: 'sp1', status: 'completed', triggeredByAccountId: 'caller', sourceSessionId: 'dm',
    sessionId: 'worker', createdAt: 100, completedAt: 200, deliverables: [
        { kind: 'file', label: 'Data', url: '/saved-files/' + input.id },
    ] } as SpecialistRun;
const scope = { accountId: 'service', sessionId: 'worker', since: 100 };

it('only grants recent completed private runs of this caller and source chat, never a group or another service', () => {
    const changes: Partial<SpecialistRun>[] = [
        { triggeredByAccountId: 'other' }, { sourceSessionId: 'other' }, { specialistId: 'sp2' },
        { sessionId: null }, { sessionId: 'dm' }, { status: 'running' }, { status: 'failed' },
        { dingtalkGroupReplyTarget: { conversationId: 'other' } }, { completedAt: null }, { createdAt: 201 },
    ];
    const runs = [run, ...changes.map(change => ({ ...run, ...change }))];
    expect(completedDmSources('caller', 'dm', runs, () => spec, 300)).toEqual([{ run, scope }]);
    expect(completedDmSources('caller', 'dm', runs, () => null, 300)).toEqual([]);
    expect(completedDmSources('caller', 'dm', runs, () => spec, 31 * 60_000)).toEqual([]);
});

it('loads sealed and legacy files through exact scope tuples only, with run time and size fences before storage I/O', async () => {
    const bytes = Buffer.from('verified');
    const block = encrypt(bytes);
    const manifest = { version: 1, id: input.id, size: bytes.length, name: 'report.md', mimeType: 'text/plain',
        parts: [{ size: bytes.length, sha256: hash(bytes) }] };
    const row = { id: input.id, accountId: 'service', runtimeSessionId: 'worker', createdAt: new Date(100), keyMode: 'sealed',
        state: 'ready', size: BigInt(bytes.length), partCount: 1, parts: [{ size: block.length, index: 0, sha256: hash(block) }],
        manifest: encrypt(Buffer.from(JSON.stringify(manifest))) };
    h.find.mockResolvedValue(row);
    h.read.mockResolvedValue(block);
    expect(await readScopedDingtalkAsset(input.id, [scope])).toMatchObject({ bytes });
    expect(h.find.mock.calls.at(-1)![0].where).toMatchObject({ OR: [
        { accountId: 'service', runtimeSessionId: 'worker', createdAt: { gte: new Date(100) } },
    ], keyMode: { in: ['sealed', 'legacy'] }, size: { lte: BigInt(BOT_MEDIA_MAX_FILE_BYTES) } });
    h.find.mockResolvedValueOnce({ ...row, keyMode: 'legacy' });
    expect(await readTurnAsset(input, [scope])).toMatchObject({ bytes });
    h.read.mockClear();
    for (const change of [{ accountId: 'other' }, { runtimeSessionId: 'other' }, { runtimeSessionId: null },
        { createdAt: new Date(99) }, { state: 'draft' }, { keyMode: 'unknown' }, { size: BigInt(BOT_MEDIA_MAX_FILE_BYTES + 1) }]) {
        h.find.mockResolvedValueOnce({ ...row, ...change });
        expect(await readTurnAsset({ ...input, directPublication: true }, [scope,
            { accountId: 'other', sessionId: 'other', since: 60 }])).toBeNull();
    }
    expect(await readTurnAsset(input)).toBeNull();
    expect(h.read).not.toHaveBeenCalled();
    h.find.mockClear();
    expect(await readScopedDingtalkAsset(input.id, [])).toBeNull();
    expect(await readScopedDingtalkAsset('https://other.test/saved-files/' + input.id, [scope])).toBeNull();
    expect(await readScopedDingtalkAsset(input.id, [{ ...scope, sessionId: '' }])).toBeNull();
    expect(h.find).not.toHaveBeenCalled();
});

it('attaches the waking run’s omitted file once, omits earlier receipts, and binds answer links to this DM', async () => {
    const origin = 'https://example.test';
    const sources = completedDmSources('caller', 'dm', [run], () => spec, 300);
    const keys = new Set(['specialist-receipt:r1:completed:-']);
    const receipt = consoleDmReceipt('Ready', origin, 'caller', 'dm', sources, keys);
    expect(receipt.attachments).toHaveLength(1);
    expect(receipt.attachments[0].automatic).toBe(true);
    expect(consoleDmReceipt('Ready', origin, 'caller', 'dm', sources, new Set()).attachments).toHaveLength(0);
    h.find.mockResolvedValue(null);
    await receipt.attachments[0]();
    expect(h.find.mock.calls.at(-1)![0].where.OR).toEqual([{ accountId: 'service', runtimeSessionId: 'worker', createdAt: { gte: new Date(100) } }]);
    const linked = consoleDmReceipt('[Report](' + origin + '/saved-files/' + input.id + ')', origin, 'caller', 'dm', sources, keys);
    expect(linked.text).toBe('[Report](' + origin + '/saved-files/' + input.id + ')');
    expect(linked.attachments[0].assetId).toBe(input.id);
    expect(linked.attachments).toHaveLength(1);
    await linked.attachments[0]();
    expect(h.find.mock.calls.at(-1)![0].where.OR).toMatchObject([
        { accountId: 'caller', OR: [{ runtimeSessionId: 'dm' }] }, { accountId: 'service', runtimeSessionId: 'worker' },
    ]);
});

it('keeps all six DM links even though only four readers are created, and marks long summaries before notification slicing', () => {
    const origin = 'https://example.test';
    const links = Array.from({ length: 6 }, (_, i) => '[Report](' + origin + '/saved-files/' + input.id.slice(0, -1) + i + '?download=1)');
    const receipt = consoleDmReceipt(links.join(' '), origin, 'caller', 'dm', [], new Set());
    expect(receipt.attachments).toHaveLength(4);
    expect(receipt.attachments[0].overflow).toBe(2);
    expect(receipt.text).toBe(links.join(' '));
    const long = consoleDmReceipt('📎'.repeat(2400), origin, 'caller', 'dm', [], new Set());
    expect(long.text).toContain('内容较长，已截断');
    expect(long.text.length).toBeLessThanOrEqual(4000);
});

it('scopes partial files to the exact failed wake and declared deliverable, even when mentioned in the answer', async () => {
    const failed: SpecialistRun = { ...run, status: 'failed', partialResult: true };
    const keys = new Set(['specialist-receipt:r1:failed:-']);
    const sources = completedDmSources('caller', 'dm', [failed], () => spec, 300, keys);
    expect(completedDmSources('caller', 'dm', [failed], () => spec, 300)).toEqual([]);
    expect(completedDmSources('caller', 'dm', [failed], () => spec, 300, new Set(['specialist-receipt:r2:failed:-']))).toEqual([]);
    expect(completedDmSources('other', 'dm', [failed], () => spec, 300, keys)).toEqual([]);
    expect(completedDmSources('caller', 'different', [failed], () => spec, 300, keys)).toEqual([]);
    h.find.mockResolvedValue(null);
    const receipt = consoleDmReceipt('/saved-files/' + input.id + ' /saved-files/' + input.id.slice(0, -1) + '2',
        'https://example.test', 'caller', 'dm', sources, keys);
    expect(receipt.attachments).toHaveLength(2);
    await receipt.attachments[0]();
    expect(h.find.mock.calls.at(-1)![0].where.OR).toContainEqual({ accountId: 'service', runtimeSessionId: 'worker', createdAt: { gte: new Date(100) } });
    await receipt.attachments[1]();
    expect(h.find.mock.calls.at(-1)![0].where.accountId).toBe('caller');
});

it('keeps an explicit DM file available past the notification boundary', () => {
    const url = 'https://example.test/saved-files/' + input.id;
    const receipt = consoleDmReceipt('文'.repeat(3980) + ' [Report](' + url + ')', 'https://example.test', 'caller', 'dm', [], new Set());
    expect(receipt.text).toContain(url);
    expect(receipt.text.length).toBeLessThanOrEqual(4000);
    expect(receipt.attachments[0].assetId).toBe(input.id);
});
