import { z } from 'zod';

export const PlatformNoticeKindSchema = z.enum(['update', 'maintenance']);
export type PlatformNoticeKind = z.infer<typeof PlatformNoticeKindSchema>;

export const PlatformNoticeScopeSchema = z.enum(['server', 'server-and-agents']);
export type PlatformNoticeScope = z.infer<typeof PlatformNoticeScopeSchema>;

export const PlatformNoticePhaseSchema = z.enum(['scheduled', 'restarting', 'completed', 'cancelled']);
export type PlatformNoticePhase = z.infer<typeof PlatformNoticePhaseSchema>;

export const PlatformNoticeNoteSchema = z.object({
    zh: z.string().trim().max(80).optional(),
    en: z.string().trim().max(80).optional(),
}).strict();
export type PlatformNoticeNote = z.infer<typeof PlatformNoticeNoteSchema>;

export const PlatformNoticeSchema = z.object({
    id: z.string().min(1).max(64),
    revision: z.number().int().nonnegative(),
    kind: PlatformNoticeKindSchema,
    scope: PlatformNoticeScopeSchema,
    phase: PlatformNoticePhaseSchema,
    startsAt: z.number().finite(),
    expectedMs: z.number().int().positive().max(24 * 60 * 60 * 1000).nullable(),
    note: PlatformNoticeNoteSchema.optional(),
    updatedAt: z.number().finite(),
    completedAt: z.number().finite().nullable().optional(),
    actualMs: z.number().int().nonnegative().nullable().optional(),
});
export type PlatformNotice = z.infer<typeof PlatformNoticeSchema>;

export const PlatformNoticePublicResponseSchema = z.object({
    notice: PlatformNoticeSchema.nullable(),
    serverNow: z.number().finite(),
    recommendedExpectedMs: z.number().int().positive().nullable().optional(),
});
export type PlatformNoticePublicResponse = z.infer<typeof PlatformNoticePublicResponseSchema>;

export const PlatformNoticeEphemeralSchema = z.object({
    type: z.literal('platform-notice'),
    notice: PlatformNoticeSchema.nullable(),
    serverNow: z.number().finite(),
});
export type PlatformNoticeEphemeral = z.infer<typeof PlatformNoticeEphemeralSchema>;
