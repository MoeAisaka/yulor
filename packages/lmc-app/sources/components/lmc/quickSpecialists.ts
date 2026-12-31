/** Which digital specialists stand above the composer, in what order, and what this account chose about it. */
import * as React from 'react';
import type { SpecialistBusinessLine } from '@/sync/apiSpecialists';
import type { MentionableSpecialist } from '@/sync/collaborationMentionStore';

const USAGE_STORAGE_PREFIX = 'yulor:quick-specialist-usage:v1:';
const PREFS_STORAGE_PREFIX = 'yulor:quick-specialist-prefs:v1:';
/** The key the bar's own fold used, so a bar that was put away stays away. */
const HIDDEN_STORAGE_PREFIX = 'yulor:quick-specialist-bar-collapsed:v1:';
const MAX_IDS = 200;

export interface QuickSpecialistPrefs {
    /** The order chosen by hand. Anyone not in it follows, best match first. */
    order: string[];
    hidden: string[];
    /** Switched on or moved by hand, so shown whatever business line it belongs to. */
    shown: string[];
    showCrossLine: boolean;
}
export const DEFAULT_QUICK_SPECIALIST_PREFS: QuickSpecialistPrefs = Object.freeze({ order: [], hidden: [], shown: [], showCrossLine: false }) as QuickSpecialistPrefs;

// ---------------------------------------------------------------------------
// What an account chose, kept in this browser
// ---------------------------------------------------------------------------

const listeners = new Set<() => void>();
export function subscribeQuickSpecialistPrefs(listener: () => void): () => void {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key.startsWith('yulor:quick-specialist-')) listener(); };
    const web = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
    if (web) window.addEventListener('storage', onStorage);
    return () => {
        listeners.delete(listener);
        if (web) window.removeEventListener('storage', onStorage);
    };
}

/** One stored value per account. The same object comes back until the text behind it changes. */
function accountValue<T>(prefix: string, parse: (raw: string | null) => T, serialize: (value: T) => string) {
    const cache = new Map<string, { raw: string | null; value: T }>();
    /** Where the browser refused to keep it, this visit still does. */
    const refused = new Set<string>();
    const read = (accountId: string | null | undefined): T => {
        if (!accountId) return parse(null);
        const known = cache.get(accountId);
        let raw: string | null = known?.raw ?? null;
        if (!refused.has(accountId)) {
            try { if (typeof localStorage !== 'undefined') raw = localStorage.getItem(prefix + accountId); } catch { /* Private mode. */ }
        }
        if (known && known.raw === raw) return known.value;
        const value = parse(raw);
        cache.set(accountId, { raw, value });
        return value;
    };
    const write = (accountId: string | null | undefined, value: T): void => {
        if (!accountId) return;
        const raw = serialize(value);
        cache.set(accountId, { raw, value });
        try {
            if (typeof localStorage !== 'undefined') localStorage.setItem(prefix + accountId, raw);
            refused.delete(accountId);
        } catch {
            refused.add(accountId);
        }
        listeners.forEach((listener) => listener());
    };
    return { read, write };
}

function parseObject(raw: string | null): Record<string, unknown> {
    try {
        const value: unknown = JSON.parse(raw ?? 'null');
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    } catch {
        return {};
    }
}
const idList = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))].slice(0, MAX_IDS) : []);

const NO_USAGE: Record<string, number> = {};
const usageValue = accountValue<Record<string, number>>(USAGE_STORAGE_PREFIX, (raw) => {
    const clean: Record<string, number> = {};
    for (const [key, value] of Object.entries(parseObject(raw))) {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) clean[key] = Math.floor(value);
    }
    return Object.keys(clean).length > 0 ? clean : NO_USAGE;
}, JSON.stringify);
const prefsValue = accountValue<QuickSpecialistPrefs>(PREFS_STORAGE_PREFIX, (raw) => {
    if (raw === null) return DEFAULT_QUICK_SPECIALIST_PREFS;
    const value = parseObject(raw);
    return { order: idList(value.order), hidden: idList(value.hidden), shown: idList(value.shown), showCrossLine: value.showCrossLine === true };
}, JSON.stringify);
const hiddenValue = accountValue<boolean>(HIDDEN_STORAGE_PREFIX, (raw) => raw === '1', (value) => (value ? '1' : '0'));

