import type { EffortLevel, ModelMode } from '@/components/modelModeOptions';
import { getAvailableModels, getEffortLevelsForModel } from '@/components/modelModeOptions';
import type { AccountRole, EffectiveMemberPolicy, EffortLevelName, PolicyEngine } from '@/sync/apiAccounts';
import type { Machine } from '@/sync/storageTypes';

const POLICY_ENGINE_SET = new Set<string>(['claude', 'codex', 'agy']);
const EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max|ultra)$/i;
const EFFORT_ORDER: readonly EffortLevelName[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

export type CatalogModelPolicyOption = {
    key: string;
    name: string;
    efforts: EffortLevelName[];
};

export function asPolicyEngine(flavor: string | null | undefined): PolicyEngine | null {
    if (!flavor || !POLICY_ENGINE_SET.has(flavor)) return null;
    return flavor as PolicyEngine;
}

function modelMatchesAllowlist(model: ModelMode, allowedSet: Set<string>): boolean {
    if (allowedSet.has(model.key.toLowerCase())) return true;
    if (model.modelId && allowedSet.has(model.modelId.toLowerCase())) return true;
    if (Array.isArray(model.aliases)) {
        for (const alias of model.aliases) {
            if (allowedSet.has(alias.toLowerCase())) return true;
        }
    }
    return false;
}

function extractModelCandidateKeys(model: ModelMode | string | null | undefined): string[] {
    if (!model) return [];
    const rawKeys: string[] = [];
    if (typeof model === 'string') {
        rawKeys.push(model);
    } else {
        rawKeys.push(model.key);
        if (model.modelId) rawKeys.push(model.modelId);
        if (Array.isArray(model.aliases)) rawKeys.push(...model.aliases);
    }
    const candidates: string[] = [];
    const seen = new Set<string>();
    const add = (value: string) => {
        const lower = value.trim().toLowerCase();
        if (!lower || lower === 'default' || seen.has(lower)) return;
        seen.add(lower);
        candidates.push(lower);
    };
    for (const raw of rawKeys) {
        add(raw);
        const match = EFFORT_SUFFIX_RE.exec(raw.trim());
        if (match?.[1]) add(match[1]);
    }
    return candidates;
}

export function resolveAllowedEffortsForModel(
    policy: EffectiveMemberPolicy | null | undefined,
    flavor?: string | null,
    model?: ModelMode | string | null,
): EffortLevelName[] | null {
    if (!policy) return null;
    const engine = asPolicyEngine(flavor);
    const engineEffortMap = engine ? policy.modelPolicy.modelEffortLevels?.[engine] : undefined;
    if (engineEffortMap) {
        const candidates = extractModelCandidateKeys(model);
        if (candidates.length > 0) {
            const lowerMap = new Map<string, EffortLevelName[]>();
            for (const [k, levels] of Object.entries(engineEffortMap)) {
                if (Array.isArray(levels) && levels.length > 0) {
                    lowerMap.set(k.trim().toLowerCase(), levels);
                }
            }
            for (const candidate of candidates) {
                const matched = lowerMap.get(candidate);
                if (matched && matched.length > 0) {
                    return matched;
                }
            }
        }
    }
    const globalAllowlist = policy.modelPolicy.allowedEffortLevels;
    if (Array.isArray(globalAllowlist) && globalAllowlist.length > 0) {
        return globalAllowlist;
    }
    return null;
}

export function isEffortAllowedByPolicy(
    effortKey: string | null | undefined,
    policy: EffectiveMemberPolicy | null | undefined,
    flavor?: string | null,
    model?: ModelMode | string | null,
): boolean {
    if (!effortKey || !policy) return true;
    const allowlist = resolveAllowedEffortsForModel(policy, flavor, model);
    if (!allowlist || allowlist.length === 0) return true;
    const target = effortKey.trim().toLowerCase();
    return allowlist.some((level) => level.trim().toLowerCase() === target);
}

const POLICY_ENGINE_NAMES: readonly PolicyEngine[] = ['claude', 'codex', 'agy'];

/**
 * Fills the worker-only fields an older server leaves out, so every reader can
 * rely on `[]` / `{}` instead of `undefined`. Unknown engines and blank model
 * keys are dropped rather than trusted.
 */
export function normalizeEffectiveMemberPolicy<T extends EffectiveMemberPolicy | null | undefined>(policy: T): T {
    if (!policy || !policy.modelPolicy) return policy;
    const raw = policy.modelPolicy as Partial<EffectiveMemberPolicy['modelPolicy']>;
    const workerOnlyEngines = Array.isArray(raw.workerOnlyEngines)
        ? POLICY_ENGINE_NAMES.filter((engine) => raw.workerOnlyEngines!.includes(engine))
        : [];
    const workerOnlyModels: Partial<Record<PolicyEngine, string[]>> = {};
    if (raw.workerOnlyModels && typeof raw.workerOnlyModels === 'object') {
        for (const engine of POLICY_ENGINE_NAMES) {
            const list = raw.workerOnlyModels[engine];
            if (!Array.isArray(list)) continue;
            const cleaned = Array.from(new Set(list.filter((key) => typeof key === 'string').map((key) => key.trim()).filter(Boolean)));
            if (cleaned.length > 0) workerOnlyModels[engine] = cleaned;
        }
    }
    const autoUpgradeModels = raw.autoUpgradeModels !== false;
    return { ...policy, modelPolicy: { ...policy.modelPolicy, workerOnlyEngines, workerOnlyModels, autoUpgradeModels } };
}

export type ModelPolicySessionRole = 'interactive' | 'worker';
export type ModelPolicyFilterOptions = {
    /** The viewer's account role. Administrators are never restricted. */
    accountRole?: AccountRole | null;
    /** `interactive` (default) hides worker-only engines and models; `worker` keeps them. */
    sessionRole?: ModelPolicySessionRole;
};

function toLowerSet(list: readonly string[] | undefined): Set<string> {
    const out = new Set<string>();
    if (!Array.isArray(list)) return out;
    for (const item of list) {
        if (typeof item !== 'string') continue;
        const lower = item.trim().toLowerCase();
        if (lower) out.add(lower);
    }
    return out;
}

/** Key, model id, aliases and their effort-stripped bases, checked against a lower-cased set. */
function modelMatchesKeySet(model: ModelMode | string, keySet: Set<string>): boolean {
    if (keySet.size === 0) return false;
    return extractModelCandidateKeys(model).some((candidate) => keySet.has(candidate));
}

/**
 * True when only delegated Worker sessions may run this engine. Administrators
 * are superordinate: for them this is always false.
 */
export function isEngineWorkerOnly(
    flavor: string | null | undefined,
    policy: EffectiveMemberPolicy | null | undefined,
    accountRole?: AccountRole | null,
): boolean {
    if (accountRole === 'admin' || accountRole === 'executive' || !policy) return false;
    const engine = asPolicyEngine(flavor);
    if (!engine) return false;
    const list = policy.modelPolicy.workerOnlyEngines;
    return Array.isArray(list) && list.includes(engine);
}

/**
 * True when an interactive session may not pick this model: either its engine
 * is worker-only, or the model itself is listed. Always false for administrators.
 */
export function isModelWorkerOnly(
    flavor: string | null | undefined,
    model: ModelMode | string | null | undefined,
    policy: EffectiveMemberPolicy | null | undefined,
    accountRole?: AccountRole | null,
): boolean {
    if (accountRole === 'admin' || accountRole === 'executive' || !policy) return false;
    const engine = asPolicyEngine(flavor);
    if (!engine) return false;
    if (isEngineWorkerOnly(engine, policy, accountRole)) return true;
    if (!model) return false;
    return modelMatchesKeySet(model, toLowerSet(policy.modelPolicy.workerOnlyModels?.[engine]));
}

/** Drops worker-only engines from a list offered to an interactive session. Unchanged for administrators. */
export function filterEnginesForInteractive<T extends string>(
    engines: readonly T[],
    policy: EffectiveMemberPolicy | null | undefined,
    accountRole?: AccountRole | null,
): T[] {
    if (accountRole === 'admin' || accountRole === 'executive' || !policy) return [...engines];
    return engines.filter((engine) => !isEngineWorkerOnly(engine, policy, accountRole));
}

export function filterModelsByPolicy(
    flavor: string | null | undefined,
    models: ModelMode[],
    policy: EffectiveMemberPolicy | null | undefined,
    options?: ModelPolicyFilterOptions,
): ModelMode[] {
    const engine = asPolicyEngine(flavor);
    if (!engine || !policy) return models;
    if (options?.accountRole === 'admin' || options?.accountRole === 'executive') return models;

    const sessionRole: ModelPolicySessionRole = options?.sessionRole ?? 'interactive';
    const allowedSet = toLowerSet(policy.modelPolicy.allowedModels?.[engine]);
    const workerOnlySet = toLowerSet(policy.modelPolicy.workerOnlyModels?.[engine]);

    if (sessionRole === 'worker') {
        // Workers may run the allowlist plus everything reserved for them.
        if (allowedSet.size === 0) return models;
        const workerSet = new Set<string>([...allowedSet, ...workerOnlySet]);
        const filtered = models.filter((model) => modelMatchesAllowlist(model, workerSet) || modelMatchesKeySet(model, workerOnlySet));
        return filtered.length > 0 ? filtered : models;
    }

    if (isEngineWorkerOnly(engine, policy, options?.accountRole)) return [];

    if (workerOnlySet.size === 0) {
        if (allowedSet.size === 0) return models;
        const filtered = models.filter((model) => modelMatchesAllowlist(model, allowedSet));
        // An allowlist that matches nothing in this catalog predates the catalog; keep the picker usable.
        return filtered.length > 0 ? filtered : models;
    }

    // With worker-only models in play the synthetic `default` entry goes too:
    // the engine's own default could resolve to a reserved model, so the
    // member picks a concrete allowed one instead.
    const interactive = models.filter((model) => model.key !== 'default' && !modelMatchesKeySet(model, workerOnlySet));
    if (allowedSet.size === 0) return interactive;

    const interactiveAllowed = new Set<string>([...allowedSet].filter((key) => !workerOnlySet.has(key)));
    // Every allowlisted model is reserved for Workers: nothing is left to pick interactively.
    if (interactiveAllowed.size === 0) return [];
    const filtered = interactive.filter((model) => modelMatchesAllowlist(model, interactiveAllowed));
    // Same stale-allowlist leniency as above, but never by handing back a reserved model.
    return filtered.length > 0 ? filtered : interactive;
}

/**
 * The model list for a session that is being viewed or continued.
 *
 * It is the interactive list — worker-only engines and models are never
 * offered for switching. Only a real Worker session (`isWorkerSession`) also
 * keeps its own active model when that one is reserved for Workers, pinned
 * first, so a member opening it still reads a proper model label.
 */
export function filterModelsForSessionView(
    flavor: string | null | undefined,
    models: ModelMode[],
    policy: EffectiveMemberPolicy | null | undefined,
    options?: { accountRole?: AccountRole | null; currentModelKey?: string | null; isWorkerSession?: boolean },
): ModelMode[] {
    const interactive = filterModelsByPolicy(flavor, models, policy, { accountRole: options?.accountRole, sessionRole: 'interactive' });
    if (interactive === models) return models;
    // An ordinary chat whose model was later reserved for Workers must fall back
    // to an allowed one; keeping it pinned would only earn a refusal on send.
    if (options?.isWorkerSession !== true) return interactive;
    const currentKey = options?.currentModelKey?.trim();
    if (!currentKey) return interactive;
    const matchesCurrent = (model: ModelMode) => model.key === currentKey || Boolean(model.aliases?.includes(currentKey));
    if (interactive.some(matchesCurrent)) return interactive;
    const active = models.find(matchesCurrent);
    if (!active || !isModelWorkerOnly(flavor, active, policy, options?.accountRole)) return interactive;
    return [active, ...interactive];
}

export function filterEffortsByPolicy(
    efforts: EffortLevel[],
    policy: EffectiveMemberPolicy | null | undefined,
    flavor?: string | null,
    model?: ModelMode | string | null,
): EffortLevel[] {
    if (!policy) return efforts;
    const allowlist = resolveAllowedEffortsForModel(policy, flavor, model);
    if (!allowlist || allowlist.length === 0) return efforts;

    const allowedSet = new Set(allowlist.map((s) => s.trim().toLowerCase()).filter(Boolean));
    if (allowedSet.size === 0) return efforts;

    const filtered = efforts.filter((level) => allowedSet.has(level.key.toLowerCase()));
    return filtered.length > 0 ? filtered : efforts;
}

export function isFastModeAllowedByPolicy(
    policy: EffectiveMemberPolicy | null | undefined,
): boolean {
    if (!policy) return true;
    return policy.modelPolicy.allowFastMode !== false;
}

export function hasModelRestrictions(policy: EffectiveMemberPolicy | null | undefined): boolean {
    if (!policy) return false;
    if (policy.modelPolicy.allowFastMode === false) return true;
    if (policy.modelPolicy.allowedEffortLevels.length > 0) return true;
    if ((policy.modelPolicy.workerOnlyEngines?.length ?? 0) > 0) return true;
    for (const eng of ['claude', 'codex', 'agy'] as const) {
        if ((policy.modelPolicy.workerOnlyModels?.[eng]?.length ?? 0) > 0) return true;
        if ((policy.modelPolicy.allowedModels[eng]?.length ?? 0) > 0) return true;
        const map = policy.modelPolicy.modelEffortLevels?.[eng];
        if (map && Object.values(map).some((list) => Array.isArray(list) && list.length > 0)) return true;
    }
    return false;
}

function normalizeKnownEfforts(raw: readonly string[] | undefined): EffortLevelName[] {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const allowed = new Set<string>(EFFORT_ORDER);
    const unique = new Set<EffortLevelName>();
    for (const item of raw) {
        const lower = item.trim().toLowerCase();
        if (allowed.has(lower)) unique.add(lower as EffortLevelName);
    }
    return EFFORT_ORDER.filter((level) => unique.has(level));
}

export function collectCatalogModelsForEngine(
    machines: readonly Machine[],
    engine: PolicyEngine,
    translate: (key: any) => string,
): CatalogModelPolicyOption[] {
    const map = new Map<string, CatalogModelPolicyOption>();
    for (const machine of machines) {
        const catalog = machine.metadata?.modelCatalogs?.[engine];
        if (catalog && Array.isArray(catalog.models)) {
            for (const m of catalog.models) {
                const key = (m.id || '').trim();
                if (!key || key === 'default') continue;
                const efforts = normalizeKnownEfforts(m.efforts);
                const existing = map.get(key);
                if (!existing) {
                    map.set(key, {
                        key,
                        name: (m.name || key).trim(),
                        efforts,
                    });
                } else if (existing.efforts.length === 0 && efforts.length > 0) {
                    existing.efforts = efforts;
                }
            }
        }
    }
    const fallback = getAvailableModels(engine, undefined, translate);
    for (const m of fallback) {
        const key = m.key.trim();
        if (!key || key === 'default') continue;
        if (!map.has(key)) {
            map.set(key, {
                key,
                name: m.name || key,
                efforts: normalizeKnownEfforts(getEffortLevelsForModel(engine, key).map((e) => e.key)),
            });
        }
    }
    for (const entry of map.values()) {
        if (entry.efforts.length === 0) {
            entry.efforts = normalizeKnownEfforts(getEffortLevelsForModel(engine, entry.key).map((e) => e.key));
        }
    }
    return Array.from(map.values());
}
