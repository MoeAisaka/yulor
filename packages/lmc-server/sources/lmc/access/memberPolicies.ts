import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AccessError, type AccountRole } from './policy';

const SAFE_ID = /^[A-Za-z0-9_-]{1,191}$/;

export const PROMPT_REVIEW_LEVELS = ['strict', 'none'] as const;
export type PromptReviewLevel = (typeof PROMPT_REVIEW_LEVELS)[number];

export const EFFORT_LEVEL_NAMES = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevelName = (typeof EFFORT_LEVEL_NAMES)[number];

export const POLICY_ENGINES = ['claude', 'codex', 'agy'] as const;
export type PolicyEngine = (typeof POLICY_ENGINES)[number];

export const MemberModelPolicySchema = z
    .object({
        /** Per-engine model allowlist; omitted or empty array means all models allowed for that engine. */
        allowedModels: z
            .object({
                claude: z.array(z.string().min(1).max(128)).max(64).optional(),
                codex: z.array(z.string().min(1).max(128)).max(64).optional(),
                agy: z.array(z.string().min(1).max(128)).max(64).optional(),
            })
            .strict()
            .optional(),
        /** Allowed thinking effort levels; omitted or empty array means all effort levels allowed. */
        allowedEffortLevels: z.array(z.enum(EFFORT_LEVEL_NAMES)).max(8).optional(),
        /** Whether Fast Mode is permitted for this account (defaults to true). */
        allowFastMode: z.boolean().optional(),
    })
    .strict();

export const MemberGovernancePolicySchema = z
    .object({
        promptReviewLevel: z.enum(PROMPT_REVIEW_LEVELS).optional(),
        modelPolicy: MemberModelPolicySchema.optional(),
        adminNote: z.string().max(64).optional(),
        updatedAt: z.number().int().nonnegative().optional(),
        updatedBy: z.string().regex(SAFE_ID).optional(),
    })
    .strict();

export const MemberAdminNotePatchSchema = z
    .object({
        note: z.string().max(128).nullable(),
    })
    .strict();

export function normalizeAdminNote(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (!cleaned) return null;
    if (cleaned.length > 64) {
        throw new AccessError(400, 'invalid_note', '备注长度不能超过 64 个字符');
    }
    return cleaned;
}

export const MemberGovernancePolicyPatchSchema = z
    .object({
        promptReviewLevel: z.enum(PROMPT_REVIEW_LEVELS).optional(),
        modelPolicy: MemberModelPolicySchema.optional(),
    })
    .strict();

export type MemberModelPolicy = z.infer<typeof MemberModelPolicySchema>;
export type MemberGovernancePolicy = z.infer<typeof MemberGovernancePolicySchema>;
export type MemberGovernancePolicyPatch = z.infer<typeof MemberGovernancePolicyPatchSchema>;

export interface EffectiveMemberPolicy {
    promptReviewLevel: PromptReviewLevel;
    modelPolicy: {
        allowedModels: Partial<Record<PolicyEngine, string[]>>;
        allowedEffortLevels: EffortLevelName[];
        allowFastMode: boolean;
    };
    updatedAt: number | null;
    updatedBy: string | null;
}

interface StoredMemberPolicies {
    schemaVersion: 1;
    accounts: Record<string, MemberGovernancePolicy>;
}

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-member-policies.json');
}

function normalizeModelPolicy(raw?: MemberModelPolicy): MemberModelPolicy {
    if (!raw) return { allowFastMode: true };
    const allowedModels: Partial<Record<PolicyEngine, string[]>> = {};
    if (raw.allowedModels) {
        for (const eng of POLICY_ENGINES) {
            const list = raw.allowedModels[eng];
            if (Array.isArray(list) && list.length > 0) {
                allowedModels[eng] = Array.from(new Set(list.map((s) => s.trim()).filter(Boolean)));
            }
        }
    }
    const allowedEffortLevels = Array.isArray(raw.allowedEffortLevels) && raw.allowedEffortLevels.length > 0
        ? Array.from(new Set(raw.allowedEffortLevels))
        : undefined;
    return {
        ...(Object.keys(allowedModels).length > 0 ? { allowedModels } : {}),
        ...(allowedEffortLevels ? { allowedEffortLevels } : {}),
        allowFastMode: raw.allowFastMode !== false,
    };
}

function readState(): StoredMemberPolicies {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        return { schemaVersion: 1, accounts: {} };
    }
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        const accounts: Record<string, MemberGovernancePolicy> = {};
        if (raw?.accounts && typeof raw.accounts === 'object' && !Array.isArray(raw.accounts)) {
            for (const [id, entry] of Object.entries(raw.accounts)) {
                if (!SAFE_ID.test(id)) continue;
                const parsed = MemberGovernancePolicySchema.safeParse(entry);
                if (parsed.success) accounts[id] = parsed.data;
            }
        }
        return { schemaVersion: 1, accounts };
    } catch {
        return { schemaVersion: 1, accounts: {} };
    }
}

function writeState(state: StoredMemberPolicies): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {}
        }
    }
}

export function resolveEffectiveMemberPolicy(
    accountId: string,
    role: AccountRole,
    stored?: MemberGovernancePolicy | null,
): EffectiveMemberPolicy {
    const record = stored !== undefined ? stored : memberPolicyStore.get(accountId);
    const defaultPromptLevel: PromptReviewLevel = role === 'admin' ? 'none' : 'strict';
    const promptReviewLevel = record?.promptReviewLevel ?? defaultPromptLevel;
    const normalizedModel = normalizeModelPolicy(record?.modelPolicy);
    return {
        promptReviewLevel,
        modelPolicy: {
            allowedModels: normalizedModel.allowedModels ?? {},
            allowedEffortLevels: normalizedModel.allowedEffortLevels ?? [],
            allowFastMode: normalizedModel.allowFastMode !== false,
        },
        updatedAt: record?.updatedAt ?? null,
        updatedBy: record?.updatedBy ?? null,
    };
}

const EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max)$/i;

export function assertModelSelectionAllowed(input: {
    role: AccountRole;
    policy: EffectiveMemberPolicy;
    engine?: string | null;
    modelMode?: string | null;
    effortLevel?: string | null;
    fastMode?: boolean | null;
    bypassForAdmin?: boolean;
}): void {
    if (input.role === 'admin' && input.bypassForAdmin !== false) return;
    const mp = input.policy.modelPolicy;

    const eng = input.engine === 'claude' || input.engine === 'codex' || input.engine === 'agy'
        ? input.engine
        : null;

    let impliedEffort: EffortLevelName | null = null;

    if (input.modelMode && eng) {
        const normalizedModel = input.modelMode.trim().toLowerCase();
        const allowList = mp.allowedModels[eng];
        const hasAllowList = Array.isArray(allowList) && allowList.length > 0;
        const normalizedAllow = hasAllowList
            ? new Set(allowList.map((s) => s.trim().toLowerCase()).filter(Boolean))
            : null;
        const exactMatch = normalizedAllow ? normalizedAllow.has(normalizedModel) : false;

        if (hasAllowList && !exactMatch) {
            // Antigravity (and effort-encoded model aliases) fold the effort tier into
            // the model string (e.g. `gemini-4-neon-high`). Strip a trailing effort suffix
            // to match the canonical catalog ID while still enforcing `allowedEffortLevels`.
            const suffixMatch = EFFORT_SUFFIX_RE.exec(normalizedModel);
            const baseModel = suffixMatch?.[1];
            const suffixEffort = suffixMatch?.[2]?.toLowerCase() as EffortLevelName | undefined;
            if (baseModel && suffixEffort && normalizedAllow!.has(baseModel)) {
                impliedEffort = suffixEffort;
            } else {
                throw new AccessError(403, 'model_forbidden', `当前账号无权使用模型「${input.modelMode}」，请联系管理员调整模型权限`);
            }
        } else if (eng === 'agy' && !exactMatch) {
            const suffixMatch = EFFORT_SUFFIX_RE.exec(normalizedModel);
            if (suffixMatch?.[2]) {
                impliedEffort = suffixMatch[2].toLowerCase() as EffortLevelName;
            }
        }
    }

    if (mp.allowedEffortLevels.length > 0) {
        const effortsToCheck = [
            input.effortLevel ? input.effortLevel.trim().toLowerCase() : null,
            impliedEffort,
        ].filter((value): value is string => Boolean(value));
        for (const effort of effortsToCheck) {
            if (!mp.allowedEffortLevels.includes(effort as EffortLevelName)) {
                throw new AccessError(403, 'effort_forbidden', `当前账号无权使用思考层级「${effort}」，允许档位：${mp.allowedEffortLevels.join(' / ')}`);
            }
        }
    }

    if (input.fastMode === true && mp.allowFastMode === false) {
        throw new AccessError(403, 'fast_mode_forbidden', '当前账号未获授权开启加速模式（Fast Mode）');
    }
}

export const memberPolicyStore = {
    get(accountId: string): MemberGovernancePolicy | null {
        if (!SAFE_ID.test(accountId)) return null;
        return readState().accounts[accountId] ?? null;
    },
    list(accountIds: string[]): Record<string, MemberGovernancePolicy> {
        const state = readState();
        const out: Record<string, MemberGovernancePolicy> = {};
        for (const id of accountIds) {
            if (state.accounts[id]) out[id] = state.accounts[id];
        }
        return out;
    },
    getAdminNote(accountId: string): string | null {
        if (!SAFE_ID.test(accountId)) return null;
        const note = readState().accounts[accountId]?.adminNote;
        return typeof note === 'string' && note.trim() ? note.trim() : null;
    },
    listAdminNotes(accountIds: string[]): Record<string, string> {
        const state = readState();
        const out: Record<string, string> = {};
        for (const id of accountIds) {
            const note = state.accounts[id]?.adminNote;
            if (typeof note === 'string' && note.trim()) out[id] = note.trim();
        }
        return out;
    },
    setAdminNote(accountId: string, rawNote: string | null, actorId: string): string | null {
        if (!SAFE_ID.test(accountId)) throw new AccessError(400, 'invalid_account', '账号 ID 无效');
        const note = normalizeAdminNote(rawNote);
        const state = readState();
        const prev = state.accounts[accountId] ?? {};
        const next: MemberGovernancePolicy = {
            ...prev,
            updatedAt: Date.now(),
            updatedBy: actorId,
        };
        if (note) {
            next.adminNote = note;
        } else {
            delete next.adminNote;
        }
        state.accounts[accountId] = next;
        writeState(state);
        return note;
    },
    set(accountId: string, patch: MemberGovernancePolicyPatch, actorId: string): MemberGovernancePolicy {
        if (!SAFE_ID.test(accountId)) throw new AccessError(400, 'invalid_account', '账号 ID 无效');
        const parsed = MemberGovernancePolicyPatchSchema.parse(patch);
        const state = readState();
        const prev = state.accounts[accountId] ?? {};
        const next: MemberGovernancePolicy = {
            ...prev,
            ...(parsed.promptReviewLevel !== undefined ? { promptReviewLevel: parsed.promptReviewLevel } : {}),
            ...(parsed.modelPolicy !== undefined ? { modelPolicy: normalizeModelPolicy(parsed.modelPolicy) } : {}),
            updatedAt: Date.now(),
            updatedBy: actorId,
        };
        state.accounts[accountId] = next;
        writeState(state);
        return next;
    },
};
