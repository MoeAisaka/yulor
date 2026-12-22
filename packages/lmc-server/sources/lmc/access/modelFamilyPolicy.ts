import { findBestSameFamilyUpgrade, parseModelFamily, compareModelVersions } from 'lmc-wire';
import type { EffortLevelName, MemberModelPolicy, PolicyEngine } from './memberPolicies';
import { EFFORT_LEVEL_NAMES } from './memberPolicies';

export interface ModelUpgradeChange {
    from: string;
    to: string;
}

export interface ApplyModelFamilyUpgradesResult {
    changed: boolean;
    nextPolicy: MemberModelPolicy;
    upgrades: ModelUpgradeChange[];
}

function dedupCaseInsensitive(items: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of items) {
        const trimmed = raw.trim();
        const lower = trimmed.toLowerCase();
        if (!lower || seen.has(lower)) continue;
        seen.add(lower);
        out.push(trimmed);
    }
    return out;
}

function mergeEffortRulesConservatively(
    entries: readonly { sourceId: string; levels: readonly EffortLevelName[] }[],
): EffortLevelName[] {
    if (entries.length === 0) return [];
    if (entries.length === 1) return [...entries[0].levels];
    const sets = entries.map((entry) => new Set(entry.levels));
    const intersection = EFFORT_LEVEL_NAMES.filter((level) => sets.every((set) => set.has(level)));
    if (intersection.length > 0) return intersection;
    // If two legacy rules had completely disjoint effort lists, keep the newer source version's rule.
    const sorted = [...entries].sort((a, b) => {
        const pa = parseModelFamily(a.sourceId);
        const pb = parseModelFamily(b.sourceId);
        if (!pa && !pb) return 0;
        if (!pa) return 1;
        if (!pb) return -1;
        return compareModelVersions(pb.version, pa.version);
    });
    return [...sorted[0].levels];
}

/**
 * Pure, atomic same-family model upgrade transform for one engine inside a `MemberModelPolicy`.
 *
 * Security invariants:
 * - Respects explicit `autoUpgradeModels === false` opt-out (no-op).
 * - Respects explicit dual-version pins: if the target newer version is already listed in the
 *   policy for that engine, the older entry is left untouched.
 * - Migrates `allowedModels`, `workerOnlyModels`, and `modelEffortLevels` in lockstep so
 *   worker-only restrictions and per-model effort caps can never be weakened.
 * - When `allowedModels[engine]` is unrestricted (empty/omitted) and an old model is still
 *   present in `consensusIds`, blocklist entries in `workerOnlyModels` and `modelEffortLevels`
 *   retain the old ID alongside the newly added upgraded ID so neither version escapes control.
 */
