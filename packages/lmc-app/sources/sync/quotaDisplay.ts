import type { AccountQuotaProvider, AccountQuotaSnapshot, AccountQuotaWindow, CliAccountsMetadata, CliAccountSlot } from 'lmc-wire';

/**
 * How the account quota reads at a glance (Figma D23): one tone per window
 * and one number per engine, shared by the avatar-row rings and the card.
 */
export type QuotaTone = 'good' | 'warn' | 'low' | 'unknown';

const quotaPercentNumber = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatQuotaPercent(remaining: number | null | undefined): string {
    return remaining != null && Number.isFinite(remaining) ? `${quotaPercentNumber.format(remaining)}%` : '—';
}

/** ≥ 50 % green, 20–49 % amber, below 20 % (including 0) red. */
export function quotaTone(remaining: number | null | undefined): QuotaTone {
    if (remaining == null || !Number.isFinite(remaining)) return 'unknown';
    if (remaining >= 50) return 'good';
    if (remaining >= 20) return 'warn';
    return 'low';
}

export function quotaToneColor(tone: QuotaTone, dark: boolean): string {
    switch (tone) {
        case 'good': return dark ? '#3DBE8B' : '#21A06B';
        case 'warn': return dark ? '#F0B84A' : '#E09A0D';
        case 'low': return dark ? '#F07378' : '#E3484D';
        default: return dark ? '#5A5A60' : '#C7C7C7';
    }
}

/** The card's own staleness rule: Codex samples every 30 min, Claude every 5. */
export function quotaProviderStale(provider: AccountQuotaProvider | undefined, now: number): boolean {
    if (!provider?.capturedAt) return true;
    return provider.stale || now - provider.capturedAt > (provider.engine === 'codex' ? 65 : 30) * 60_000;
}

/** A window whose reset time has passed no longer says what is left. */
function usableRemaining(window: AccountQuotaWindow | undefined, now: number): number | null {
    if (!window || window.remaining == null) return null;
    if (window.resetsAt && window.resetsAt <= now && !window.pending) return null;
    return window.remaining;
}

/**
 * The ring's number: the weekly window. Owner decided (2026-09-28) the avatar
 * row tracks the week, the budget that actually runs out; the 5-hour window
 * refills within hours and stays on the card. The Fable pool never drives it.
 * Unknown when stale or past its reset.
 */
export function weeklyRemaining(provider: AccountQuotaProvider | undefined, now: number): number | null {
    if (!provider || (provider.status && provider.status !== 'ready') || quotaProviderStale(provider, now)) return null;
    // Independent Antigravity pools cannot be represented as one percentage.
    if (provider.engine === 'agy') return null;
    return usableRemaining(provider.windows.find((w) => w.id === 'seven_day'), now);
}

/**
 * The avatar-row ring's primary weekly figure: seven-day main pool only, never
 * the 5-hour window and never secondary/bonus pools (Fable on Claude, or the
 * attached Claude/GPT sub-pool on Antigravity).
 */
export function primaryWeeklyRemaining(provider: AccountQuotaProvider | undefined, now: number): number | null {
    if (!provider) return null;
    if (provider.engine === 'agy') return antigravityPoolRemaining(provider, 'gemini', now);
    return weeklyRemaining(provider, now);
}

/**
 * The window that makes the other one moot: when one is used up, the other's
 * headroom cannot be spent, so the card greys it and says why.
 */
export function exhaustedWindow(provider: AccountQuotaProvider | undefined, now: number): 'five_hour' | 'seven_day' | null {
    for (const id of ['seven_day', 'five_hour'] as const) {
        const remaining = usableRemaining(provider?.windows.find((w) => w.id === id), now);
        if (remaining !== null && remaining <= 0) return id;
    }
    return null;
}

/**
 * A card's meters, the same shape for every engine: named groups of windows
 * with the 5-hour window first. Claude and Codex have one unnamed group;
 * Antigravity has one per model pool. The card draws this, so the engines
 * cannot drift apart in order, pace marks or what a used-up window greys out.
 */
export type QuotaMeterSlot = { id: 'five_hour' | 'seven_day'; window: AccountQuotaWindow | undefined };
export type QuotaMeterGroup = { id: string; label: string | null; slots: QuotaMeterSlot[] };

