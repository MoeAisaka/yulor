import { z } from 'zod';

const SAFE_NATIVE_ID = /^[a-zA-Z0-9._-]{1,128}$/;

export const TransferProvenanceSchema = z.object({
    sourceAccountId: z.string().regex(/^[a-zA-Z0-9_-]{1,191}$/),
    sourceIsHostOwner: z.boolean(),
    sourceWorkspaceDir: z.string().min(1).max(2048).nullable().optional(),
    agyConversationId: z.string().regex(SAFE_NATIVE_ID).nullable().optional(),
    claudeSessionId: z.string().regex(SAFE_NATIVE_ID).nullable().optional(),
    codexThreadId: z.string().regex(SAFE_NATIVE_ID).nullable().optional(),
    transferredAt: z.number().int().nonnegative(),
});
export type TransferProvenance = z.infer<typeof TransferProvenanceSchema>;

/** Encrypted cluster vault hint stamped on cluster-managed shared runtimes. */
export const ClusterSyncHintSchema = z.object({
    hasVault: z.boolean(),
    headSeq: z.number().int().nonnegative(),
    nativeSessionId: z.string().regex(SAFE_NATIVE_ID).optional(),
    codexRelPath: z.string().max(256).optional(),
});
export type ClusterSyncHint = z.infer<typeof ClusterSyncHintSchema>;

/** Short-lived runtime lease claimed by the host daemon for one shared session. */
export const SharedRuntimeSchema = z.object({
    sessionId: z.string().min(1).max(191), accountId: z.string().regex(/^[a-zA-Z0-9_-]{1,191}$/),
    accountUsername: z.string().min(1).max(128).optional(),
    machineId: z.string().min(1).max(191), engine: z.enum(['claude', 'codex', 'agy']),
    project: z.string().max(128).optional(),
    modelMode: z.string().max(128).optional(),
    effortLevel: z.string().max(64).optional(),
    permissionMode: z.string().max(64).optional(),
    fastMode: z.boolean().optional(),
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/), publicKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
    resume: z.boolean(), seq: z.number().int().nonnegative(),
    metadata: z.record(z.string(), z.unknown()),
    transferProvenance: TransferProvenanceSchema.nullable().optional(),
    clusterManaged: z.boolean().optional(),
    clusterLeaseEpoch: z.number().int().nonnegative().optional(),
    clusterSync: ClusterSyncHintSchema.optional(),
    /** Dedicated non-human Digital Specialist service account runtime (executes in specialist's configured directory, never human shared workspace). */
    specialistService: z.boolean().optional(),
    specialistId: z.string().regex(/^sp_[a-z0-9]{8,24}$/).optional(),
    specialistRunId: z.string().regex(/^sr_[a-z0-9]{10,32}$/).optional(),
});
export type SharedRuntime = z.infer<typeof SharedRuntimeSchema>;