export function applyModelFamilyUpgradesToPolicy(
    mp: MemberModelPolicy | undefined,
    engine: PolicyEngine,
    consensusIds: readonly string[],
): ApplyModelFamilyUpgradesResult {
    if (!mp || mp.autoUpgradeModels === false || consensusIds.length === 0) {
        return { changed: false, nextPolicy: mp ?? {}, upgrades: [] };
    }

    const allowed = Array.isArray(mp.allowedModels?.[engine]) ? mp.allowedModels![engine]! : [];
    const workerOnly = Array.isArray(mp.workerOnlyModels?.[engine]) ? mp.workerOnlyModels![engine]! : [];
    const effortMap = mp.modelEffortLevels?.[engine];
    const effortKeys = effortMap && typeof effortMap === 'object' ? Object.keys(effortMap) : [];

    if (allowed.length === 0 && workerOnly.length === 0 && effortKeys.length === 0) {
        return { changed: false, nextPolicy: mp, upgrades: [] };
    }

    const consensusLower = new Set(consensusIds.map((id) => id.trim().toLowerCase()).filter(Boolean));
    const hasAllowlist = allowed.length > 0;
    const allExistingKeys = dedupCaseInsensitive([...allowed, ...workerOnly, ...effortKeys]);
    const pinnedLower = new Set(
        (hasAllowlist ? allowed : [...workerOnly, ...effortKeys])
            .map((id) => id.trim().toLowerCase())
            .filter(Boolean),
    );

    const upgradeByLower = new Map<string, ModelUpgradeChange>();
    for (const key of allExistingKeys) {
        const best = findBestSameFamilyUpgrade(key, consensusIds);
        if (!best) continue;
        const bestLower = best.toLowerCase();
        // If the admin already explicitly included the newer version alongside the older one,
        // preserve that explicit dual-version pin instead of removing the older entry.
        if (pinnedLower.has(bestLower)) continue;
        upgradeByLower.set(key.toLowerCase(), { from: key, to: best });
    }

    if (upgradeByLower.size === 0) {
        return { changed: false, nextPolicy: mp, upgrades: [] };
    }

    let nextAllowed: string[] | undefined = hasAllowlist ? allowed : undefined;
    if (hasAllowlist) {
        nextAllowed = dedupCaseInsensitive(
            allowed.map((id) => upgradeByLower.get(id.trim().toLowerCase())?.to ?? id),
        );
    }

    let nextWorkerOnly: string[] | undefined = workerOnly.length > 0 ? workerOnly : undefined;
    if (workerOnly.length > 0) {
        const mapped: string[] = [];
        for (const id of workerOnly) {
            const lower = id.trim().toLowerCase();
            const upgrade = upgradeByLower.get(lower);
            if (!upgrade) {
                mapped.push(id);
                continue;
            }
            if (!hasAllowlist && consensusLower.has(lower)) {
                // Unrestricted allowlist + legacy model still live: keep both old and new restricted.
                mapped.push(id, upgrade.to);
            } else {
                mapped.push(upgrade.to);
            }
        }
        nextWorkerOnly = dedupCaseInsensitive(mapped);
    }

    let nextEffortMap: Record<string, EffortLevelName[]> | undefined = effortMap;
    if (effortMap && effortKeys.length > 0) {
        const grouped = new Map<string, { targetKey: string; sources: { sourceId: string; levels: EffortLevelName[] }[] }>();
        const pushEffort = (targetKey: string, sourceId: string, levels: EffortLevelName[]) => {
            const lower = targetKey.trim().toLowerCase();
            const existing = grouped.get(lower);
            if (existing) {
                existing.sources.push({ sourceId, levels });
            } else {
                grouped.set(lower, { targetKey, sources: [{ sourceId, levels }] });
            }
        };
        for (const [rawKey, levels] of Object.entries(effortMap)) {
            if (!Array.isArray(levels) || levels.length === 0) continue;
            const lower = rawKey.trim().toLowerCase();
            const upgrade = upgradeByLower.get(lower);
            if (!upgrade) {
                pushEffort(rawKey, rawKey, levels);
                continue;
            }
            if (!hasAllowlist && consensusLower.has(lower)) {
                pushEffort(rawKey, rawKey, levels);
                pushEffort(upgrade.to, rawKey, levels);
            } else {
                pushEffort(upgrade.to, rawKey, levels);
            }
        }
        const built: Record<string, EffortLevelName[]> = {};
        for (const { targetKey, sources } of grouped.values()) {
            built[targetKey] = mergeEffortRulesConservatively(sources);
        }
        nextEffortMap = built;
    }

    const nextPolicy: MemberModelPolicy = {
        ...mp,
        ...(nextAllowed !== undefined
            ? { allowedModels: { ...(mp.allowedModels ?? {}), [engine]: nextAllowed } }
            : {}),
        ...(nextWorkerOnly !== undefined
            ? { workerOnlyModels: { ...(mp.workerOnlyModels ?? {}), [engine]: nextWorkerOnly } }
            : {}),
        ...(nextEffortMap !== undefined
            ? { modelEffortLevels: { ...(mp.modelEffortLevels ?? {}), [engine]: nextEffortMap } }
            : {}),
    };

    const changed = JSON.stringify(nextPolicy) !== JSON.stringify(mp);
    if (!changed) {
        return { changed: false, nextPolicy: mp, upgrades: [] };
    }

    const uniqueUpgrades: ModelUpgradeChange[] = [];
    const seenPairs = new Set<string>();
    for (const u of upgradeByLower.values()) {
        const pairKey = `${u.from.toLowerCase()}->${u.to.toLowerCase()}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        uniqueUpgrades.push(u);
    }

    return { changed: true, nextPolicy, upgrades: uniqueUpgrades };
}
