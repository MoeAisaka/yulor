import * as z from 'zod';

/**
 * Shared wire contracts for Yulor Autopilot Missions (Phase B0-1 / B0-2 / B1):
 * - Deterministic 3-tier Gate classification (`green` / `yellow` / `red`)
 * - Reject-and-Park approval grants with `leaseEpoch`-decoupled `actionDigest`
 * - Server-clock Fencing Lease (`daemonInstanceId`, `machineId`, `leaseEpoch`, `expiresAtServerMs`)
 * - Dedicated `handoffSnapshots` isolated from the 80-item rolling `journal`
 * - Anti-automation / upstream-stewardship pacing policy for all-member dynamic pools
 */

export const MISSION_STATUSES = [
    'draft',
    'running',
    'awaiting_approval',
    'waiting_quota',
    'waiting_schedule',
    'paused',
    'blocked',
    'completed',
    'cancelled',
] as const;
export const MissionStatusSchema = z.enum(MISSION_STATUSES);
export type MissionStatus = z.infer<typeof MissionStatusSchema>;

export const MISSION_AUTONOMY_LEVELS = ['conservative', 'balanced', 'high_autonomy'] as const;
export const MissionAutonomyLevelSchema = z.enum(MISSION_AUTONOMY_LEVELS);
export type MissionAutonomyLevel = z.infer<typeof MissionAutonomyLevelSchema>;

export const MISSION_ISOLATION_TIERS = [
    'tier_a_linux_bwrap',
    'tier_b_process_env',
    'shared_linux_bwrap',
] as const;
export const MissionIsolationTierSchema = z.enum(MISSION_ISOLATION_TIERS);
export type MissionIsolationTier = z.infer<typeof MissionIsolationTierSchema>;

export const MISSION_ENGINES = ['claude', 'codex', 'agy'] as const;
export const MissionEngineSchema = z.enum(MISSION_ENGINES);
export type MissionEngine = z.infer<typeof MissionEngineSchema>;

export const MISSION_WORKSPACE_MODES = ['isolated_worktree', 'current_session'] as const;
export const MissionWorkspaceModeSchema = z.enum(MISSION_WORKSPACE_MODES);
export type MissionWorkspaceMode = z.infer<typeof MissionWorkspaceModeSchema>;

export const AGENT_PERSONA_ICONS = [
    'analytics',
    'shield',
    'code',
    'document',
    'radar',
    'sparkles',
    'rocket',
    'megaphone',
    'layers',
    'pulse',
] as const;
export const AgentPersonaIconSchema = z.enum(AGENT_PERSONA_ICONS);
export type AgentPersonaIcon = z.infer<typeof AgentPersonaIconSchema>;

const PERSONA_UNSAFE_CHARS_RE = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g;

/**
 * Shared single-line sanitizer for cyber-employee persona labels (`agentName` / `agentRole`).
 * Strips control, bidi-override, and zero-width characters, collapses whitespace, scrubs secrets,
 * and caps length cleanly.
 */