export const readQuickSpecialistUsage = usageValue.read;
export function recordQuickSpecialistUsage(accountId: string | null | undefined, specialistId: string): Record<string, number> {
    if (!accountId || !specialistId) return {};
    const current = readQuickSpecialistUsage(accountId);
    const next = { ...current, [specialistId]: (current[specialistId] ?? 0) + 1 };
    usageValue.write(accountId, next);
    return next;
}
export const readQuickSpecialistPrefs = prefsValue.read;
export const writeQuickSpecialistPrefs = prefsValue.write;
export const readQuickSpecialistBarHidden = hiddenValue.read;
export const writeQuickSpecialistBarHidden = hiddenValue.write;

export function useQuickSpecialistPrefs(accountId: string | null | undefined): QuickSpecialistPrefs {
    const read = () => readQuickSpecialistPrefs(accountId);
    return React.useSyncExternalStore(subscribeQuickSpecialistPrefs, read, read);
}
export function useQuickSpecialistUsage(accountId: string | null | undefined): Record<string, number> {
    const read = () => readQuickSpecialistUsage(accountId);
    return React.useSyncExternalStore(subscribeQuickSpecialistPrefs, read, read);
}
export function useQuickSpecialistBarHidden(accountId: string | null | undefined): boolean {
    const read = () => readQuickSpecialistBarHidden(accountId);
    return React.useSyncExternalStore(subscribeQuickSpecialistPrefs, read, read);
}

// ---------------------------------------------------------------------------
// Business line
// ---------------------------------------------------------------------------

const DOMESTIC_WORDS = /国内|國內|大陆|大陸|境内|境內|内贸|內貿|\bdomestic\b|\bmainland\b/i;
const OVERSEAS_WORDS = /海外|出海|跨境|境外|外贸|外貿|国际站|國際站|\boversea(?:s)?\b|\bcross-border\b/i;
/** The chat on screen says more than any one title from before. */
const CURRENT_WEIGHT = 3;

/**
 * The business line someone is working on, from the current chat (first) and the titles of recent ones.
 * Null when nothing says so, or when both sides are about even; then nobody is left out.
 */
export function inferMemberBusinessLine(texts: readonly (string | null | undefined)[]): Exclude<SpecialistBusinessLine, 'general'> | null {
    let domestic = 0;
    let overseas = 0;
    texts.forEach((text, index) => {
        if (!text) return;
        const weight = index === 0 ? CURRENT_WEIGHT : 1;
        if (DOMESTIC_WORDS.test(text)) domestic += weight;
        if (OVERSEAS_WORDS.test(text)) overseas += weight;
    });
    // One stray mention in an old title is not a line of work.
    if (Math.max(domestic, overseas) < 2 || domestic === overseas) return null;
    return domestic > overseas ? 'domestic' : 'overseas';
}

export const isCrossLineSpecialist = (specialist: Pick<MentionableSpecialist, 'businessLine'>, line: SpecialistBusinessLine | null): boolean =>
    (line === 'domestic' && specialist.businessLine === 'overseas') || (line === 'overseas' && specialist.businessLine === 'domestic');

// ---------------------------------------------------------------------------
// Order and visibility
// ---------------------------------------------------------------------------

function tokenizeContext(text: string): string[] {
    const clean = text.trim().toLowerCase();
    if (!clean) return [];
    const tokens = new Set<string>();
    const re = /[a-z0-9]{2,20}|[\u4e00-\u9fff]{2,6}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean)) !== null) {
        tokens.add(m[0]);
        if (tokens.size >= 24) break;
    }
    return [...tokens];
}

/**
 * Ranks authorized Digital Specialists by:
 *   1. Relevance to the current session title / context keywords,
 *   2. Per-account usage frequency,
 *   3. Live active runs, then deterministic original order.
 */