const METER_ORDER = ['five_hour', 'seven_day'] as const;

export function quotaMeterGroups(provider: AccountQuotaProvider): QuotaMeterGroup[] {
    if (provider.engine === 'agy') {
        return (provider.groups ?? []).map((group) => ({
            id: group.id,
            label: group.id === 'gemini' ? 'Gemini' : 'Claude / GPT',
            // A pool reports only the windows it has; never invent the other.
            slots: METER_ORDER.flatMap((id) => {
                const window = group.windows.find((w) => w.id === id);
                return window ? [{ id, window }] : [];
            }),
        }));
    }
    if (provider.engine === 'codex') {
        // Codex Pro only reports a weekly window while Plus/Team may report both 5h and 7d; show only what the plan reports.
        const slots = METER_ORDER.flatMap((id) => {
            const window = provider.windows.find((w) => w.id === id);
            return window ? [{ id, window }] : [];
        });
        return [{ id: 'all', label: null, slots: slots.length > 0 ? slots : [{ id: 'seven_day', window: undefined }] }];
    }
    return [{ id: 'all', label: null, slots: METER_ORDER.map((id) => ({ id, window: provider.windows.find((w) => w.id === id) })) }];
}

/** `exhaustedWindow` for one group of meters: Antigravity pools run dry independently. */
export function exhaustedSlot(slots: readonly QuotaMeterSlot[], now: number): 'five_hour' | 'seven_day' | null {
    for (const id of ['seven_day', 'five_hour'] as const) {
        const remaining = usableRemaining(slots.find((slot) => slot.id === id)?.window, now);
        if (remaining !== null && remaining <= 0) return id;
    }
    return null;
}

/**
 * What a collapsed card says in one line: both windows for Codex, Claude + Fable
 * weekly pools for Claude, and the weekly figure of each pool for Antigravity.
 * Unknown, never 0, when the reading is stale.
 */
export type QuotaSummaryFigure = { id: 'five_hour' | 'seven_day' | 'claude_week' | 'fable_week' | 'gemini' | 'claude_gpt'; remaining: number | null };

export function quotaSummaryFigures(provider: AccountQuotaProvider, now: number): QuotaSummaryFigure[] {
    if (provider.engine === 'agy') {
        return (provider.groups ?? []).map((group) => ({ id: group.id, remaining: antigravityPoolRemaining(provider, group.id, now) }));
    }
    const live = !(provider.status && provider.status !== 'ready') && !quotaProviderStale(provider, now);
    if (provider.engine === 'claude') {
        return [
            { id: 'claude_week', remaining: weeklyRemaining(provider, now) },
            { id: 'fable_week', remaining: live ? usableRemaining(provider.windows.find((w) => w.id === 'fable_week'), now) : null },
        ];
    }
    // Codex adapts to the windows reported by the active plan (e.g. Pro has 7d only, Plus/Team may report 5h + 7d).
    const hasFiveHour = provider.windows.some((w) => w.id === 'five_hour');
    const hasSevenDay = provider.windows.some((w) => w.id === 'seven_day');
    if (hasFiveHour && hasSevenDay) {
        return [
            { id: 'five_hour', remaining: live ? usableRemaining(provider.windows.find((w) => w.id === 'five_hour'), now) : null },
            { id: 'seven_day', remaining: weeklyRemaining(provider, now) },
        ];
    }
    if (hasFiveHour && !hasSevenDay) {
        return [{ id: 'five_hour', remaining: live ? usableRemaining(provider.windows.find((w) => w.id === 'five_hour'), now) : null }];
    }
    return [{ id: 'seven_day', remaining: weeklyRemaining(provider, now) }];
}

/**
 * Recommended sessions generating at once per subscription when the owner has
 * not set a limit for the account. A starting point chosen for this app, not a
 * provider rule: the card labels it as a default suggestion.
 */
export const DEFAULT_QUOTA_CONCURRENCY_LIMITS: Readonly<Record<AccountQuotaProvider['engine'], number>> = {
    claude: 15,
    codex: 15,
    agy: 10,
};

