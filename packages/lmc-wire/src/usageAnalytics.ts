import { z } from 'zod';

export const USAGE_CHANNELS = ['yulor_web', 'dingtalk_dm', 'dingtalk_group'] as const;
export type UsageChannel = (typeof USAGE_CHANNELS)[number];
export const UsageChannelSchema = z.enum(USAGE_CHANNELS);
export function normalizeUsageChannel(raw: unknown): UsageChannel {
    return raw === 'dingtalk_dm' || raw === 'dingtalk_group' ? raw : 'yulor_web';
}

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** Disjoint categories: cache is never added twice to input. No billing inference. */
export const UsageTokensSchema = z.object({ input: count, output: count, cacheRead: count, cacheWrite: count });
export type UsageTokens = z.infer<typeof UsageTokensSchema>;
export const UsageRecordSchema = z.object({
    key: z.string().min(1).max(200).startsWith('u2:'),
    sessionId: z.string().min(1).max(200),
    engine: z.enum(['claude', 'codex', 'agy']),
    startedAt: z.number().int().positive().optional(),
    model: z.string().max(200).nullable(),
    machineId: z.string().min(1).max(200),
    occurredAt: z.number().int().positive(),
    tokens: UsageTokensSchema,
    channel: UsageChannelSchema.optional(),
    /** E2EE-safe opaque HMAC-SHA256 digest identifying the canonical project root (zero plaintext path). */
    projectKey: z.string().regex(/^[a-f0-9]{16,64}$/).optional(),
    /** Whether the session belongs to a Hub-dispatched Worker (for main vs worker cost attribution). */
    isWorker: z.boolean().optional(),
});
export type UsageRecord = z.infer<typeof UsageRecordSchema>;
export const usageTotal = (t: UsageTokens) => t.input + t.output + t.cacheRead + t.cacheWrite;
export const emptyUsage = (): UsageTokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
export function addUsage(a: UsageTokens, b: UsageTokens): UsageTokens {
    return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
}
