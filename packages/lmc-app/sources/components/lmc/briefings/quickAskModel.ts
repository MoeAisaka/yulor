import type { ModelCatalogs } from 'lmc-wire';
import { getAvailableModels, getEffortLevelsForModel, type ModelMode } from '@/components/modelModeOptions';
import type { AccountRole, EffectiveMemberPolicy } from '@/sync/apiAccounts';
import { getAdminSharingOverviewSnapshot } from '@/sync/adminSharingOverview';
import { machineModelMetadata } from '@/sync/modelCatalogMetadata';
import { sessionSetAgentModes, sessionUpdateMetadata } from '@/sync/ops';
import { storage } from '@/sync/storage';
import type { Machine, Metadata, Session } from '@/sync/storageTypes';
import { t } from '@/text';
import { isMachineOnline } from '@/utils/machineUtils';
import {
    filterEffortsByPolicy,
    filterModelsByPolicy,
    isEffortAllowedByPolicy,
    isEngineWorkerOnly,
} from '@/utils/lmc/memberModelPolicy';

export interface QuickAskGeminiProfile {
    modelMode?: string;
    effortLevel?: string;
}

const FAST_FALLBACK_GEMINI_MODELS = [
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite-preview',
    'gemini-2.5-flash-lite',
    'gemini-helium',
    'gemini-3-flash-preview',
    'gemini-2.5-flash',
    'gemini-4-neon',
] as const;

const DEEP_FALLBACK_GEMINI_MODELS = [
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-helium',
    'gemini-4-hydrogen',
] as const;

/** Only real Gemini conversation models qualify — excludes Claude, Codex/GPT, default placeholders, and orchestrator presets. */
export function isQuickAskGeminiModelId(id: string | null | undefined): boolean {
    if (typeof id !== 'string') return false;
    const key = id.trim().toLowerCase();
    return key.startsWith('gemini-') && !key.includes('orchestrator');
}

/** Lower rank = faster latency tier for Quick Ask. */
export function rankFastGeminiModel(id: string): number {
    const lower = id.trim().toLowerCase();
    if (lower.includes('hydrogen') || lower.includes('flash-lite')) return 0;
    if (lower.includes('helium') || lower.includes('flash')) return 1;
    if (lower.includes('neon')) return 2;
    return 3;
}

/** Lower rank = preferred deep-conversation model (Gemini Neon first). */
export function rankDeepGeminiModel(id: string): number {
    const lower = id.trim().toLowerCase();
    if (lower === 'gemini-4-neon') return 0;
    if (lower.includes('neon')) return 1;
    if (lower.includes('carbon')) return 2;
    if (lower.includes('helium') || lower.includes('flash')) return 3;
    if (lower.includes('hydrogen') || lower.includes('flash-lite')) return 4;
    return 5;
}

export function canMachineRunQuickAskGemini(machine: Machine | null | undefined): boolean {
    if (!machine || !isMachineOnline(machine)) return false;
    return machine.metadata?.cliAvailability?.agy !== false;
}

function pickEffort(
    preference: readonly string[],
    offered: readonly string[] | null,
    policy: EffectiveMemberPolicy | null | undefined,
    accountRole: AccountRole | null | undefined,
    modelKey?: string,
): string | undefined {
    const effectivePolicy = (accountRole === 'admin' || accountRole === 'executive') ? null : policy;
    if (offered !== null) {
        if (offered.length === 0) return undefined;
        const filtered = filterEffortsByPolicy(
            offered.map((key) => ({ key, name: key })),
            effectivePolicy,
            'agy',
            modelKey,
        ).map((item) => item.key);
        for (const want of preference) {
            if (filtered.includes(want)) return want;
        }
        return filtered[0];
    }
    for (const want of preference) {
        if (!effectivePolicy || isEffortAllowedByPolicy(want, effectivePolicy, 'agy', modelKey)) {
            return want;
        }
    }
    return undefined;
}

function agyCatalogMetadata(
    machine: Machine | null | undefined,
    modelCatalogs?: ModelCatalogs | null,
): Metadata | undefined {
    const resolvedCatalogs = machine?.metadata?.modelCatalogs?.agy
        ? machine.metadata.modelCatalogs
        : (modelCatalogs?.agy ? modelCatalogs : undefined);
    if (!machine && !resolvedCatalogs) return undefined;
    const base = machine ? machineModelMetadata(machine.metadata) : { path: '', host: '' };
    return {
        ...base,
        flavor: 'agy',
        ...(resolvedCatalogs ? { modelCatalogs: resolvedCatalogs } : {}),
    };
}