export function rankQuickSummonSpecialists(
    specialists: readonly MentionableSpecialist[],
    options: { usageCounts?: Readonly<Record<string, number>>; contextText?: string | null; maxItems?: number } = {},
): MentionableSpecialist[] {
    const usage = options.usageCounts ?? {};
    const ctxTokens = tokenizeContext(options.contextText ?? '');
    const scored = specialists.map((spec, index) => {
        const haystack = [spec.name, spec.slug, spec.role, spec.duty].filter(Boolean).join(' ').toLowerCase();
        return { spec, index, contextScore: ctxTokens.filter((token) => haystack.includes(token)).length, freq: usage[spec.id] ?? 0 };
    });
    scored.sort((a, b) => (
        b.contextScore - a.contextScore
        || b.freq - a.freq
        || b.spec.activeRuns - a.spec.activeRuns
        || a.index - b.index
    ));
    return scored.slice(0, Math.max(1, options.maxItems ?? scored.length)).map((item) => item.spec);
}

export interface QuickSpecialistRow {
    specialist: MentionableSpecialist;
    visible: boolean;
    /** Belongs to the other business line; hidden for that alone unless the person asked for it. */
    crossLine: boolean;
}

/** Everyone who can be summoned, in the bar's order, with whether each stands on it. */
export function arrangeQuickSpecialists(
    specialists: readonly MentionableSpecialist[],
    options: { prefs: QuickSpecialistPrefs; line: SpecialistBusinessLine | null; usageCounts?: Readonly<Record<string, number>>; contextText?: string | null },
): QuickSpecialistRow[] {
    const { prefs, line } = options;
    const place = new Map(prefs.order.map((id, index) => [id, index]));
    const placeOf = (id: string) => place.get(id) ?? prefs.order.length;
    // The sort is stable, so whoever has no place of their own keeps the ranking.
    return rankQuickSummonSpecialists(specialists, options)
        .sort((a, b) => placeOf(a.id) - placeOf(b.id))
        .map((specialist) => {
            const crossLine = isCrossLineSpecialist(specialist, line);
            return {
                specialist, crossLine,
                visible: !prefs.hidden.includes(specialist.id) && (!crossLine || prefs.showCrossLine || prefs.shown.includes(specialist.id)),
            };
        });
}

const withId = (ids: readonly string[], id: string) => (ids.includes(id) ? [...ids] : [...ids, id]);
const withoutId = (ids: readonly string[], id: string) => ids.filter((item) => item !== id);

/** Moves one a place up (-1) or down (1) in the list on screen, which then becomes the chosen order. */
export function moveQuickSpecialist(prefs: QuickSpecialistPrefs, rowIds: readonly string[], id: string, delta: -1 | 1): QuickSpecialistPrefs {
    const from = rowIds.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= rowIds.length) return prefs;
    const order = [...rowIds];
    [order[from], order[to]] = [order[to], order[from]];
    return { ...prefs, order, shown: prefs.hidden.includes(id) ? prefs.shown : withId(prefs.shown, id) };
}

export function setQuickSpecialistVisible(prefs: QuickSpecialistPrefs, id: string, visible: boolean): QuickSpecialistPrefs {
    return visible
        ? { ...prefs, hidden: withoutId(prefs.hidden, id), shown: withId(prefs.shown, id) }
        : { ...prefs, hidden: withId(prefs.hidden, id), shown: withoutId(prefs.shown, id) };
}

/** Pure visibility predicate: yields cleanly whenever queue/attachment/quote strips or autocomplete are active. */
export function shouldShowQuickSpecialistBar(input: {
    enabled: boolean;
    barHidden?: boolean;
    specialistCount: number;
    hasQueue: boolean;
    hasAttachments: boolean;
    hasQuotes: boolean;
    autocompleteOpen: boolean;
}): boolean {
    return input.enabled
        && !input.barHidden
        && input.specialistCount > 0
        && !input.hasQueue
        && !input.hasAttachments
        && !input.hasQuotes
        && !input.autocompleteOpen;
}

/** One sentence to try, as it would be typed: the specialist's own example, or one made from its duty. */
export function specialistSummonExample(
    specialist: Pick<MentionableSpecialist, 'name' | 'samplePrompt' | 'duty' | 'role'>,
    fromDuty: (duty: string) => string,
): string {
    const sample = specialist.samplePrompt?.trim();
    if (sample?.startsWith('@')) return sample;
    return `@${specialist.name} ${sample || fromDuty((specialist.duty || specialist.role).replace(/[.。;；]+$/, ''))}`;
}
