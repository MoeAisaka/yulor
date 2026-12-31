import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { readTurnAsset } from './botAssets';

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
    const row = { size: BigInt(bytes.length), partCount: 1, parts: [{ size: block.length, index: 0, sha256: hash(block) }],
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
