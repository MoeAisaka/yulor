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
    if (provider.engine === 'agy') {
        const g = antigravityPoolRemaining(provider, 'gemini', now);
        const cg = antigravityPoolRemaining(provider, 'claude_gpt', now);
        if (g === null && cg === null) return null;
        if (g === null) return cg;
        if (cg === null) return g;
        return Math.min(g, cg);
    }
    return weeklyRemaining(provider, now);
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
        if (engine === 'agy') {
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
        const name = slot.label ?? slot.poolId ?? quotaProviderDisplayName(engine);
        segments.push(slot.egress ? `${name} (${slot.egress})` : name);
    }
    return segments.length > 0 ? segments.join(' · ') : null;
}