function selectGeminiProfile(input: {
    machine?: Machine | null;
    modelCatalogs?: ModelCatalogs | null;
    availableModels?: readonly ModelMode[];
    policy?: EffectiveMemberPolicy | null;
    accountRole?: AccountRole | null;
    rank: (id: string) => number;
    fallbackModels: readonly string[];
    effortPreference: readonly string[];
}): QuickAskGeminiProfile {
    const { machine, modelCatalogs, policy, accountRole, rank, fallbackModels, effortPreference } = input;
    const effectivePolicy = (accountRole === 'admin' || accountRole === 'executive') ? null : policy;
    if (effectivePolicy && isEngineWorkerOnly('agy', effectivePolicy, accountRole)) {
        return {};
    }

    const allowedList = (effectivePolicy?.modelPolicy?.allowedModels?.agy ?? [])
        .map((m) => m.trim())
        .filter(Boolean);
    const allowedKeys = new Set(allowedList.map((m) => m.toLowerCase()));
    const workerOnlySet = new Set(
        (effectivePolicy?.modelPolicy?.workerOnlyModels?.agy ?? []).map((m) => m.trim().toLowerCase()),
    );

    const catalogMeta = agyCatalogMetadata(machine, modelCatalogs);
    const rawAgyCatalog = catalogMeta?.modelCatalogs?.agy;
    const hasAgyCatalog = Boolean(
        input.availableModels
        || (rawAgyCatalog && rawAgyCatalog.models.length > 0),
    );
    const rawCatalogModels: ModelMode[] = input.availableModels
        ? [...input.availableModels]
        : (rawAgyCatalog && rawAgyCatalog.models.length > 0
            ? (rawAgyCatalog.stale
                ? rawAgyCatalog.models.map((m) => ({ key: m.id, name: m.name, aliases: m.aliases, description: null }))
                : getAvailableModels('agy', catalogMeta, t))
            : []);
    // Keep only concrete reported Gemini models matching policy allowlist (never let empty policy intersection widen to all models).
    const geminiOnly = rawCatalogModels.filter((m) => isQuickAskGeminiModelId(m.key));
    const policyFiltered = filterModelsByPolicy('agy', geminiOnly, effectivePolicy, {
        accountRole,
        sessionRole: 'interactive',
    }).filter((m) => isQuickAskGeminiModelId(m.key)
        && !workerOnlySet.has(m.key.trim().toLowerCase())
        && (allowedKeys.size === 0 || [m.key, ...(m.aliases ?? [])].some((k) => allowedKeys.has(k.trim().toLowerCase()))));

    if (policyFiltered.length > 0) {
        const chosen = [...policyFiltered].sort((a, b) => rank(a.key) - rank(b.key))[0];
        const catalogEntry = rawAgyCatalog?.models.find(
            (m) => m.id === chosen.key || m.aliases?.includes(chosen.key),
        );
        const offeredEfforts: readonly string[] | null = catalogEntry && Array.isArray(catalogEntry.efforts)
            ? getEffortLevelsForModel('agy', chosen.key, catalogMeta, t).map((e) => e.key)
            : null;
        const effortLevel = pickEffort(effortPreference, offeredEfforts, effectivePolicy, accountRole, chosen.key);
        return { modelMode: chosen.key, ...(effortLevel ? { effortLevel } : {}) };
    }

    // When a live/cached agy catalog is known and none of its Gemini models are permitted, do not fabricate a fallback model.
    if (hasAgyCatalog) return {};

    // No catalog yet (e.g. cold cluster launch): intersect policy allowlist with known Gemini tiers.
    const allowedGemini = allowedList
        .filter((m) => isQuickAskGeminiModelId(m) && !workerOnlySet.has(m.toLowerCase()));
    const pool = allowedGemini.length > 0
        ? [...allowedGemini].sort((a, b) => rank(a) - rank(b))
        : (allowedList.length > 0 ? [] : fallbackModels.filter((m) => !workerOnlySet.has(m.toLowerCase())));
    const chosenKey = pool[0];
    if (!chosenKey) return {};
    const effortLevel = pickEffort(effortPreference, null, effectivePolicy, accountRole, chosenKey);
    return { modelMode: chosenKey, ...(effortLevel ? { effortLevel } : {}) };
}

/** Fastest authorized Gemini model + lowest effort for low-latency Quick Ask answers. */
export function resolveQuickAskGeminiProfile(input: {
    machine?: Machine | null;
    modelCatalogs?: ModelCatalogs | null;
    availableModels?: readonly ModelMode[];
    policy?: EffectiveMemberPolicy | null;
    accountRole?: AccountRole | null;
}): QuickAskGeminiProfile {
    return selectGeminiProfile({
        ...input,
        rank: rankFastGeminiModel,
        fallbackModels: FAST_FALLBACK_GEMINI_MODELS,
        effortPreference: ['low', 'medium', 'high'],
    });
}