/** Above this share of the limit the meter turns amber and the folded line shows it. */
const CONCURRENCY_WARN_SHARE = 0.8;

export type QuotaConcurrencyReading = {
    busy: number;
    live: number;
    limit: number;
    /** True when the limit is DEFAULT_QUOTA_CONCURRENCY_LIMITS, not one the owner set. */
    defaultLimit: boolean;
    /** Green up to 80 % of the limit, amber above that up to the limit, red over it. */
    tone: Exclude<QuotaTone, 'unknown'>;
};

/** The account's concurrency against its limit; null when the agent does not report it. */
export function quotaConcurrency(provider: AccountQuotaProvider): QuotaConcurrencyReading | null {
    const reading = provider.concurrency;
    if (!reading) return null;
    const own = provider.concurrencyLimit;
    const limit = own !== undefined && own > 0 ? own : DEFAULT_QUOTA_CONCURRENCY_LIMITS[provider.engine];
    const tone = reading.busy > limit ? 'low' : reading.busy > limit * CONCURRENCY_WARN_SHARE ? 'warn' : 'good';
    return { busy: reading.busy, live: reading.live, limit, defaultLimit: own === undefined, tone };
}

/** The folded line marks concurrency only once it is above 80 % of the limit: a small icon in
 * front of its figures, the reading itself in the line's accessibility label. */
export function quotaConcurrencySummary(provider: AccountQuotaProvider): QuotaConcurrencyReading | null {
    const reading = quotaConcurrency(provider);
    return reading && reading.tone !== 'good' ? reading : null;
}

/** An account generating more sessions at once than its limit. */
export function quotaConcurrencyOverLimit(provider: AccountQuotaProvider): boolean {
    return quotaConcurrency(provider)?.tone === 'low';
}

/** The slot editor's limit field: empty clears it, otherwise a whole number from 1 to 99. */
export function parseConcurrencyLimitInput(text: string): { ok: true; limit: number | null } | { ok: false } {
    const trimmed = text.trim();
    if (trimmed === '') return { ok: true, limit: null };
    if (!/^\d{1,2}$/.test(trimmed)) return { ok: false };
    const limit = Number(trimmed);
    return limit >= 1 && limit <= 99 ? { ok: true, limit } : { ok: false };
}

/**
 * Three accounts already fill a phone's account menu. From there on a card
 * opens on demand and the menu stays a list that can be read at a glance.
 */
export function quotaCardsCollapsedByDefault(visibleCount: number): boolean {
    return visibleCount >= 3;
}

/**
 * The avatar row's rings, sized before they are drawn: the figures beside a
 * ring are shown only when the name next to them keeps its room.
 */
export type QuotaRingsDensity = 'full' | 'rings';
export const QUOTA_RING_SIZE = 22;

export function quotaRingsWidth(engines: readonly AccountQuotaProvider['engine'][], density: QuotaRingsDensity): number {
    if (engines.length === 0) return 0;
    if (density === 'rings') return engines.length * QUOTA_RING_SIZE + (engines.length - 1) * 6;
    return engines.length * (QUOTA_RING_SIZE + 4 + 46) + (engines.length - 1) * 10;
}

export function quotaRingsDensity(engines: readonly AccountQuotaProvider['engine'][], availableWidth: number): QuotaRingsDensity {
    return quotaRingsWidth(engines, 'full') <= availableWidth ? 'full' : 'rings';
}

/** Hours and minutes until a reset, rounded up to the next minute. */
export function resetCountdown(resetsAt: number, now: number): { hours: number; minutes: number } {
    const total = Math.max(1, Math.ceil((resetsAt - now) / 60_000));
    return { hours: Math.floor(total / 60), minutes: total % 60 };
}

const WEEKDAYS_ZH_HANS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_ZH_HANT = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
const WEEKDAYS_JA = ['日', '月', '火', '水', '木', '金', '土'];

