import type { EffortLevel, ModelMode } from '@/components/modelModeOptions';
import { getAvailableModels, getEffortLevelsForModel } from '@/components/modelModeOptions';
import type { EffectiveMemberPolicy, EffortLevelName, PolicyEngine } from '@/sync/apiAccounts';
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

export function filterModelsByPolicy(
    flavor: string | null | undefined,
    models: ModelMode[],
    policy: EffectiveMemberPolicy | null | undefined,
): ModelMode[] {
    const engine = asPolicyEngine(flavor);
    if (!engine || !policy) return models;
    const allowlist = policy.modelPolicy.allowedModels[engine];
    if (!allowlist || allowlist.length === 0) return models;

    const allowedSet = new Set(allowlist.map((s) => s.trim().toLowerCase()).filter(Boolean));
    if (allowedSet.size === 0) return models;

    const filtered = models.filter((model) => modelMatchesAllowlist(model, allowedSet));
    return filtered.length > 0 ? filtered : models;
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
    for (const eng of ['claude', 'codex', 'agy'] as const) {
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