/** High-capability Gemini Neon (high effort) for full deep conversation handoff. */
export function resolveDeepChatGeminiProfile(input: {
    machine?: Machine | null;
    modelCatalogs?: ModelCatalogs | null;
    availableModels?: readonly ModelMode[];
    policy?: EffectiveMemberPolicy | null;
    accountRole?: AccountRole | null;
}): QuickAskGeminiProfile {
    return selectGeminiProfile({
        ...input,
        rank: rankDeepGeminiModel,
        fallbackModels: DEEP_FALLBACK_GEMINI_MODELS,
        effortPreference: ['high', 'medium', 'xhigh', 'low'],
    });
}

/**
 * Returns true when an interactive Gemini session still looks like an unpromoted
 * fast/low Quick Ask session (either marked in metadata or tracked in the client store).
 */
export function isUnpromotedQuickAskGeminiSession(
    session: Session | null | undefined,
    trackedQuickAsk: boolean,
    alreadyPromoted: boolean,
): boolean {
    if (!session || alreadyPromoted) return false;
    const meta = session.metadata;
    if (!meta) return false;
    if (Boolean((meta as Record<string, unknown>).quickAskPromotedAt)) return false;
    if (meta.flavor && meta.flavor !== 'agy') return false;
    if (session.shared && !session.accessActions?.includes('configure')) return false;
    const isQuickAsk = trackedQuickAsk
        || (meta.loungeQuickAsk as { mode?: unknown } | null | undefined)?.mode === 'quick_ask';
    if (!isQuickAsk) return false;
    const currentModel = session.modelMode ?? meta.modelMode ?? '';
    const currentEffort = session.effortLevel ?? meta.effortLevel ?? '';
    const trimmedModel = typeof currentModel === 'string' ? currentModel.trim() : '';
    const baseModel = trimmedModel
        ? trimmedModel.toLowerCase().replace(/-(?:low|medium|high|xhigh|max)$/i, '')
        : '';
    // Upgrade when still on a fast latency tier (Hydrogen/Flash-Lite/Helium/Flash) or low effort.
    if (baseModel && isQuickAskGeminiModelId(baseModel) && rankFastGeminiModel(baseModel) < 2) return true;
    if (currentEffort === 'low' || /-low$/i.test(trimmedModel)) return true;
    return false;
}

/**
 * When a user promotes a Quick Ask card into full chat ("深度对话") or enters a Quick Ask
 * session directly from the sidebar, automatically switch Gemini sessions up to
 * Gemini Neon · High (respecting member policy and live machine catalog).
 */
export function upgradeQuickAskSessionToDeep(sessionId: string): QuickAskGeminiProfile | null {
    const state = storage.getState();
    const session: Session | undefined = state.sessions?.[sessionId];
    // Wait until session metadata is hydrated so sessionSetAgentModes never throws & rolls back.
    if (!session?.metadata) return null;
    const flavor = session?.metadata?.flavor;
    // Never touch non-Gemini sessions (e.g. legacy sessions), and skip read-only shared sessions.
    if (flavor && flavor !== 'agy') return null;
    if (session?.shared && !session.accessActions?.includes('configure')) return null;

    const overview = getAdminSharingOverviewSnapshot();
    // Wait until account role & member policy finish loading so restricted accounts never briefly promote above policy.
    if (!overview.loaded) return null;
    const accountRole: AccountRole | null = overview.isAdmin ? 'admin' : overview.accountRole;
    const machineId = session?.metadata?.machineId;
    const machine = machineId ? state.machines?.[machineId] ?? null : null;
    const extraCatalogs = session?.metadata?.modelCatalogs
        ?? (state.sharedCluster?.modelCatalogs as ModelCatalogs | undefined)
        ?? null;
    const target = resolveDeepChatGeminiProfile({
        machine,
        modelCatalogs: extraCatalogs,
        policy: overview.effectivePolicy,
        accountRole,
    });
    if (!target.modelMode && !target.effortLevel) return null;
    sessionSetAgentModes(sessionId, {
        ...(target.modelMode ? { modelMode: target.modelMode } : {}),
        ...(target.effortLevel ? { effortLevel: target.effortLevel } : {}),
    });
    // Persist cross-device promotion marker (without touching loungeQuickAsk.mode used by runtimeScope isolation)
    // so a later manual downgrade on another device/browser/restart is never overwritten.
    if (!session.shared && typeof sessionUpdateMetadata === 'function' && !(session.metadata as Record<string, unknown>).quickAskPromotedAt) {
        void Promise.resolve(sessionUpdateMetadata(sessionId, (metadata) => (
            metadata.quickAskPromotedAt ? metadata : { ...metadata, quickAskPromotedAt: Date.now() }
        ))).catch(() => {});
    }
    return target;
}