/** "9/30 周三 22:00" — the weekly reset names its day, not a countdown. */
export function weeklyResetLabel(resetsAt: number, langOrChinese: boolean | string): string {
    const d = new Date(resetsAt);
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (langOrChinese === true || langOrChinese === 'zh-Hans' || langOrChinese === 'zh-SG') {
        return `${d.getMonth() + 1}/${d.getDate()} ${WEEKDAYS_ZH_HANS[d.getDay()]} ${time}`;
    }
    if (langOrChinese === 'zh-TW' || langOrChinese === 'zh-HK' || langOrChinese === 'zh-MO') {
        return `${d.getMonth() + 1}/${d.getDate()} ${WEEKDAYS_ZH_HANT[d.getDay()]} ${time}`;
    }
    if (langOrChinese === 'ja') {
        return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS_JA[d.getDay()]}) ${time}`;
    }
    const locale = typeof langOrChinese === 'string' && langOrChinese !== 'en' ? langOrChinese : 'en';
    return `${d.toLocaleDateString(locale, { weekday: 'short' })} ${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

/** Supplemental quota has its own sample; a newer session window cannot freshen it. */
export function supplementalRemaining(provider: AccountQuotaProvider | undefined, now: number): number | null {
    const reserve = provider?.supplemental;
    if (!reserve || reserve.stale || !reserve.capturedAt || now - reserve.capturedAt > 65 * 60_000 || reserve.capturedAt > now + 60_000) return null;
    if (reserve.resetsAt && reserve.resetsAt <= now && !reserve.pending) return null;
    return reserve.remaining;
}

export function usageCreditLabel(provider: AccountQuotaProvider | undefined, now: number): string {
    const credits = provider?.usageCredits;
    if (!credits || credits.stale || now - credits.capturedAt > 5 * 60_000 || credits.capturedAt > now + 60_000) return '—';
    if (credits.unlimited) return '∞';
    return credits.balance === null ? '—' : credits.balance.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** Keep Antigravity pools separate; an unavailable/stale pool never becomes 0%. */
export function antigravityPoolRemaining(provider: AccountQuotaProvider, group: 'gemini' | 'claude_gpt', now: number): number | null {
    if (provider.engine !== 'agy' || provider.status !== 'ready' || quotaProviderStale(provider, now)) return null;
    return usableRemaining(provider.groups?.find(g => g.id === group)?.windows.find(w => w.id === 'seven_day'), now);
}


/** A failed check is not a successful quota sample. Keep their times distinct. */
export function quotaTimestamp(provider: AccountQuotaProvider): { at: number; checked: boolean } | null {
    if (provider.capturedAt) return { at: provider.capturedAt, checked: false };
    return provider.checkedAt ? { at: provider.checkedAt, checked: true } : null;
}

export type QuotaProviderEngine = AccountQuotaProvider['engine'];

export const QUOTA_PROVIDER_ORDER: readonly QuotaProviderEngine[] = ['codex', 'claude', 'agy'];

export function quotaProviderDisplayName(engine: QuotaProviderEngine): string {
    return engine === 'codex' ? 'Codex' : engine === 'agy' ? 'Antigravity' : 'Claude';
}

export function quotaProviderHideKey(provider: AccountQuotaProvider): string {
    return provider.poolId
        ? `${provider.engine}:${provider.poolId}`
        : provider.machineId
            ? `${provider.engine}:${provider.machineId}`
            : provider.engine;
}

export function isQuotaProviderHidden(
    engineOrKey: string,
    hiddenProviders?: readonly string[] | null,
): boolean {
    return !!hiddenProviders?.includes(engineOrKey);
}

export function filterVisibleQuotaProviders(
    providers: readonly AccountQuotaProvider[] | undefined,
    hiddenProviders?: readonly string[] | null,
): AccountQuotaProvider[] {
    if (!providers?.length) return [];
    if (!hiddenProviders?.length) return [...providers];
    return providers.filter((p) => !hiddenProviders.includes(p.engine) && !hiddenProviders.includes(quotaProviderHideKey(p)));
}

export function quotaProviderLowestRemaining(provider: AccountQuotaProvider, now: number): number | null {
    return primaryWeeklyRemaining(provider, now);
}

export function configurableQuotaEngines(
    providers: readonly AccountQuotaProvider[] | undefined,
    hiddenProviders?: readonly string[] | null,
): QuotaProviderEngine[] {
    const ordered: QuotaProviderEngine[] = [];
    for (const p of providers ?? []) {
        if (!ordered.includes(p.engine)) ordered.push(p.engine);
    }
    for (const raw of hiddenProviders ?? []) {
        if ((raw === 'codex' || raw === 'claude' || raw === 'agy') && !ordered.includes(raw)) {
            ordered.push(raw);
        }
    }
    return ordered;
}

export function toggleHiddenQuotaProvider(
    hiddenProviders: readonly string[] | null | undefined,
    engineOrKey: string,
): string[] {
    const next = new Set((hiddenProviders ?? []).filter((v) => typeof v === 'string' && v.length > 0));
    if (next.has(engineOrKey)) next.delete(engineOrKey);
    else next.add(engineOrKey);
    return [...next];
}

export function quotaProviderKey(provider: AccountQuotaProvider, index: number): string {
    return `${provider.engine}:${provider.poolId ?? provider.machineId ?? index}`;
}

/** Compact inline summary of a device's declared subscription slot + live remaining quota for one engine. */
export function formatMachineQuotaHint(params: {
    engine: QuotaProviderEngine;
    slot?: CliAccountSlot | null;
    snapshot?: AccountQuotaSnapshot | null;
    now: number;
    online?: boolean;
}): string | null {
    const { engine, slot, snapshot, now, online = true } = params;
    const provider = snapshot?.providers.find((p) => p.engine === engine);
    const label = slot?.label ?? provider?.accountLabel ?? slot?.poolId ?? provider?.poolId;
    const egress = slot?.egress ?? provider?.egressLabel;
    const parts: string[] = [];
    if (label) parts.push(label);
    if (egress) parts.push(egress);

    if (online && provider) {
        if (provider.status === 'egress_unreachable') {
            // Network fault on any engine: name it, never fall through to a silent label.
            parts.push('Egress');
        } else if (engine === 'agy') {
            if (provider.status === 'ready') {
                const gemini = antigravityPoolRemaining(provider, 'gemini', now);
                const claudeGpt = antigravityPoolRemaining(provider, 'claude_gpt', now);
                const agyParts: string[] = [];
                if (gemini !== null) agyParts.push(`G ${formatQuotaPercent(gemini)}`);
                if (claudeGpt !== null) agyParts.push(`C/G ${formatQuotaPercent(claudeGpt)}`);
                if (agyParts.length > 0) parts.push(agyParts.join(' / '));
            } else if (provider.status === 'sign_in_required') {
                parts.push('Sign-in');
            } else if (provider.status === 'region_restricted') {
                parts.push('Region');
            }
        } else if (engine === 'claude') {
            const claudeWeek = weeklyRemaining(provider, now);
            const live = !(provider.status && provider.status !== 'ready') && !quotaProviderStale(provider, now);
            const fableWeek = live ? usableRemaining(provider.windows.find((w) => w.id === 'fable_week'), now) : null;
            const claudeParts: string[] = [];
            if (claudeWeek !== null) claudeParts.push(`C ${formatQuotaPercent(claudeWeek)}`);
            if (fableWeek !== null) claudeParts.push(`F ${formatQuotaPercent(fableWeek)}`);
            if (claudeParts.length > 0) parts.push(claudeParts.join(' / '));
        } else {
            const rem = weeklyRemaining(provider, now);
            if (rem !== null) parts.push(formatQuotaPercent(rem));
        }
    }

    return parts.length > 0 ? parts.join(' · ') : null;
}

/** Summarize declared CLI subscription slots on a device for settings/inventory views. */
export function summarizeMachineCliAccounts(cliAccounts: CliAccountsMetadata | null | undefined): string | null {
    if (!cliAccounts) return null;
    const segments: string[] = [];
    for (const engine of QUOTA_PROVIDER_ORDER) {
        const slot = cliAccounts[engine];
        if (!slot) continue;
        const name = (slot.label?.trim() || slot.poolId?.trim() || quotaProviderDisplayName(engine));
        const egress = slot.egress?.trim();
        const text = egress ? `${name} (${egress})` : name;
        if (!segments.includes(text)) {
            segments.push(text);
        }
    }
    return segments.length > 0 ? segments.join(' · ') : null;
}
