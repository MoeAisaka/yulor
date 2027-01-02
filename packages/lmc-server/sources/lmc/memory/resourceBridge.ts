import { db } from '@/storage/db';
import { onPublicIndexChange, publicIndexSource } from '../resourceHub/nativeStore';
import { memoryBackend } from './config';
import { changed } from './embeddings';
import { lockPublicationSpace } from './publication';
import { resourceFields } from './resourceProjection';
import { guardCopy, unitData } from './store';
import { MemoryError } from './types';

export async function syncResources(dryRun = false) {
    if (await memoryBackend() === 'external-nmem') throw new MemoryError(409, 'native_memory_disabled');
    const startedAt = new Date();
    const targetSpaceId = 'shared-all';
    const sourceKind = 'resource_hub';
    const index: string[] = [];
    const result = await db.$transaction(async tx => {
        if (!dryRun) await lockPublicationSpace(tx);
        const { resources, totalResources } = publicIndexSource();
        const stats = { totalResources, eligiblePublic: resources.length, created: 0, updated: 0,
            unchanged: 0, archived: 0, blocked: 0, changed: 0 };
        const prior = await tx.lmcMemoryUnit.findMany({
            where: { spaceId: targetSpaceId, sourceKind },
            select: { id: true, sourceRef: true, contentHash: true, labelsJson: true, lifecycleState: true },
        });
        const stale = new Map(prior.map(row => [row.sourceRef, row]));
        for (const resource of resources) {
            const fields = resourceFields(resource);
            if (!fields) { stats.blocked++; continue; }
            const old = stale.get(fields.sourceRef);
            try {
                const data = unitData(targetSpaceId, fields);
                if (old?.lifecycleState === 'active' && old.contentHash === data.contentHash && old.labelsJson === data.labelsJson) {
                    stats.unchanged++;
                } else {
                    // Check raw source fields before adding navigation and taxonomy text.
                    for (const value of [resource.description, resource.conclusion, data.content]) {
                        if (value) await guardCopy(tx, targetSpaceId, value);
                    }
                    if (old) stats.updated++;
                    else stats.created++;
                    if (!dryRun) {
                        const row = old ? await tx.lmcMemoryUnit.update({ where: { id: old.id },
                            data: { ...data, lifecycleState: 'active' } })
                            : await tx.lmcMemoryUnit.create({ data: { ...data, sourceKind } });
                        if (old) await tx.lmcMemoryEmbedding.deleteMany({ where: { memoryId: old.id } });
                        index.push(row.id);
                    }
                }
                stale.delete(fields.sourceRef);
            } catch (e) {
                if (!(e instanceof MemoryError && e.message === 'memory_privacy_blocked')) throw e;
                stats.blocked++;
            }
        }
        const ids = [...stale.values()].filter(row => row.lifecycleState !== 'archived').map(row => row.id);
        stats.archived = ids.length;
        stats.changed = stats.created + stats.updated + stats.archived;
        if (!dryRun && ids.length) {
            await tx.lmcMemoryUnit.updateMany({ where: { id: { in: ids } }, data: { lifecycleState: 'archived' } });
            await tx.lmcMemoryEmbedding.deleteMany({ where: { memoryId: { in: ids } } });
        }
        if (!dryRun && stats.changed) await tx.lmcMemoryWorkingSnapshot.deleteMany({ where: { spaceId: targetSpaceId } });
        const run = await tx.lmcMemoryDistillRun.create({ data: { jobKind: 'resource_sync', targetSpaceId,
            status: dryRun ? 'dry_run' : 'completed', statsJson: JSON.stringify(stats), startedAt, finishedAt: new Date() } });
        return { status: 'ok', ...stats, runId: run.id };
    }, { isolationLevel: 'ReadCommitted', timeout: 60000 });
    if (!dryRun && result.archived) changed(targetSpaceId);
    for (const id of index) changed(targetSpaceId, id);
    return result;
}

// Coalesce bursts, including writes that arrive while reconciliation is awaiting SQL.
export function attachResourceBridge() {
    let running = false;
    let pending = false;
    async function drain() {
        while (pending) {
            pending = false;
            try { await syncResources(); }
            catch (error) {
                if (!(error instanceof MemoryError && error.message === 'native_memory_disabled')) {
                    console.warn('Resource memory index sync failed. Retry with resource-hub/resync.');
                }
            }
        }
        running = false;
    }
    const unsubscribe = onPublicIndexChange(() => {
        pending = true;
        if (!running) {
            running = true;
            queueMicrotask(() => void drain());
        }
    });
    return () => { unsubscribe(); pending = false; };
}
