import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { KvClient } from '@/modules/yulor/routines';

export const REVIEW_QUEUE_KV_KEY = 'lmc:review-queue:v1';

export const ReviewQueueKindSchema = z.enum(['plan', 'diff', 'routine', 'alert', 'approval']);
export const ReviewQueuePrioritySchema = z.enum(['low', 'normal', 'high']);
export const ReviewQueueStatusSchema = z.enum(['open', 'approved', 'dismissed']);

export const ReviewQueueItemSchema = z.object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(160),
    summary: z.string().min(1).max(2000),
    kind: ReviewQueueKindSchema,
    priority: ReviewQueuePrioritySchema.default('normal'),
    status: ReviewQueueStatusSchema.default('open'),
    scope: z.string().min(1).max(32).default('default'),
    sessionId: z.string().max(128).optional(),
    sessionTitle: z.string().max(160).optional(),
    machineId: z.string().max(128).optional(),
    actionHint: z.string().max(240).optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    resolvedAt: z.number().optional(),
    resolutionNote: z.string().max(1000).optional(),
});

export type ReviewQueueItem = z.infer<typeof ReviewQueueItemSchema>;

const ReviewQueueEnvelopeSchema = z.object({
    version: z.literal(1),
    updatedAt: z.number().optional(),
    items: z.array(ReviewQueueItemSchema).max(100),
});

const MAX_REVIEW_ITEMS = 80;

function normalizeScope(raw?: string | null): string {
    const clean = (raw ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 32);
    return clean || 'default';
}

export function parseReviewQueueEnvelope(raw: string | null): ReviewQueueItem[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        const env = ReviewQueueEnvelopeSchema.safeParse(parsed);
        if (env.success) return env.data.items;
        const arr = z.array(ReviewQueueItemSchema).max(100).safeParse(parsed);
        if (arr.success) return arr.data;
    } catch {}
    return [];
}

export async function readReviewQueueFromKv(kv: KvClient): Promise<{ items: ReviewQueueItem[]; version: number }> {
    const entry = await kv.get(REVIEW_QUEUE_KV_KEY);
    if (!entry) return { items: [], version: -1 };
    return { items: parseReviewQueueEnvelope(entry.value), version: entry.version };
}

export async function mutateReviewQueueWithCas<T>(
    kv: KvClient,
    mutator: (current: ReviewQueueItem[]) => { next: ReviewQueueItem[]; result: T; changed?: boolean },
    maxAttempts = 6,
): Promise<{ items: ReviewQueueItem[]; version: number; result: T }> {
    let loaded = await readReviewQueueFromKv(kv);
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const { next, result, changed = true } = mutator(loaded.items);
        if (!changed) {
            return { items: loaded.items, version: loaded.version, result };
        }
        const bounded = next.slice(0, MAX_REVIEW_ITEMS);
        const payload = JSON.stringify({
            version: 1,
            updatedAt: Date.now(),
            items: bounded,
        });
        const write = await kv.set(REVIEW_QUEUE_KV_KEY, payload, loaded.version);
        if (write.ok) {
            return { items: bounded, version: write.version, result };
        }
        loaded = {
            items: parseReviewQueueEnvelope(write.currentValue),
            version: write.currentVersion,
        };
    }
    throw new Error('Review queue update conflicted repeatedly; please retry.');
}

export interface ReviewQueueContext {
    kv: KvClient;
    sessionId: string;
    sessionTitle: () => string;
    machineId: () => string | null;
    scope?: () => string;
}

