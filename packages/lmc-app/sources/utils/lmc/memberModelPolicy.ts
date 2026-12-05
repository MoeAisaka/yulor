import type { EffortLevel, ModelMode } from '@/components/modelModeOptions';
import { getAvailableModels } from '@/components/modelModeOptions';
import type { EffectiveMemberPolicy, PolicyEngine } from '@/sync/apiAccounts';
import type { Machine } from '@/sync/storageTypes';

const POLICY_ENGINE_SET = new Set<string>(['claude', 'codex', 'agy']);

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
): EffortLevel[] {
    if (!policy) return efforts;
    const allowlist = policy.modelPolicy.allowedEffortLevels;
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
    }
    return false;
}

export function collectCatalogModelsForEngine(
    machines: readonly Machine[],
    engine: PolicyEngine,
    translate: (key: any) => string,
): Array<{ key: string; name: string }> {
    const map = new Map<string, string>();
    for (const machine of machines) {
        const catalog = machine.metadata?.modelCatalogs?.[engine];
        if (catalog && Array.isArray(catalog.models)) {
            for (const m of catalog.models) {
                const key = (m.id || '').trim();
                if (!key || key === 'default') continue;
                if (!map.has(key)) {
                    map.set(key, (m.name || key).trim());
                }
            }
        }
    }
    const fallback = getAvailableModels(engine, undefined, translate);
    for (const m of fallback) {
        const key = m.key.trim();
        if (!key || key === 'default') continue;
        if (!map.has(key)) {
            map.set(key, m.name || key);
        }
    }
    return Array.from(map.entries()).map(([key, name]) => ({ key, name }));
}
