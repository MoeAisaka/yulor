import { createHash } from 'node:crypto';
import nacl from 'tweetnacl';
import { fileAssetManifestSchema, FILE_ASSET_PART_SIZE, FILE_ASSET_CIPHER_OVERHEAD } from 'lmc-wire';
import { db } from '@/storage/db';
import { isLocalStorage, readLocalFile, s3bucket, s3client } from '@/storage/files';
import { lmcAuth } from '../../auth';
import { BOT_MEDIA_MAX_FILE_BYTES, detectBotMediaMime, type BotMediaFile } from './botMedia';

export type TurnAsset = {
    id: string; accountId: string; sessionId: string; since: number;
    /** An authenticated publication event can bind a legacy unscoped upload in a DM. */
    directPublication: boolean;
};

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const open = (bytes: Uint8Array, key: Uint8Array) =>
    nacl.secretbox.open(bytes.subarray(24), bytes.subarray(0, 24), key);

// Never dereference a model-provided URL, path or share token. Only read this turn's own sealed assets.
export async function readTurnAsset(input: TurnAsset): Promise<BotMediaFile | null> {
    if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input.id)) return null;
    const file = await db.fileAsset.findFirst({
        where: { id: input.id, accountId: input.accountId, state: 'ready', keyMode: { in: ['sealed', 'legacy'] },
            createdAt: { gte: new Date(input.since) }, size: { gt: 0n, lte: BigInt(BOT_MEDIA_MAX_FILE_BYTES) },
            OR: [{ runtimeSessionId: input.sessionId }, ...(input.directPublication ? [{ runtimeSessionId: null }] : [])] },
        include: { parts: { orderBy: { index: 'asc' } } },
    });
    if (!file?.manifest || file.parts.length !== file.partCount || file.partCount !== Math.ceil(Number(file.size) / FILE_ASSET_PART_SIZE)) return null;
    const blocks: Buffer[] = [];
    for (const part of file.parts) {
        const size = Math.min(FILE_ASSET_PART_SIZE, Number(file.size) - blocks.length * FILE_ASSET_PART_SIZE);
        if (part.index !== blocks.length || !/^[a-f0-9]{64}$/.test(part.sha256) || part.size !== size + FILE_ASSET_CIPHER_OVERHEAD) return null;
        const path = 'assets/' + input.id + '/' + part.sha256 + '.enc';
        let block: Buffer;
        if (isLocalStorage()) block = await readLocalFile(path);
        else {
            const chunks: Buffer[] = [];
            let n = 0;
            for await (const chunk of await s3client.getObject(s3bucket, path)) {
                n += chunk.length;
                if (n > part.size) return null;
                chunks.push(Buffer.from(chunk));
            }
            block = Buffer.concat(chunks);
        }
        if (block.length !== part.size || digest(block) !== part.sha256) return null;
        blocks.push(block);
    }
    const manifestBytes = file.manifest;
    return db.$transaction(tx => lmcAuth.withResourceKey(tx, file, key => {
        const raw = open(manifestBytes, key);
        if (!raw) return null;
        let manifest;
        try { manifest = fileAssetManifestSchema.parse(JSON.parse(Buffer.from(raw).toString('utf8'))); }
        catch { return null; }
        if (manifest.id !== input.id || manifest.size !== Number(file.size) || manifest.parts.length !== blocks.length) return null;
        const parts: Uint8Array[] = [];
        for (const [i, block] of blocks.entries()) {
            const bytes = open(block, key);
            if (!bytes || bytes.length !== manifest.parts[i].size || digest(bytes) !== manifest.parts[i].sha256) return null;
            parts.push(bytes);
        }
        const bytes = Buffer.concat(parts);
        return { bytes, name: manifest.name, mimeType: detectBotMediaMime(bytes, manifest.name) };
    }));
}
