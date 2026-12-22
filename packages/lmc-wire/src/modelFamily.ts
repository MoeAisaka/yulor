/**
 * Deterministic model-family parser and same-family upgrade resolver shared by
 * Server, Web, and Agent CLI.
 *
 * Security & billing invariants:
 * - Never crosses tiers/families (`haiku` != `sonnet` != `opus` != `fable`,
 *   `carbon` != `neon` != `hydrogen`, `luna` != `sol` != `terra` != `astra`).
 * - Never crosses pricing/context variants (`claude-opus-5-5` != `claude-opus-5[1m]`).
 * - Never downgrades and never upgrades onto dated snapshot IDs (`-YYYYMMDD`).
 * - Leaves unversioned, alias, effort-suffixed, or custom model IDs untouched (`null`).
 */

export interface ParsedModelFamily {
    /** Canonical family key without numeric version or variant, e.g. `claude-opus`, `gemini-neon`, `gpt-sol`. */
    family: string;
    /** Numeric version tuple, e.g. `[5, 6]`, `[6, 1]`, `[4]`. */
    version: readonly number[];
    /** Bracketed variant suffix (lowercased), e.g. `[1m]` or `''`. */
    variant: string;
    /** True when the ID carries an explicit `-YYYYMMDD` dated snapshot suffix. */
    dated: boolean;
}

const EFFORT_SUFFIX_RE = /-(?:low|medium|high|xhigh|max|ultra)$/i;
const VARIANT_SUFFIX_RE = /(\[[a-z0-9._-]{1,24}\])$/i;
const DATED_SUFFIX_RE = /-(\d{8})$/;

const CLAUDE_FAMILY_RE = /^claude-(opus|sonnet|haiku|fable)-(\d+(?:-\d+){0,3})$/;
const GEMINI_FAMILY_RE = /^gemini-(\d+(?:\.\d+){0,3})-([a-z][a-z0-9-]{0,47})$/;
const GPT_TIER_FAMILY_RE = /^gpt-(\d+(?:\.\d+){0,3})-([a-z][a-z0-9-]{0,47})$/;
const GPT_PLAIN_FAMILY_RE = /^gpt-(\d+(?:\.\d+){0,3})$/;

function parseVersionTuple(raw: string, sep: '-' | '.'): number[] | null {
    const parts = raw.split(sep);
    if (parts.length === 0 || parts.length > 4) return null;
    const nums: number[] = [];
    for (const part of parts) {
        if (!/^\d{1,4}$/.test(part)) return null;
        const n = Number(part);
        if (!Number.isSafeInteger(n) || n < 0 || n > 9999) return null;
        nums.push(n);
    }
    return nums;
}

export function parseModelFamily(rawModelId: string | null | undefined): ParsedModelFamily | null {
    if (typeof rawModelId !== 'string') return null;
    const normalized = rawModelId.trim().toLowerCase();
    if (!normalized || normalized === 'default' || normalized.length > 128 || /\s/.test(normalized)) {
        return null;
    }

    let core = normalized;
    let variant = '';
    const variantMatch = VARIANT_SUFFIX_RE.exec(core);
    if (variantMatch) {
        variant = variantMatch[1];
        core = core.slice(0, -variant.length);
    }

    if (!core || EFFORT_SUFFIX_RE.test(core)) {
        return null;
    }

    let dated = false;
    const datedMatch = DATED_SUFFIX_RE.exec(core);
    if (datedMatch) {
        dated = true;
        core = core.slice(0, -datedMatch[0].length);
    }

    const claudeMatch = CLAUDE_FAMILY_RE.exec(core);
    if (claudeMatch) {
        const version = parseVersionTuple(claudeMatch[2], '-');
        if (!version) return null;
        return { family: `claude-${claudeMatch[1]}`, version, variant, dated };
    }

    const geminiMatch = GEMINI_FAMILY_RE.exec(core);
    if (geminiMatch) {
        const version = parseVersionTuple(geminiMatch[1], '.');
        if (!version) return null;
        return { family: `gemini-${geminiMatch[2]}`, version, variant, dated };
    }

    const gptTierMatch = GPT_TIER_FAMILY_RE.exec(core);
    if (gptTierMatch) {
        const version = parseVersionTuple(gptTierMatch[1], '.');
        if (!version) return null;
        return { family: `gpt-${gptTierMatch[2]}`, version, variant, dated };
    }

    const gptPlainMatch = GPT_PLAIN_FAMILY_RE.exec(core);
    if (gptPlainMatch) {
        const version = parseVersionTuple(gptPlainMatch[1], '.');
        if (!version) return null;
        return { family: 'gpt', version, variant, dated };
    }

    return null;
}

export function compareModelVersions(a: readonly number[], b: readonly number[]): number {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
        const av = a[i] ?? 0;
        const bv = b[i] ?? 0;
        if (av !== bv) return av > bv ? 1 : -1;
    }
    return 0;
}

/**
 * True iff `toId` is a strictly safe, canonical same-family upgrade from `fromId`
 * (same family, same variant, non-dated target, and strictly newer version or
 * dated-snapshot -> canonical-unpinned normalization of the same version).
 */
export function isSameFamilyUpgrade(fromId: string, toId: string): boolean {
    const from = parseModelFamily(fromId);
    const to = parseModelFamily(toId);
    if (!from || !to) return false;
    if (from.family !== to.family) return false;
    if (from.variant !== to.variant) return false;
    if (to.dated) return false;
    const cmp = compareModelVersions(to.version, from.version);
    if (cmp > 0) return true;
    return cmp === 0 && from.dated;
}

/**
 * Picks the highest-version canonical same-family upgrade for `fromId` from `candidateIds`,
 * preserving the winning candidate's exact casing. Returns `null` when no upgrade applies.
 */
export function findBestSameFamilyUpgrade(
    fromId: string | null | undefined,
    candidateIds: readonly string[],
): string | null {
    if (!fromId || candidateIds.length === 0) return null;
    const from = parseModelFamily(fromId);
    if (!from) return null;

    let bestId: string | null = null;
    let bestVersion: readonly number[] | null = null;
    for (const rawCandidate of candidateIds) {
        const candidate = typeof rawCandidate === 'string' ? rawCandidate.trim() : '';
        if (!candidate || !isSameFamilyUpgrade(fromId, candidate)) continue;
        const parsed = parseModelFamily(candidate)!;
        if (!bestVersion || compareModelVersions(parsed.version, bestVersion) > 0) {
            bestId = candidate;
            bestVersion = parsed.version;
        }
    }
    return bestId;
}

/**
 * Computes the strict intersection of live model IDs across all trusted online nodes
 * supporting an engine. Fails closed (`[]`) if no nodes are provided or any node has
 * an empty model list, preventing premature upgrades during rolling multi-host updates.
 */
export function computeConsensusCatalogModels(
    perNodeCatalogIds: readonly (readonly string[])[],
): string[] {
    if (perNodeCatalogIds.length === 0) return [];
    for (const list of perNodeCatalogIds) {
        if (!Array.isArray(list) || list.length === 0) return [];
    }
    const otherSets = perNodeCatalogIds.slice(1).map((list) => {
        const set = new Set<string>();
        for (const item of list) {
            if (typeof item !== 'string') continue;
            const lower = item.trim().toLowerCase();
            if (lower) set.add(lower);
        }
        return set;
    });
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of perNodeCatalogIds[0]) {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        const lower = trimmed.toLowerCase();
        if (!lower || seen.has(lower)) continue;
        if (otherSets.every((set) => set.has(lower))) {
            seen.add(lower);
            out.push(trimmed);
        }
    }
    return out;
}