export async function runPostReviewItem(
    ctx: ReviewQueueContext,
    args: {
        title: string;
        summary: string;
        kind?: 'plan' | 'diff' | 'routine' | 'alert' | 'approval';
        priority?: 'low' | 'normal' | 'high';
        session_id?: string;
        action_hint?: string;
    },
): Promise<{ text: string; isError: boolean }> {
    const callerTitle = ctx.sessionTitle();
    const scope = normalizeScope(ctx.scope ? ctx.scope() : 'default');
    const title = args.title.trim().slice(0, 160);
    const summary = args.summary.trim().slice(0, 2000);
    if (!title || !summary) {
        return { text: 'post_review_item requires non-empty title and summary.', isError: true };
    }
    const now = Date.now();
    const item: ReviewQueueItem = {
        id: `rq-${now.toString(36)}-${randomUUID().slice(0, 6)}`,
        title,
        summary,
        kind: args.kind ?? 'approval',
        priority: args.priority ?? 'normal',
        status: 'open',
        scope,
        sessionId: (args.session_id?.trim() || ctx.sessionId).slice(0, 128),
        ...(callerTitle ? { sessionTitle: callerTitle.slice(0, 160) } : {}),
        ...(ctx.machineId() ? { machineId: ctx.machineId()!.slice(0, 128) } : {}),
        ...(args.action_hint?.trim() ? { actionHint: args.action_hint.trim().slice(0, 240) } : {}),
        createdAt: now,
        updatedAt: now,
    };

    try {
        await mutateReviewQueueWithCas(ctx.kv, (current) => ({
            next: [item, ...current],
            result: item,
        }));
        return {
            text: JSON.stringify({
                ok: true,
                item,
                hint: 'Review item posted to the user\'s Web Review Queue inbox.',
            }, null, 2),
            isError: false,
        };
    } catch (error) {
        return {
            text: `Failed to post review item: ${error instanceof Error ? error.message : String(error)}`,
            isError: true,
        };
    }
}

export async function runListReviewItems(
    ctx: ReviewQueueContext,
    args: { status?: 'open' | 'approved' | 'dismissed' | 'all'; limit?: number },
): Promise<{ text: string; isError: boolean }> {
    const scope = normalizeScope(ctx.scope ? ctx.scope() : 'default');
    const statusFilter = args.status ?? 'open';
    const limit = Math.max(1, Math.min(50, args.limit ?? 20));
    try {
        const { items } = await readReviewQueueFromKv(ctx.kv);
        const scoped = items.filter((item) => normalizeScope(item.scope) === scope);
        const filtered = statusFilter === 'all'
            ? scoped
            : scoped.filter((item) => item.status === statusFilter);
        return {
            text: JSON.stringify({
                ok: true,
                scope,
                status: statusFilter,
                totalInScope: scoped.length,
                openCount: scoped.filter((i) => i.status === 'open').length,
                items: filtered.slice(0, limit),
            }, null, 2),
            isError: false,
        };
    } catch (error) {
        return {
            text: `Failed to list review items: ${error instanceof Error ? error.message : String(error)}`,
            isError: true,
        };
    }
}

export async function runResolveReviewItem(
    ctx: ReviewQueueContext,
    args: { id: string; status: 'approved' | 'dismissed'; note?: string },
): Promise<{ text: string; isError: boolean }> {
    const scope = normalizeScope(ctx.scope ? ctx.scope() : 'default');
    const targetId = args.id.trim();
    if (!targetId) {
        return { text: 'resolve_review_item requires id.', isError: true };
    }
    const note = args.note?.trim() ? args.note.trim().slice(0, 1000) : undefined;
    try {
        const out = await mutateReviewQueueWithCas<{ found: boolean; forbidden?: boolean; updated?: ReviewQueueItem }>(
            ctx.kv,
            (current) => {
                const idx = current.findIndex((i) => i.id === targetId);
                if (idx < 0) return { next: current, result: { found: false }, changed: false };
                const existing = current[idx];
                if (normalizeScope(existing.scope) !== scope) {
                    return { next: current, result: { found: true, forbidden: true }, changed: false };
                }
                const now = Date.now();
                const updated: ReviewQueueItem = {
                    ...existing,
                    status: args.status,
                    updatedAt: now,
                    resolvedAt: now,
                    ...(note ? { resolutionNote: note } : {}),
                };
                const next = [...current];
                next[idx] = updated;
                return { next, result: { found: true, updated } };
            },
        );
        if (!out.result.found) {
            return { text: `Review item "${targetId}" not found.`, isError: true };
        }
        if (out.result.forbidden) {
            return { text: `Refused: review item "${targetId}" is isolated to a different context scope.`, isError: true };
        }
        return {
            text: JSON.stringify({ ok: true, item: out.result.updated }, null, 2),
            isError: false,
        };
    } catch (error) {
        return {
            text: `Failed to resolve review item: ${error instanceof Error ? error.message : String(error)}`,
            isError: true,
        };
    }
}
