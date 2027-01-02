import { createHash } from 'node:crypto';
import nacl from 'tweetnacl';
import { fileAssetManifestSchema, FILE_ASSET_PART_SIZE, FILE_ASSET_CIPHER_OVERHEAD } from 'lmc-wire';
import { boundDmReceipt, MAX_RECEIPT_ASSETS, mobileAnswer, savedFileReferences, type BotAttachment } from './botPresentation';
import { specialistFileIds } from '../../specialists/groupReceipt';
import type { DigitalSpecialist, SpecialistRun } from '../../specialists/types';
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

export type DingtalkAssetScope = { accountId: string; sessionId: string; since: number };

// Pair each service account with its own execution session and start time. Never
// combine independent account/session lists, or trust scopes supplied in messages.
export function completedDmSources(accountId: string, sessionId: string, runs: readonly SpecialistRun[],
    lookup: (id: string) => DigitalSpecialist | null, now = Date.now(), wakeKeys?: ReadonlySet<string>) {
    return runs.filter(run => (run.status === 'completed' || (run.status === 'failed' && run.partialResult
        && wakeKeys?.has('specialist-receipt:' + run.id + ':failed:-'))) && !run.dingtalkGroupReplyTarget
        && run.sourceSessionId === sessionId && run.triggeredByAccountId === accountId
        && run.sessionId && run.sessionId !== sessionId && run.createdAt > 0
        && run.completedAt && run.completedAt >= run.createdAt && run.completedAt <= now
        && now - run.completedAt <= 30 * 60_000)
        .sort((a, b) => b.completedAt! - a.completedAt!)
        .flatMap(run => {
            const specialist = lookup(run.specialistId);
            if (!specialist?.serviceAccountId || specialist.id !== run.specialistId) return [];
            return [{ run, scope: { accountId: specialist.serviceAccountId, sessionId: run.sessionId!, since: run.createdAt } }];
        });
}

/** Resolve links in the final answer plus files omitted from the current specialist wake(s).
 * A stale receipt from another request in this chat must not re-send its attachments. */
export function consoleDmReceipt(body: string, origin: string, accountId: string, sessionId: string,
    sources: ReturnType<typeof completedDmSources>, wakeKeys: ReadonlySet<string>) {
    const { ids, text } = savedFileReferences(mobileAnswer(body), origin);
    const reads = new Map<string, BotAttachment>();
    const waking = sources.filter(({ run }) => wakeKeys.has('specialist-receipt:' + run.id + ':' + run.status + ':-'));
    for (const id of ids.slice(0, MAX_RECEIPT_ASSETS)) {
        // A partial receipt authorizes only the files explicitly registered on that exact run.
        const scopes = sources.filter(s => s.run.status === 'completed' || (waking.includes(s)
            && specialistFileIds(s.run.deliverables, origin).includes(id))).map(s => s.scope);
        const read = () => readTurnAsset({ id, accountId, sessionId, since: 0, directPublication: false }, scopes);
        reads.set(id, Object.assign(read, { assetId: id }));
    }
    const seen = new Set(ids);
    for (const { run, scope } of waking) {
        for (const id of specialistFileIds(run.deliverables, origin)) {
            if (seen.has(id)) continue;
            seen.add(id);
            if (reads.size < MAX_RECEIPT_ASSETS)
                reads.set(id, Object.assign(() => readScopedDingtalkAsset(id, [scope]), { automatic: true }));
        }
    }
    // The generic notification service slices text to 4000 units.
    const attachments = [...reads.values()];
    if (seen.size > attachments.length) attachments[0].overflow = seen.size - attachments.length;
    return { text: boundDmReceipt(text, origin), attachments };
}

export function readTurnAsset(input: TurnAsset, authorizedScopes: readonly DingtalkAssetScope[] = []) {
    return readAsset(input.id, authorizedScopes, input);
}

export function readScopedDingtalkAsset(id: string, authorizedScopes: readonly DingtalkAssetScope[]) {
    return readAsset(id, authorizedScopes);
}

// Never dereference a model-provided URL, path or share token.
async function readAsset(id: string, scopes: readonly DingtalkAssetScope[], own?: TurnAsset): Promise<BotMediaFile | null> {
    if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) return null;
    const valid = (scope: DingtalkAssetScope) => scope.accountId && scope.sessionId
        && Number.isSafeInteger(scope.since) && scope.since >= 0;
    if ((own && !valid(own)) || (!own && !scopes.length) || scopes.some(s => !valid(s) || !s.since)) return null;
    const caller = own && { accountId: own.accountId, createdAt: { gte: new Date(own.since) },
        OR: [{ runtimeSessionId: own.sessionId }, ...(own.directPublication ? [{ runtimeSessionId: null }] : [])] };
    const access = caller && !scopes.length ? caller : { OR: [
        ...(caller ? [caller] : []),
        ...scopes.map(s => ({ accountId: s.accountId, runtimeSessionId: s.sessionId, createdAt: { gte: new Date(s.since) } })),
    ] };
    const file = await db.fileAsset.findFirst({
        where: { id, ...access, state: 'ready', keyMode: { in: ['sealed', 'legacy'] },
            size: { gt: 0n, lte: BigInt(BOT_MEDIA_MAX_FILE_BYTES) } },
        include: { parts: { orderBy: { index: 'asc' } } },
    });
    if (!file?.manifest || file.parts.length !== file.partCount || file.partCount !== Math.ceil(Number(file.size) / FILE_ASSET_PART_SIZE)) return null;
    if (file.id !== id || file.state !== 'ready' || (file.keyMode !== 'sealed' && file.keyMode !== 'legacy')) return null;
    const matches = (scope: DingtalkAssetScope) => file.accountId === scope.accountId
        && file.runtimeSessionId === scope.sessionId && file.createdAt.getTime() >= scope.since;
    const callerMatch = own && (matches(own) || (own.directPublication && file.runtimeSessionId === null
        && file.accountId === own.accountId && file.createdAt.getTime() >= own.since));
    if (!callerMatch && !scopes.some(matches)) return null;
    if (file.size <= 0n || file.size > BigInt(BOT_MEDIA_MAX_FILE_BYTES)) return null;
    const blocks: Buffer[] = [];
    for (const part of file.parts) {
        const size = Math.min(FILE_ASSET_PART_SIZE, Number(file.size) - blocks.length * FILE_ASSET_PART_SIZE);
        if (part.index !== blocks.length || !/^[a-f0-9]{64}$/.test(part.sha256) || part.size !== size + FILE_ASSET_CIPHER_OVERHEAD) return null;
        const path = 'assets/' + id + '/' + part.sha256 + '.enc';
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
        if (manifest.id !== id || manifest.size !== Number(file.size) || manifest.parts.length !== blocks.length) return null;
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
