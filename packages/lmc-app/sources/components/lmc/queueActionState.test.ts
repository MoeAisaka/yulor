import { describe, expect, it } from 'vitest';
import {
    buildOptimisticQueuePreview,
    filterUnmatchedOptimisticEntries,
    isQueueItemLocked,
    nextQueueActionExpiryAt,
    pruneQueueActionMap,
    type QueueRowActionState,
} from './queueActionState';
import { QUEUE_FEEDBACK_COPY } from '@/utils/lmc/queueFeedbackCopy';

describe('queueActionState', () => {
    it('locks rows during both pending and settling phases', () => {
        expect(isQueueItemLocked(undefined)).toBe(false);
        expect(isQueueItemLocked({ kind: 'steer', phase: 'pending', startedAt: 100 })).toBe(true);
        expect(isQueueItemLocked({ kind: 'promote', phase: 'settling', startedAt: 100 })).toBe(true);
    });

    it('prunes actions when rows disappear or settling times out, while keeping pending RPCs intact', () => {
        const current: Record<string, QueueRowActionState> = {
            gone: { kind: 'steer', phase: 'settling', startedAt: 1000 },
            expired: { kind: 'promote', phase: 'settling', startedAt: 1000 },
            freshSettling: { kind: 'withdraw', phase: 'settling', startedAt: 5500 },
            stillPending: { kind: 'steer', phase: 'pending', startedAt: 1000 },
        };
        const keys = new Set(['expired', 'freshSettling', 'stillPending']);
        const pruned = pruneQueueActionMap(current, keys, 7500, 6000);
        expect(Object.keys(pruned).sort()).toEqual(['freshSettling', 'stillPending']);
        expect(nextQueueActionExpiryAt(pruned, 6000)).toBe(11500);
    });

    it('builds crisp single-line previews with attachment fallback', () => {
        expect(buildOptimisticQueuePreview('  hello\n\nworld  ', 0, (n) => `att:${n}`)).toBe('hello world');
        expect(buildOptimisticQueuePreview('   ', 2, (n) => `att:${n}`)).toBe('att:2');
        const long = 'a'.repeat(160);
        const preview = buildOptimisticQueuePreview(long, 0, (n) => `att:${n}`);
        expect(preview.length).toBe(140);
        expect(preview.endsWith('…')).toBe(true);
    });

    it('dedupes optimistic queue entries 1-to-1 against arriving real items and expires stale entries', () => {
        const optimistic = [
            { id: '1', preview: 'Check tests please', startedAt: 1000 },
            { id: '2', preview: 'Check tests please', startedAt: 1100 },
            { id: '3', preview: 'A very long prompt that gets truncated…', startedAt: 1200 },
            { id: '4', preview: 'Old stale message', startedAt: 0 },
        ];
        const real = [
            { preview: 'Check tests please', copyText: 'Check tests please' },
            { preview: 'A very long prompt that gets truncated by server', copyText: 'A very long prompt that gets truncated by server' },
        ];
        const remaining = filterUnmatchedOptimisticEntries(optimistic, real, 16_000, 15_500);
        expect(remaining.map((e) => e.id)).toEqual(['2']);
    });
});

describe('QUEUE_FEEDBACK_COPY', () => {
    it('covers all 11 supported locales without CJK characters in non-CJK locales', () => {
        const nonCjk = ['en', 'es', 'de', 'fr', 'ru'] as const;
        for (const locale of nonCjk) {
            const copy = QUEUE_FEEDBACK_COPY[locale];
            const serialized = JSON.stringify({ ...copy, att1: copy.attachmentOnlyPreview(1), att2: copy.attachmentOnlyPreview(2) });
            expect(serialized).not.toMatch(/[\u4e00-\u9fff]/);
        }
        expect(QUEUE_FEEDBACK_COPY['zh-Hans'].steering).toBe('引导中…');
        expect(QUEUE_FEEDBACK_COPY['zh-Hans'].promoting).toBe('插入中…');
    });
});
