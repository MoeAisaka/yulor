import { describe, expect, it } from 'vitest';
import type { KvClient } from '@/modules/yulor/routines';
import {
    runListReviewItems,
    runPostReviewItem,
    runResolveReviewItem,
} from './reviewQueueTools';

function createMemoryKv(opts: { conflictOnce?: boolean } = {}): KvClient {
    const store = new Map<string, { value: string; version: number }>();
    let shouldConflict = opts.conflictOnce ?? false;
    return {
        async get(key) {
            return store.get(key) ?? null;
        },
        async set(key, value, expectedVersion) {
            const current = store.get(key);
            const curVer = current ? current.version : -1;
            if (shouldConflict) {
                shouldConflict = false;
                return {
                    ok: false,
                    conflict: true,
                    currentVersion: curVer,
                    currentValue: current?.value ?? null,
                };
            }
            if (curVer !== expectedVersion) {
                return {
                    ok: false,
                    conflict: true,
                    currentVersion: curVer,
                    currentValue: current?.value ?? null,
                };
            }
            if (value === null) {
                store.delete(key);
                return { ok: true, version: curVer + 1 };
            }
            const nextVer = curVer + 1;
            store.set(key, { value, version: nextVer });
            return { ok: true, version: nextVer };
        },
    };
}

describe('reviewQueueTools', () => {
    it('posts, lists, retries CAS conflicts, and resolves review items', async () => {
        const kv = createMemoryKv({ conflictOnce: true });
        const ctx = {
            kv,
            sessionId: 'sess-primary-1',
            sessionTitle: () => 'Release pipeline verification',
            machineId: () => 'machine-a',
            scope: () => 'default',
        };

        const post = await runPostReviewItem(ctx, {
            title: 'Approve staging deploy',
            summary: 'All unit checks passed.',
            kind: 'approval',
            priority: 'high',
            action_hint: 'Confirm rollout',
        });
        expect(post.isError).toBe(false);
        const posted = JSON.parse(post.text).item;
        expect(posted.scope).toBe('default');
        expect(posted.status).toBe('open');

        const listOpen = await runListReviewItems(ctx, { status: 'open' });
        expect(listOpen.isError).toBe(false);
        expect(JSON.parse(listOpen.text).items).toHaveLength(1);

        const resolved = await runResolveReviewItem(ctx, {
            id: posted.id,
            status: 'approved',
            note: 'Ship it',
        });
        expect(resolved.isError).toBe(false);
        expect(JSON.parse(resolved.text).item.status).toBe('approved');
        expect(JSON.parse(resolved.text).item.resolutionNote).toBe('Ship it');

        const listAfter = await runListReviewItems(ctx, { status: 'open' });
        expect(JSON.parse(listAfter.text).items).toHaveLength(0);
    });

    it('enforces strict bidirectional scope isolation between isolated session scopes', async () => {
        const kv = createMemoryKv();
        const primaryCtx = {
            kv,
            sessionId: 'sess-primary',
            sessionTitle: () => 'Main engineering workspace',
            machineId: () => 'm-1',
            scope: () => 'default',
        };
        const secondaryCtx = {
            kv,
            sessionId: 'sess-secondary',
            sessionTitle: () => 'Isolated personal space',
            machineId: () => 'm-1',
            scope: () => 'isolated',
        };

        const primaryPost = await runPostReviewItem(primaryCtx, {
            title: 'Primary diff review',
            summary: 'Primary context review item',
            kind: 'diff',
        });
        const primaryId = JSON.parse(primaryPost.text).item.id;

        const secondaryPost = await runPostReviewItem(secondaryCtx, {
            title: 'Secondary reminder',
            summary: 'Separate context item',
            kind: 'alert',
        });
        const secondaryId = JSON.parse(secondaryPost.text).item.id;

        const primaryList = JSON.parse((await runListReviewItems(primaryCtx, { status: 'all' })).text);
        expect(primaryList.items.map((i: any) => i.id)).toEqual([primaryId]);

        const secondaryList = JSON.parse((await runListReviewItems(secondaryCtx, { status: 'all' })).text);
        expect(secondaryList.items.map((i: any) => i.id)).toEqual([secondaryId]);

        // Cross-scope resolution is rejected
        const crossResolve = await runResolveReviewItem(secondaryCtx, { id: primaryId, status: 'dismissed' });
        expect(crossResolve.isError).toBe(true);
        expect(crossResolve.text).toContain('isolated');
    });
});