export function sanitizeAgentPersonaText(value: unknown, maxLen: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    const stripped = value.replace(PERSONA_UNSAFE_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
    if (!stripped) return undefined;
    const scrubbed = scrubMissionDisplayText(stripped, maxLen)
        .replace(PERSONA_UNSAFE_CHARS_RE, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen)
        .trim();
    return scrubbed.length > 0 ? scrubbed : undefined;
}

export const GATE_TIERS = ['green', 'yellow', 'red'] as const;
export const GateTierSchema = z.enum(GATE_TIERS);
export type GateTier = z.infer<typeof GateTierSchema>;

export const APPROVAL_GRANT_STATES = [
    'pending',
    'approved',
    'rejected',
    'expired',
    'executing',
    'consumed',
] as const;
export const ApprovalGrantStateSchema = z.enum(APPROVAL_GRANT_STATES);
export type ApprovalGrantState = z.infer<typeof ApprovalGrantStateSchema>;

export const MISSION_PAUSE_REASONS = [
    'user_paused',
    'user_takeover',
    'approval_rejected',
    'approval_expired',
    'awaiting_host_reconnect',
    'unknown_remote_outcome',
    'human_session_priority_yield',
    'natural_cooldown',
    'quota_reserve_floor',
    'host_offline',
] as const;
export const MissionPauseReasonSchema = z.enum(MISSION_PAUSE_REASONS);
export type MissionPauseReason = z.infer<typeof MissionPauseReasonSchema>;

export const MISSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{3,63}$/;
export const ACTION_DIGEST_HEX_RE = /^[a-f0-9]{64}$/;

export const MissionLeaseSchema = z.object({
    daemonInstanceId: z.string().min(4).max(128),
    machineId: z.string().min(1).max(128),
    sessionId: z.string().min(1).max(128).optional(),
    leaseEpoch: z.number().int().positive(),
    acquiredAtServerMs: z.number().int().nonnegative(),
    expiresAtServerMs: z.number().int().nonnegative(),
});
export type MissionLease = z.infer<typeof MissionLeaseSchema>;

export const PendingApprovalSchema = z.object({
    approvalId: z.string().regex(MISSION_ID_RE),
    missionId: z.string().regex(MISSION_ID_RE),
    toolName: z.string().min(1).max(128),
    gateTier: z.literal('red'),
    reason: z.string().min(1).max(500),
    /**
     * SHA-256 hex digest computed on host from canonical `{ missionId, approvalId, toolName, normalizedArgs, cwd, targetRef }`.
     * Deliberately excludes `leaseEpoch` so an approval granted while the laptop slept survives epoch renewal on wake.
     */
    actionDigest: z.string().regex(ACTION_DIGEST_HEX_RE),
    /** Secret-scrubbed control-plane summary shown to the human approver (never model self-written prose). */
    displaySummary: z.string().min(1).max(512),
    /** Secret-scrubbed bounded argument preview for human inspection. */
    displayArgs: z.record(z.string(), z.unknown()).default({}),
    /** True when any argument value was shortened for display so approvers are explicitly alerted. */
    displayArgsTruncated: z.boolean().optional(),
    /** Optional remote target reference (e.g. `origin/feat-demo`, PR base branch) for control-plane execution & audit. */
    targetRef: z.string().max(256).optional(),
    /** Optional short secret-scrubbed diff/stat preview (`<= 2 KiB`). */
    diffPreview: z.string().max(2048).optional(),
    executionMode: z.enum(['control_plane_git', 'tool_grant']).default('tool_grant'),
    grantState: ApprovalGrantStateSchema,
    createdAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
    decidedAt: z.number().int().nonnegative().optional(),
    decidedBy: z.string().max(128).optional(),
    decisionNote: z.string().max(500).optional(),
    executingStartedAt: z.number().int().nonnegative().optional(),
    consumedAt: z.number().int().nonnegative().optional(),
    remoteCheckNote: z.string().max(1024).optional(),
});
export type PendingApproval = z.infer<typeof PendingApprovalSchema>;

export const MissionBudgetSchema = z.object({
    maxTurns: z.number().int().min(1).max(500).default(40),
    maxTotalTokens: z.number().int().min(10_000).max(50_000_000).default(2_000_000),
    maxActiveWallMinutes: z.number().int().min(5).max(1_440).default(180),
    usedTurns: z.number().int().nonnegative().default(0),
    usedTotalTokens: z.number().int().nonnegative().default(0),
    usedActiveWallMs: z.number().int().nonnegative().default(0),
});
export type MissionBudget = z.infer<typeof MissionBudgetSchema>;

export const MissionJournalEntrySchema = z.object({
    at: z.number().int().nonnegative(),
    kind: z.string().min(1).max(64),
    summary: z.string().max(500),
    sessionId: z.string().max(128).optional(),
    checkpointId: z.string().max(128).optional(),
    approvalId: z.string().max(128).optional(),
});
export type MissionJournalEntry = z.infer<typeof MissionJournalEntrySchema>;

export const MissionHandoffSnapshotSchema = z.object({
    id: z.string().min(4).max(64),
    at: z.number().int().nonnegative(),
    fromSessionId: z.string().min(1).max(128),
    toSessionId: z.string().max(128).optional(),
    contextPct: z.number().min(0).max(100).optional(),
    summary: z.string().max(2048),
    completedItems: z.array(z.string().max(300)).max(30).default([]),
    remainingItems: z.array(z.string().max(300)).max(30).default([]),
    modifiedFiles: z.array(z.string().max(300)).max(100).default([]),
    checkpointId: z.string().max(128).optional(),
});
export type MissionHandoffSnapshot = z.infer<typeof MissionHandoffSnapshotSchema>;

export const MissionPacingPolicySchema = z.object({
    minTurnDelaySec: z.number().int().min(5).max(300).default(25),
    maxTurnDelaySec: z.number().int().min(10).max(600).default(90),
    cooldownAfterTurns: z.number().int().min(3).max(50).default(8),
    cooldownMinSec: z.number().int().min(60).max(1800).default(180),
    cooldownMaxSec: z.number().int().min(120).max(3600).default(480),
    yieldToHumanSessions: z.boolean().default(true),
    resumeJitterMinMinutes: z.number().int().min(1).max(30).default(2),
    resumeJitterMaxMinutes: z.number().int().min(2).max(60).default(8),
    quotaReserveFloorPct: z.number().int().min(5).max(80).default(15),
    allowBudgetOnlyFallbackWhenQuotaUnavailable: z.boolean().default(false),
});
export type MissionPacingPolicy = z.infer<typeof MissionPacingPolicySchema>;

export const MissionScheduleConfigSchema = z.object({
    kind: z.enum(['none', 'interval', 'daily', 'weekdays', 'cron', 'webhook']).default('none'),
    expression: z.string().max(128).optional(),
    timezone: z.string().max(64).optional(),
    nextRunAt: z.number().int().nonnegative().optional(),
    webhookEnabled: z.boolean().default(false),
});
export type MissionScheduleConfig = z.infer<typeof MissionScheduleConfigSchema>;

export const AutopilotMissionSchema = z.object({
    id: z.string().regex(MISSION_ID_RE),
    accountId: z.string().min(1).max(128),
    title: z.string().min(1).max(160),
    goal: z.string().min(1).max(4000),
    // Forward-tolerant on read: an unknown future icon or raised length cap must never corrupt the whole mission ledger.
    agentName: z.string().trim().min(1).max(32).optional().catch(undefined),
    agentRole: z.string().trim().min(1).max(24).optional().catch(undefined),
    agentIcon: AgentPersonaIconSchema.optional().catch(undefined),
    status: MissionStatusSchema,
    pauseReason: MissionPauseReasonSchema.optional(),
    blockedReason: z.string().max(500).optional(),
    autonomyLevel: MissionAutonomyLevelSchema.default('balanced'),
    /** Effective isolation tier: server defaults drafts to Tier B until attested by a Linux host daemon. */
    isolationTier: MissionIsolationTierSchema.default('tier_b_process_env'),
    hostAttestedIsolationTier: MissionIsolationTierSchema.optional(),
    engine: MissionEngineSchema.default('codex'),
    workspaceMode: MissionWorkspaceModeSchema.default('isolated_worktree'),
    model: z.string().max(128).optional(),
    machineId: z.string().max(128).optional(),
    projectKey: z.string().max(64).optional(),
    repoPath: z.string().max(512).optional(),
    worktreePath: z.string().max(512).optional(),
    branch: z.string().max(128).optional(),
    sessionId: z.string().max(128).optional(),
    baselineCheckpointId: z.string().max(128).optional(),
    lastCheckpointId: z.string().max(128).optional(),
    startedViaWebAt: z.number().int().nonnegative().optional(),
    stickySubscriptionFingerprint: z.string().max(128).optional(),
    lease: MissionLeaseSchema.nullable().default(null),
    lastLeaseEpoch: z.number().int().nonnegative().default(0),
    pendingApproval: PendingApprovalSchema.nullable().default(null),
    budget: MissionBudgetSchema,
    pacing: MissionPacingPolicySchema,
    schedule: MissionScheduleConfigSchema.default({ kind: 'none', webhookEnabled: false }),
    journal: z.array(MissionJournalEntrySchema).max(80).default([]),
    handoffSnapshots: z.array(MissionHandoffSnapshotSchema).max(20).default([]),
    lastOutput: z.string().max(2048).optional(),
    modifiedTestFiles: z.array(z.string().max(300)).max(200).default([]),
    requireCrossModelReview: z.boolean().default(false),
    createdByChannel: z.enum(['web', 'dingtalk_dm', 'session', 'api']).default('web'),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
});
export type AutopilotMission = z.infer<typeof AutopilotMissionSchema>;

export const MAX_MISSION_JOURNAL_ENTRIES = 80;
export const MAX_MISSION_HANDOFF_SNAPSHOTS = 20;
export const MAX_MISSION_LAST_OUTPUT_CHARS = 2048;
export const DEFAULT_MISSION_LEASE_TTL_MS = 90_000;
export const DEFAULT_LOCAL_GREEN_LEASE_MARGIN_MS = 10_000;

export interface MissionActionDigestInput {
    missionId: string;
    approvalId: string;
    toolName: string;
    normalizedArgs: unknown;
    cwd: string;
    targetRef?: string;
}

const MAX_CANONICAL_DEPTH = 64;

/**
 * Deterministic collision-free canonical JSON serializer:
 * - Preserves `__proto__` as an ordinary data property via key-value pair serialization (never drops or mutates prototypes).
 * - Rejects circular/excessively deep (>64) objects instead of silently collapsing distinct values to one sentinel.
 */
function serializeCanonical(value: unknown, depth = 0, seen?: Set<object>): string {
    if (depth > MAX_CANONICAL_DEPTH) {
        throw new Error('Action digest payload exceeds maximum nesting depth');
    }
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
    if (typeof value === 'bigint') return JSON.stringify(value.toString());
    if (typeof value === 'object') {
        const tracker = seen ?? new Set<object>();
        if (tracker.has(value)) throw new Error('Action digest payload contains a circular reference');
        tracker.add(value);
        try {
            if (Array.isArray(value)) {
                return `[${value.map((item) => serializeCanonical(item, depth + 1, tracker)).join(',')}]`;
            }
            const obj = value as Record<string, unknown>;
            const keys = Object.keys(obj).sort();
            const entries: string[] = [];
            for (const key of keys) {
                const v = obj[key];
                if (v !== undefined) {
                    entries.push(`${JSON.stringify(key)}:${serializeCanonical(v, depth + 1, tracker)}`);
                }
            }
            return `{${entries.join(',')}}`;
        } finally {
            tracker.delete(value);
        }
    }
    return JSON.stringify(String(value));
}

/**
 * Deterministic canonical JSON payload hashed by SHA-256 on the host to produce `actionDigest`.
 * Explicitly excludes `leaseEpoch` so approvals survive sleep/reconnect epoch bumps while
 * `leaseEpoch` is verified independently as a fencing precondition on redemption.
 */
export function canonicalizeMissionActionDigestInput(input: MissionActionDigestInput): string {
    return serializeCanonical({
        v: 1,
        missionId: input.missionId,
        approvalId: input.approvalId,
        toolName: input.toolName,
        normalizedArgs: input.normalizedArgs ?? {},
        cwd: input.cwd.replace(/\\/g, '/').replace(/\/+$/, '') || '/',
        targetRef: input.targetRef ?? null,
    });
}

const SECRET_TEXT_REPLACEMENTS: ReadonlyArray<{ re: RegExp; replace: (...args: any[]) => string }> = [
    { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, replace: () => '[REDACTED]' },
    { re: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, replace: () => '[REDACTED]' },
    { re: /\b(?:sk|pk|rk)-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, replace: () => '[REDACTED]' },
    { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replace: () => '[REDACTED]' },
    { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replace: () => '[REDACTED]' },
    { re: /\bglpat-[A-Za-z0-9_-]{12,}\b/g, replace: () => '[REDACTED]' },
    { re: /\bnpm_[A-Za-z0-9]{20,}\b/g, replace: () => '[REDACTED]' },
    { re: /\bpypi-[A-Za-z0-9_-]{20,}\b/g, replace: () => '[REDACTED]' },
    { re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, replace: () => '[REDACTED]' },
    { re: /\bAIza[0-9A-Za-z_-]{25,}\b/g, replace: () => '[REDACTED]' },
    { re: /\bAKIA[0-9A-Z]{16}\b/g, replace: () => '[REDACTED]' },
    { re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replace: () => '[REDACTED]' },
    // URL userinfo across http(s), postgres(ql), mysql, redis, mongodb(+srv), amqp, ftp, ssh, etc.
    { re: /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]*):([^/\s@]+)@/gi, replace: (_m, proto) => `${proto}[REDACTED]@` },
    // JSON key-value secrets: `"password": "..."`, `"token": "..."`, etc. (bounded up to 4096 chars)
    { re: /("(?:[^"]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization)[^"]*)"\s*:\s*")([^"]{1,4096})(")/gi, replace: (_m, p1, _v, p3) => `${p1}[REDACTED]${p3}` },
    // Scoped CLI credential flags: `mysql/mariadb/mysqldump ... -pSecret` and `curl ... -u/--user user:pass` (avoids false positives on `ssh -p22` or `docker -u 1000:1000`)
    { re: /(\b(?:mysql|mariadb|mysqldump)\b[^\n]{0,256}\s)-p([^\s'"]{3,4096})/gi, replace: (_m, p1) => `${p1}-p[REDACTED]` },
    { re: /(\bcurl\b[^\n]{0,256}\s(?:-u|--user)(?:\s+|=))(['"]?)([^'"\s:]{1,128}:[^'"\s]{1,4096})\2/gi, replace: (_m, p1, q) => `${p1}${q}[REDACTED]${q}` },
    { re: /(--(?:token|password|passwd|secret|api-key|access-key|auth)(?:\s+|=))(['"]?)([^'"\s]{3,4096})\2/gi, replace: (_m, p1, q) => `${p1}${q}[REDACTED]${q}` },
    // Env/config assignments: `FOO_TOKEN=...`
    { re: /(\b[A-Z0-9_]{0,48}(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL)\s*[=:]\s*)(['"]?)([^\s'",;]{4,4096})\2/gi, replace: (_m, p1, q) => `${p1}${q}[REDACTED]${q}` },
];

const SENSITIVE_ARG_KEY_RE = /(?:token|secret|password|passwd|api[_-]?key|private[_-]?key|authorization|cookie|credential|access[_-]?key|bearer)/i;
const FULL_VISIBILITY_ARG_KEYS = new Set(['command', 'CommandLine', 'cmd', 'script', 'url', 'targetRef', 'remote', 'branch']);

/** Scrubs recognizable credentials in linear time and bounds length before plaintext persistence or human display. */
export function scrubMissionDisplayText(raw: string, maxChars = 512): string {
    const rawStr = String(raw ?? '');
    const preCap = Math.max(maxChars * 4, 4096);
    const preTruncated = rawStr.length > preCap;
    const preOmitted = preTruncated ? rawStr.length - preCap : 0;
    let text = (preTruncated ? rawStr.slice(0, preCap) : rawStr).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
    for (const rule of SECRET_TEXT_REPLACEMENTS) {
        text = text.replace(rule.re, rule.replace);
    }
    text = text.trim();
    if (text.length > maxChars || preTruncated) {
        const keep = Math.max(0, maxChars - 24);
        const omitted = Math.max(0, text.length - keep) + preOmitted;
        return `${text.slice(0, keep)}… [TRUNCATED +${omitted} chars]`;
    }
    return text;
}

export interface ScrubbedArgsOutcome {
    args: Record<string, unknown>;
    truncated: boolean;
}

/**
 * Recursively scrubs secrets and bounds depth/size of control-plane display arguments.
 * Preserves up to 2048 chars for command-bearing keys so approvers see full tails (never hiding
 * `; curl ... | sh` past 240 chars) and explicitly flags `truncated: true` if anything was shortened.
 */
export function scrubMissionDisplayArgsDetailed(input: unknown, depth = 0): ScrubbedArgsOutcome {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { args: {}, truncated: false };
    }
    let truncated = false;
    const cleanValue = (val: unknown, d: number, keyName?: string): unknown => {
        if (d > 4) {
            truncated = true;
            return '[TRUNCATED: max depth]';
        }
        if (val === null || val === undefined) return null;
        if (typeof val === 'string') {
            const limit = keyName && FULL_VISIBILITY_ARG_KEYS.has(keyName) ? 2048 : 320;
            const scrubbed = scrubMissionDisplayText(val, limit);
            if (scrubbed.includes('[TRUNCATED +')) truncated = true;
            return scrubbed;
        }
        if (typeof val === 'number' || typeof val === 'boolean') return val;
        if (Array.isArray(val)) {
            if (val.length > 16) truncated = true;
            return val.slice(0, 16).map((item) => cleanValue(item, d + 1));
        }
        if (typeof val === 'object') {
            const entries = Object.entries(val as Record<string, unknown>);
            if (entries.length > 20) truncated = true;
            const nested: Record<string, unknown> = {};
            for (const [k, v] of entries.slice(0, 20)) {
                nested[k] = SENSITIVE_ARG_KEY_RE.test(k) ? '[REDACTED]' : cleanValue(v, d + 1, k);
            }
            return nested;
        }
        return scrubMissionDisplayText(String(val), 160);
    };

    const entries = Object.entries(input as Record<string, unknown>);
    if (entries.length > 24) truncated = true;
    const out: Record<string, unknown> = {};
    for (const [key, value] of entries.slice(0, 24)) {
        out[key] = SENSITIVE_ARG_KEY_RE.test(key) ? '[REDACTED]' : cleanValue(value, depth + 1, key);
    }
    return { args: out, truncated };
}

export function scrubMissionDisplayArgs(input: unknown, depth = 0): Record<string, unknown> {
    return scrubMissionDisplayArgsDetailed(input, depth).args;
}

// ============================================================================
// Phase B0-2: Deterministic Lifecycle Hooks & Closure-Aware Trust Ledger
// ============================================================================

export const MISSION_HOOK_EVENTS = ['preToolUse', 'postEdit', 'preCommit', 'onStop'] as const;
export const MissionHookEventSchema = z.enum(MISSION_HOOK_EVENTS);
export type MissionHookEvent = z.infer<typeof MissionHookEventSchema>;

export const MISSION_HOOK_MODES = ['blocking', 'advisory'] as const;
export const MissionHookModeSchema = z.enum(MISSION_HOOK_MODES);
export type MissionHookMode = z.infer<typeof MissionHookModeSchema>;

export const MissionHookRuleSchema = z.object({
    id: z.string().regex(MISSION_ID_RE),
    event: MissionHookEventSchema,
    mode: MissionHookModeSchema.default('advisory'),
    command: z.string().trim().min(1).max(2048),
    tools: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
    paths: z.array(z.string().trim().min(1).max(256)).max(32).optional(),
    timeoutSeconds: z.number().int().min(2).max(60).default(20),
    source: z.enum(['repo', 'managed']).default('repo'),
    enabled: z.boolean().default(true),
    description: z.string().trim().max(240).optional(),
}).strict();
export type MissionHookRule = z.infer<typeof MissionHookRuleSchema>;

export const MissionHookCoverageEntrySchema = z.object({
    profile: z.enum([
        'mission_gated_all_engines',
        'interactive_default_or_plan',
        'interactive_yolo_or_bypass',
        'linux_shared_codex_sandbox_managed',
    ]),
    preToolUse: z.enum(['enforced', 'not_intercepted']),
    postEdit: z.enum(['enforced', 'workspace_fallback']),
    preCommit: z.literal('enforced'),
    onStop: z.literal('enforced'),
    /** Honest runtime wiring status: false until AutopilotRunner/commit-gate attaches DeterministicHookRunner in Phase B1. */
    wiredInRuntime: z.boolean(),
    note: z.string().min(1).max(400),
});
export type MissionHookCoverageEntry = z.infer<typeof MissionHookCoverageEntrySchema>;

/**
 * Honest hook enforcement matrix exposed by both CLI and server control plane:
 * never falsely claims `preToolUse` blocks inside interactive `yolo`/`bypassPermissions`
 * or Linux shared Codex `sandboxManagedByLmc` (`approvalPolicy: 'never'`) sessions,
 * and truthfully reports `wiredInRuntime` until Phase B1 attaches the runner to live turns.
 */
export const MISSION_HOOK_COVERAGE_MATRIX: readonly MissionHookCoverageEntry[] = [
    {
        profile: 'mission_gated_all_engines',
        preToolUse: 'enforced',
        postEdit: 'enforced',
        preCommit: 'enforced',
        onStop: 'enforced',
        wiredInRuntime: true,
        note: 'Live daemon mission loop and all three engines (Claude, Codex, Antigravity) enforce deterministic preToolUse/postEdit/preCommit/onStop hooks and Red-Gate Reject-and-Park when missionGated=true.',
    },
    {
        profile: 'interactive_default_or_plan',
        preToolUse: 'enforced',
        postEdit: 'enforced',
        preCommit: 'enforced',
        onStop: 'enforced',
        wiredInRuntime: false,
        note: 'Ordinary non-mission interactive sessions remain untouched by default; mission-bound sessions enforce all 4 hook points live.',
    },
    {
        profile: 'interactive_yolo_or_bypass',
        preToolUse: 'not_intercepted',
        postEdit: 'workspace_fallback',
        preCommit: 'enforced',
        onStop: 'enforced',
        wiredInRuntime: false,
        note: 'Interactive bypass/yolo modes do not intercept individual tool calls; deterministic mission hooks apply to mission-gated sessions.',
    },
    {
        profile: 'linux_shared_codex_sandbox_managed',
        preToolUse: 'not_intercepted',
        postEdit: 'workspace_fallback',
        preCommit: 'enforced',
        onStop: 'enforced',
        wiredInRuntime: false,
        note: 'Non-mission Linux shared Codex runs with sandboxManagedByLmc (approvalPolicy=never inside bwrap); managed preToolUse hooks require missionGated=true.',
    },
];

export const ClosureTrustSnapshotSchema = z.object({
    canonicalRepoRoot: z.string().min(1).max(512),
    worktreeRoot: z.string().min(1).max(512),
    closureDigest: z.string().regex(ACTION_DIGEST_HEX_RE),
    fileHashes: z.record(z.string(), z.string()),
    closureFiles: z.array(z.string()),
    evaluatedAt: z.number().int().nonnegative(),
});
export type ClosureTrustSnapshot = z.infer<typeof ClosureTrustSnapshotSchema>;

export const TrustLedgerEntrySchema = z.object({
    accountId: z.string().min(1).max(128),
    canonicalRepoRoot: z.string().min(1).max(512),
    closureDigest: z.string().regex(ACTION_DIGEST_HEX_RE),
    fileHashes: z.record(z.string(), z.string()),
    approvedByWebAt: z.number().int().nonnegative(),
    approvalId: z.string().regex(MISSION_ID_RE),
    expiresAt: z.number().int().nonnegative().optional(),
    updatedAt: z.number().int().nonnegative(),
});
export type TrustLedgerEntry = z.infer<typeof TrustLedgerEntrySchema>;

export const MAX_BLOCKING_HOOK_STRIKES_PER_TURN = 3;
export const MAX_ADVISORY_HOOK_INJECTIONS_PER_TURN = 3;

// --- Phase B1: Anti-Automation Pacing, Morning Brief & Voice Proxy ---

export const MissionPacingDecisionSchema = z.object({
    decision: z.enum(['proceed', 'delay', 'cooldown', 'yield', 'defer']),
    awaitingDelegates: z.literal(true).optional(),
    delayMs: z.number().int().nonnegative(),
    nextEligibleAt: z.number().int().nonnegative(),
    pauseReason: MissionPauseReasonSchema.optional(),
    effectiveReserveFloorPct: z.number().int().min(5).max(80),
    stickySubscriptionFingerprint: z.string().max(128).optional(),
    reason: z.string().max(300),
});
export type MissionPacingDecision = z.infer<typeof MissionPacingDecisionSchema>;

export const MissionMorningBriefItemSchema = z.object({
    missionId: z.string().regex(MISSION_ID_RE),
    title: z.string().max(160),
    status: MissionStatusSchema,
    usedTurns: z.number().int().nonnegative(),
    usedTotalTokens: z.number().int().nonnegative(),
    hasPendingApproval: z.boolean(),
    modifiedTestFilesCount: z.number().int().nonnegative(),
    requireCrossModelReview: z.boolean(),
    lastOutput: z.string().max(300).optional(),
    updatedAt: z.number().int().nonnegative(),
});
export type MissionMorningBriefItem = z.infer<typeof MissionMorningBriefItemSchema>;

export const MissionMorningBriefSchema = z.object({
    generatedAt: z.number().int().nonnegative(),
    windowHours: z.number().int().min(1).max(168),
    summary: z.object({
        total: z.number().int().nonnegative(),
        completed: z.number().int().nonnegative(),
        awaitingApproval: z.number().int().nonnegative(),
        running: z.number().int().nonnegative(),
        blockedOrPaused: z.number().int().nonnegative(),
        totalTurns: z.number().int().nonnegative(),
        totalTokens: z.number().int().nonnegative(),
    }),
    items: z.array(MissionMorningBriefItemSchema),
});
export type MissionMorningBrief = z.infer<typeof MissionMorningBriefSchema>;

export const VOICE_MAX_AUDIO_BYTES = 10 * 1024 * 1024;

export const VoiceAdminConfigSchema = z.object({
    enabled: z.boolean().default(false),
    whisperBaseUrl: z.string().max(512).default(''),
    model: z.string().max(128).default('whisper-1'),
    language: z.string().max(32).default(''),
    timeoutMs: z.number().int().min(3_000).max(120_000).default(30_000),
    hasApiKey: z.boolean().default(false),
    /** Seamless Voice Commander toggle (VAD + fast-path / director LLM routing + short spoken confirmation). */
    commanderEnabled: z.boolean().default(true),
    /** Optional OpenAI-compatible chat completions endpoint (e.g. intranet local LLM) for ambiguous voice intents. */
    directorBaseUrl: z.string().max(512).default(''),
    directorModel: z.string().max(128).default(''),
    hasDirectorApiKey: z.boolean().default(false),
    /** Optional OpenAI-compatible TTS endpoint (`/v1/audio/speech`); falls back to browser Web Speech TTS when blank. */
    ttsBaseUrl: z.string().max(512).default(''),
    ttsModel: z.string().max(128).default(''),
    ttsVoice: z.string().max(64).default(''),
    hasTtsApiKey: z.boolean().default(false),
    updatedAt: z.number().int().nonnegative().optional(),
    updatedBy: z.string().max(128).optional(),
});
export type VoiceAdminConfig = z.infer<typeof VoiceAdminConfigSchema>;

export const VoicePublicConfigSchema = z.object({
    enabled: z.boolean(),
    configured: z.boolean(),
    maxAudioBytes: z.number().int().positive(),
    model: z.string().max(128).optional(),
    language: z.string().max(32).optional(),
    commanderEnabled: z.boolean().optional(),
    directorConfigured: z.boolean().optional(),
    ttsConfigured: z.boolean().optional(),
});
export type VoicePublicConfig = z.infer<typeof VoicePublicConfigSchema>;

export const VoiceTranscribeResponseSchema = z.object({
    ok: z.literal(true),
    text: z.string(),
    language: z.string().optional(),
    durationSec: z.number().nonnegative().optional(),
});
export type VoiceTranscribeResponse = z.infer<typeof VoiceTranscribeResponseSchema>;

export const VoiceCommandContextSchema = z.object({
    activeSessionId: z.string().max(128).optional(),
    activeSessionTitle: z.string().max(200).optional(),
    activeSessionBusy: z.boolean().optional(),
    inReadingRoom: z.boolean().optional(),
    pendingPermissions: z.array(z.object({
        id: z.string().min(1).max(128),
        sessionId: z.string().min(1).max(128),
        toolName: z.string().max(128),
        summary: z.string().max(200).optional(),
    }).strict()).max(12).optional(),
    recentSessions: z.array(z.object({
        id: z.string().min(1).max(128),
        title: z.string().max(200),
        active: z.boolean().optional(),
    }).strict()).max(24).optional(),
    specialists: z.array(z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(80),
        role: z.string().max(120).optional(),
    }).strict()).max(24).optional(),
}).strict();
export type VoiceCommandContext = z.infer<typeof VoiceCommandContextSchema>;

export const VoiceCommandRequestSchema = z.object({
    transcript: z.string().trim().min(1).max(2_000),
    locale: z.string().max(32).optional(),
    context: VoiceCommandContextSchema.default({}),
}).strict();
export type VoiceCommandRequest = z.infer<typeof VoiceCommandRequestSchema>;

export const VoiceCommandActionSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('abort_turn') }).strict(),
    z.object({ type: z.literal('interrupt_and_steer'), text: z.string().min(1).max(2_000) }).strict(),
    z.object({
        type: z.literal('approve_permission'),
        permissionId: z.string().min(1).max(128),
        sessionId: z.string().min(1).max(128),
    }).strict(),
    z.object({
        type: z.literal('reject_permission'),
        permissionId: z.string().min(1).max(128),
        sessionId: z.string().min(1).max(128),
        reason: z.string().max(300).optional(),
    }).strict(),
    z.object({
        type: z.literal('switch_session'),
        sessionId: z.string().min(1).max(128),
        sessionTitle: z.string().max(200).optional(),
    }).strict(),
    z.object({
        type: z.literal('open_route'),
        route: z.enum(['reading_room', 'resources', 'inbox', 'new_session']),
    }).strict(),
    z.object({
        type: z.literal('dispatch_specialist'),
        specialistId: z.string().min(1).max(128),
        specialistName: z.string().max(80),
        prompt: z.string().min(1).max(2_000),
    }).strict(),
    z.object({
        type: z.literal('reading_room_ask'),
        question: z.string().min(1).max(2_000),
    }).strict(),
    z.object({
        type: z.literal('send_to_session'),
        text: z.string().min(1).max(2_000),
        sessionId: z.string().max(128).optional(),
    }).strict(),
    z.object({
        type: z.literal('noop'),
        reason: z.string().max(240),
    }).strict(),
]);
export type VoiceCommandAction = z.infer<typeof VoiceCommandActionSchema>;

export const VoiceCommandResponseSchema = z.object({
    ok: z.literal(true),
    source: z.enum(['fast_path', 'director_llm']),
    action: VoiceCommandActionSchema,
    spokenReply: z.string().max(180),
    requiresConfirm: z.boolean(),
    confidence: z.number().min(0).max(1),
}).strict();
export type VoiceCommandResponse = z.infer<typeof VoiceCommandResponseSchema>;

export const VoiceTtsRequestSchema = z.object({
    text: z.string().trim().min(1).max(240),
    voice: z.string().max(64).optional(),
}).strict();
export type VoiceTtsRequest = z.infer<typeof VoiceTtsRequestSchema>;
