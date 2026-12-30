import { describe, expect, it } from 'vitest';
import type { AccountQuotaProvider } from 'lmc-wire';
import { DEFAULT_QUOTA_CONCURRENCY_LIMITS, parseConcurrencyLimitInput, primaryWeeklyRemaining, quotaConcurrency, quotaConcurrencyOverLimit, quotaConcurrencySummary, quotaProviderLowestRemaining, antigravityPoolRemaining, exhaustedSlot, formatQuotaPercent, quotaCardsCollapsedByDefault, quotaMeterGroups, quotaRingsDensity, quotaRingsWidth, quotaSummaryFigures, weeklyRemaining, exhaustedWindow, quotaTone, resetCountdown, weeklyResetLabel } from './quotaDisplay';

const now = Date.UTC(2026, 8, 28, 4, 0);
const provider = (five: number | null, week: number | null, extra: Partial<AccountQuotaProvider> = {}): AccountQuotaProvider => ({
    engine: 'claude', plan: 'max', capturedAt: now - 60_000, refreshFailed: false, stale: false, resetCredits: null,
    windows: [
        { id: 'five_hour', remaining: five, resetsAt: now + 3_600_000, durationMins: 300, pending: false },
        { id: 'seven_day', remaining: week, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
        { id: 'fable_week', remaining: 1, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
    ], ...extra,
});

describe('quotaDisplay', () => {
    it('shows one decimal place for known quotas and a dash for missing readings', () => {
        expect([0, 24.94, 24.95, 100, null, undefined, NaN].map(formatQuotaPercent))
            .toEqual(['0.0%', '24.9%', '25.0%', '100.0%', '—', '—', '—']);
    });

    it('colours by the D23 thresholds', () => {
        expect([100, 50, 49.9, 20, 19.9, 0, null].map(quotaTone)).toEqual(['good', 'good', 'warn', 'warn', 'low', 'low', 'unknown']);
    });

    it('rings the weekly window only, never the 5-hour one or Fable', () => {
        expect(weeklyRemaining(provider(99, 35), now)).toBe(35);
        expect(weeklyRemaining(provider(12, 94), now)).toBe(94);
        expect(weeklyRemaining(provider(50, null), now)).toBeNull();
    });

    it('shows no number for a stale or unread provider, or a window already past its reset', () => {
        expect(weeklyRemaining(provider(99, 35, { stale: true }), now)).toBeNull();
        expect(weeklyRemaining(provider(99, 35, { capturedAt: now - 31 * 60_000 }), now)).toBeNull();
        const reset = provider(99, 5);
        reset.windows[1] = { ...reset.windows[1], resetsAt: now - 1 };
        expect(weeklyRemaining(reset, now)).toBeNull();
    });

    it('names the window that blocks the other one', () => {
        expect(exhaustedWindow(provider(100, 0), now)).toBe('seven_day');
        expect(exhaustedWindow(provider(0, 60), now)).toBe('five_hour');
        expect(exhaustedWindow(provider(10, 60), now)).toBeNull();
    });

    it('writes the countdown and the weekly date', () => {
        expect(resetCountdown(now + (2 * 60 + 23) * 60_000, now)).toEqual({ hours: 2, minutes: 23 });
        expect(resetCountdown(now + 30_000, now)).toEqual({ hours: 0, minutes: 1 });
        const d = new Date(2026, 8, 30, 22, 0).getTime();
        expect(weeklyResetLabel(d, true)).toBe('9/30 周三 22:00');
    });
});


describe('supplemental pool', () => {
    it('keeps zero distinct from unavailable and does not borrow a newer main sample', async () => {
        const { supplementalRemaining } = await import('./quotaDisplay');
        const now = 1_790_000_000_000;
        const provider = { capturedAt: now, supplemental: { remaining: 0, capturedAt: now, pending: true, resetsAt: now - 1, stale: false } } as any;
        expect(supplementalRemaining(provider, now)).toBe(0);
        provider.supplemental.remaining = 100;
        expect(supplementalRemaining(provider, now)).toBe(100);
        provider.supplemental.capturedAt = now - 66 * 60000;
        expect(supplementalRemaining(provider, now)).toBeNull();
        expect(supplementalRemaining(undefined, now)).toBeNull();
    });
});

describe('credit amount label', () => {
    it('formats actual credits, zero/unlimited/unknown and independent sample freshness', async () => {
        const { usageCreditLabel } = await import('./quotaDisplay');
        const now = 1790000000000;
        const p = { supplemental: { remaining: 100 }, usageCredits: { balance: 53480.07237, unlimited: false, capturedAt: now, stale: false } } as any;
        expect(usageCreditLabel(p, now)).toBe('53,480.07');
        p.usageCredits.balance = 0; expect(usageCreditLabel(p, now)).toBe('0');
        p.usageCredits.unlimited = true; expect(usageCreditLabel(p, now)).toBe('∞');
        expect(usageCreditLabel(p, now + 6 * 60000)).toBe('—');
        expect(usageCreditLabel({ supplemental: { remaining: 100 } } as any, now)).toBe('—');
    });
});


describe('Antigravity independent weekly pools', () => {
    it('shows separate pools, preserves zero, and hides expired/stale samples', () => {
        const p = provider(null, null, { engine: 'agy', status: 'ready', groups: [
            { id: 'gemini', windows: [{ id: 'seven_day', remaining: 0, resetsAt: now + 60000, durationMins: 10080, pending: false }] },
            { id: 'claude_gpt', windows: [{ id: 'seven_day', remaining: 100, resetsAt: now + 60000, durationMins: 10080, pending: false }] },
        ] });
        expect(antigravityPoolRemaining(p, 'gemini', now)).toBe(0);
        expect(antigravityPoolRemaining(p, 'claude_gpt', now)).toBe(100);
        expect(weeklyRemaining(p, now)).toBeNull();
        expect(primaryWeeklyRemaining(p, now)).toBe(0);
        expect(quotaProviderLowestRemaining(p, now)).toBe(0);
        // Secondary claude_gpt bonus pool must never drag down Antigravity's primary weekly ring reading.
        const healthyGeminiLowBonus = provider(null, null, { engine: 'agy', status: 'ready', groups: [
            { id: 'gemini', windows: [
                { id: 'five_hour', remaining: 10, resetsAt: now + 60000, durationMins: 300, pending: false },
                { id: 'seven_day', remaining: 98.3, resetsAt: now + 60000, durationMins: 10080, pending: false },
            ] },
            { id: 'claude_gpt', windows: [{ id: 'seven_day', remaining: 5, resetsAt: now + 60000, durationMins: 10080, pending: false }] },
        ] });
        expect(primaryWeeklyRemaining(healthyGeminiLowBonus, now)).toBe(98.3);
        expect(quotaProviderLowestRemaining(healthyGeminiLowBonus, now)).toBe(98.3);
        expect(antigravityPoolRemaining(p, 'gemini', now + 60001)).toBeNull();
        expect(antigravityPoolRemaining({ ...p, stale: true }, 'claude_gpt', now)).toBeNull();
        expect(antigravityPoolRemaining({ ...p, status: 'sign_in_required' }, 'claude_gpt', now)).toBeNull();
        expect(antigravityPoolRemaining({ ...p, groups: [] }, 'gemini', now)).toBeNull();
    });
});


describe('provider timestamp', () => {
    it('labels failed reads with their actual check time without inventing a quota sample', async () => {
        const { quotaTimestamp } = await import('./quotaDisplay');
        expect(quotaTimestamp(provider(null, null, { engine: 'agy', status: 'region_restricted',
            capturedAt: null, checkedAt: now, stale: true, refreshFailed: true }))).toEqual({ at: now, checked: true });
        expect(quotaTimestamp(provider(10, 30, { checkedAt: now }))).toEqual({ at: now - 60000, checked: false });
        expect(quotaTimestamp(provider(null, null, { capturedAt: null }))).toBeNull();
    });
});

describe('quota provider visibility helpers', () => {
    it('filters hidden providers, preserves hidden engines for recovery, and toggles idempotently', async () => {
        const {
            configurableQuotaEngines,
            filterVisibleQuotaProviders,
            isQuotaProviderHidden,
            toggleHiddenQuotaProvider,
        } = await import('./quotaDisplay');
        const list = [
            provider(80, 90, { engine: 'codex' }),
            provider(70, 60, { engine: 'claude' }),
            provider(null, null, { engine: 'agy', status: 'ready' }),
        ];

        expect(filterVisibleQuotaProviders(list, []).map((p) => p.engine)).toEqual(['codex', 'claude', 'agy']);
        expect(filterVisibleQuotaProviders(list, ['codex']).map((p) => p.engine)).toEqual(['claude', 'agy']);
        expect(isQuotaProviderHidden('codex', ['codex'])).toBe(true);
        expect(isQuotaProviderHidden('claude', ['codex'])).toBe(false);

        // Even if a hidden engine is omitted from a snapshot, keep it recoverable in the manage list.
        expect(configurableQuotaEngines([list[1]], ['codex'])).toEqual(['claude', 'codex']);

        const hiddenOnce = toggleHiddenQuotaProvider([], 'codex');
        expect(hiddenOnce).toEqual(['codex']);
        const hiddenTwo = toggleHiddenQuotaProvider(hiddenOnce, 'claude');
        expect(hiddenTwo).toEqual(['codex', 'claude']);
        expect(toggleHiddenQuotaProvider(hiddenTwo, 'codex')).toEqual(['claude']);
    });
});

describe('multi-machine CLI account hints', () => {
    it('formats per-machine slot, egress, and remaining quota for session routing pickers', async () => {
        const { formatMachineQuotaHint, summarizeMachineCliAccounts } = await import('./quotaDisplay');
        const agySnap = {
            providers: [
                provider(null, null, {
                    engine: 'agy',
                    status: 'ready',
                    accountLabel: 'Gemini #2',
                    egressLabel: 'JP',
                    groups: [
                        { id: 'gemini' as const, windows: [{ id: 'seven_day' as const, remaining: 94.5, resetsAt: now + 60_000, durationMins: 10080, pending: false }] },
                        { id: 'claude_gpt' as const, windows: [{ id: 'seven_day' as const, remaining: 80, resetsAt: now + 60_000, durationMins: 10080, pending: false }] },
                    ],
                }),
            ],
        };
        expect(formatMachineQuotaHint({ engine: 'agy', snapshot: agySnap, now })).toBe('Gemini #2 · JP · G 94.5% / C/G 80.0%');
        expect(formatMachineQuotaHint({
            engine: 'claude',
            snapshot: { providers: [provider(85, 70, { accountLabel: '主号 #1', egressLabel: 'UK', windows: [
                { id: 'five_hour', remaining: 85, resetsAt: now + 3_600_000, durationMins: 300, pending: false },
                { id: 'seven_day', remaining: 70, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
                { id: 'fable_week', remaining: 50, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
            ] })] },
            now,
        })).toBe('主号 #1 · UK · C 70.0% / F 50.0%');
        expect(formatMachineQuotaHint({
            engine: 'agy',
            slot: { poolId: 'gemini-main', label: 'Gemini #1', egress: 'UK' },
            snapshot: null,
            now,
            online: false,
        })).toBe('Gemini #1 · UK');
        expect(summarizeMachineCliAccounts({
            agy: { poolId: 'gemini-main', label: 'Gemini #1', egress: 'UK' },
            claude: { poolId: 'claude-max', label: 'Claude Max' },
        })).toBe('Claude Max · Gemini #1 (UK)');
        expect(summarizeMachineCliAccounts({
            codex: { poolId: 'main-1', label: '主号 #1', egress: 'EU-Line1' },
            claude: { poolId: 'main-1', label: '主号 #1', egress: 'EU-Line1' },
            agy: { poolId: 'main-1', label: ' 主号 #1 ', egress: ' EU-Line1 ' },
        })).toBe('主号 #1 (EU-Line1)');
        expect(summarizeMachineCliAccounts({
            codex: { poolId: 'main-1', label: '主号 #1', egress: 'EU-Line1' },
            claude: { poolId: 'main-1', label: '主号 #1', egress: 'EU-Line1' },
            agy: { poolId: 'corp-2', label: '公司 #2', egress: 'EU-Line2' },
        })).toBe('主号 #1 (EU-Line1) · 公司 #2 (EU-Line2)');
    });
});

describe('egress_unreachable', () => {
    const retained = provider(80, 60, { engine: 'agy', status: 'egress_unreachable', stale: true, refreshFailed: true,
        groups: [{ id: 'gemini', windows: [{ id: 'seven_day', remaining: 70, resetsAt: now + 60_000, durationMins: 10080, pending: false }] }] });

    it('names the network fault in the machine hint for every engine, with or without a retained sample', async () => {
        const { formatMachineQuotaHint } = await import('./quotaDisplay');
        for (const engine of ['claude', 'codex', 'agy'] as const) {
            const snapshot = { providers: [provider(80, 60, { engine, status: 'egress_unreachable', accountLabel: 'Main', egressLabel: 'JP' })] };
            expect(formatMachineQuotaHint({ engine, snapshot, now })).toBe('Main · JP · Egress');
        }
        expect(formatMachineQuotaHint({ engine: 'agy', snapshot: { providers: [retained] }, now })).toBe('Egress');
        expect(formatMachineQuotaHint({ engine: 'agy', snapshot: { providers: [retained] }, now, online: false })).toBeNull();
    });

    it('never presents a retained sample as a current reading', () => {
        expect(antigravityPoolRemaining(retained, 'gemini', now)).toBeNull();
        expect(primaryWeeklyRemaining(retained, now)).toBeNull();
        expect(quotaSummaryFigures(retained, now)).toEqual([{ id: 'gemini', remaining: null }]);
    });
});

describe('one card shape for every engine', () => {
    const agy = (extra: Partial<AccountQuotaProvider> = {}): AccountQuotaProvider => ({
        engine: 'agy', status: 'ready', plan: null, capturedAt: now - 60_000, refreshFailed: false, stale: false, resetCredits: null, windows: [],
        groups: [
            // Antigravity reports the weekly window first; the card must not.
            { id: 'gemini', windows: [
                { id: 'seven_day', remaining: 95.5, resetsAt: now + 5 * 86_400_000, durationMins: 10080, pending: false },
                { id: 'five_hour', remaining: 100, resetsAt: now + 5 * 3_600_000, durationMins: 300, pending: false },
            ] },
            { id: 'claude_gpt', windows: [{ id: 'seven_day', remaining: 0, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] },
        ], ...extra,
    });

    it('puts the 5-hour window first for every engine and keeps a group per Antigravity pool', () => {
        expect(quotaMeterGroups(provider(98, 100)).map((g) => [g.id, g.label, g.slots.map((slot) => slot.id)]))
            .toEqual([['all', null, ['five_hour', 'seven_day']]]);
        expect(quotaMeterGroups(agy()).map((g) => [g.id, g.label, g.slots.map((slot) => slot.id)]))
            .toEqual([['gemini', 'Gemini', ['five_hour', 'seven_day']], ['claude_gpt', 'Claude / GPT', ['seven_day']]]);
    });

    it('keeps both columns for Claude when a window has not been read, adapts Codex to reported windows, and never invents one for a pool', () => {
        const partial = provider(98, 100, { windows: [{ id: 'seven_day', remaining: 40, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] });
        expect(quotaMeterGroups(partial)[0].slots.map((slot) => [slot.id, slot.window?.remaining ?? null])).toEqual([['five_hour', null], ['seven_day', 40]]);
        const codexPro = provider(98, 100, { engine: 'codex', plan: 'pro', windows: [{ id: 'seven_day', remaining: 92, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] });
        expect(quotaMeterGroups(codexPro)[0].slots.map((slot) => [slot.id, slot.window?.remaining ?? null])).toEqual([['seven_day', 92]]);
        const codexEmpty = provider(98, 100, { engine: 'codex', windows: [] });
        expect(quotaMeterGroups(codexEmpty)[0].slots.map((slot) => [slot.id, slot.window?.remaining ?? null])).toEqual([['seven_day', null]]);
        expect(quotaMeterGroups(agy({ groups: undefined }))).toEqual([]);
    });

    it('greys the other window of the same group only', () => {
        const groups = quotaMeterGroups(agy());
        expect(exhaustedSlot(groups[0].slots, now)).toBeNull();
        expect(exhaustedSlot(groups[1].slots, now)).toBe('seven_day');
        expect(exhaustedSlot(quotaMeterGroups(provider(0, 60))[0].slots, now)).toBe('five_hour');
    });

    it('summarises a collapsed card: C/F weekly pools for Claude, adaptive windows for Codex (7d-only on Pro or 5h+7d), and weekly pool figures for Antigravity', () => {
        expect(quotaSummaryFigures(provider(98, 100), now)).toEqual([{ id: 'claude_week', remaining: 100 }, { id: 'fable_week', remaining: 1 }]);
        expect(quotaSummaryFigures(provider(98, 100, { engine: 'codex' }), now)).toEqual([{ id: 'five_hour', remaining: 98 }, { id: 'seven_day', remaining: 100 }]);
        expect(quotaSummaryFigures(provider(98, 100, { engine: 'codex', plan: 'pro', windows: [{ id: 'seven_day', remaining: 92, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] }), now))
            .toEqual([{ id: 'seven_day', remaining: 92 }]);
        expect(quotaSummaryFigures(agy(), now)).toEqual([{ id: 'gemini', remaining: 95.5 }, { id: 'claude_gpt', remaining: 0 }]);
    });

    it('summarises a stale reading as unknown, never as empty', () => {
        expect(quotaSummaryFigures(provider(98, 100, { stale: true }), now).map((figure) => figure.remaining)).toEqual([null, null]);
        expect(quotaSummaryFigures(agy({ stale: true }), now).map((figure) => figure.remaining)).toEqual([null, null]);
        expect(quotaSummaryFigures(agy({ status: 'sign_in_required', groups: undefined }), now)).toEqual([]);
    });

    it('collapses cards from the third account on', () => {
        expect([0, 1, 2, 3, 6].map(quotaCardsCollapsedByDefault)).toEqual([false, false, false, true, true]);
    });
});

describe('avatar-row rings give way to the name', () => {
    it('shows figures only when they fit in the room left over', () => {
        expect(quotaRingsWidth(['claude', 'agy'], 'rings')).toBe(50);
        expect(quotaRingsWidth(['claude', 'agy'], 'full')).toBe(154);
        expect(quotaRingsDensity(['claude', 'agy'], 154)).toBe('full');
        expect(quotaRingsDensity(['claude', 'agy'], 153)).toBe('rings');
        expect(quotaRingsDensity(['claude'], 72)).toBe('full');
        expect(quotaRingsWidth([], 'full')).toBe(0);
    });

    it('never asks for more than a ring per engine when space is short', () => {
        expect(quotaRingsWidth(['codex', 'claude', 'agy'], 'rings')).toBe(78);
        expect(quotaRingsDensity(['codex', 'claude', 'agy'], 109)).toBe('rings');
    });
});

describe('concurrency against the recommended limit', () => {
    it('reads busy against the owner limit, else the per-engine default suggestion', () => {
        expect(DEFAULT_QUOTA_CONCURRENCY_LIMITS).toEqual({ claude: 15, codex: 15, agy: 10 });
        expect(quotaConcurrency(provider(50, 50, { concurrency: { busy: 2, live: 3 } })))
            .toEqual({ busy: 2, live: 3, limit: 15, defaultLimit: true, tone: 'good' });
        expect(quotaConcurrency(provider(50, 50, { engine: 'agy', concurrency: { busy: 1, live: 1 } }))?.limit).toBe(10);
        expect(quotaConcurrency(provider(50, 50, { concurrency: { busy: 1, live: 1 }, concurrencyLimit: 2 })))
            .toMatchObject({ limit: 2, defaultLimit: false });
    });
    it('is green up to 80 % of the limit, amber above that up to the limit, red over it', () => {
        const tone = (busy: number, concurrencyLimit = 5) => quotaConcurrency(provider(50, 50, { concurrency: { busy, live: busy }, concurrencyLimit }))?.tone;
        expect([0, 4, 5, 6].map(busy => tone(busy))).toEqual(['good', 'good', 'warn', 'low']);
        expect([1, 2, 3].map(busy => tone(busy, 1))).toEqual(['warn', 'low', 'low']);
        expect([8, 9, 10, 11].map(busy => tone(busy, 10))).toEqual(['good', 'warn', 'warn', 'low']);
    });
    it('folds into the summary only above 80 % and marks the ring only over the limit', () => {
        const at = (busy: number) => provider(50, 50, { concurrency: { busy, live: busy } });
        expect(quotaConcurrencySummary(at(12))).toBeNull();
        expect(quotaConcurrencySummary(at(13))?.busy).toBe(13);
        expect(quotaConcurrencyOverLimit(at(15))).toBe(false);
        expect(quotaConcurrencyOverLimit(at(16))).toBe(true);
    });
    it('adds nothing for agents that do not report concurrency', () => {
        expect(quotaConcurrency(provider(50, 50, { concurrencyLimit: 2 }))).toBeNull();
        expect(quotaConcurrencySummary(provider(50, 50))).toBeNull();
        expect(quotaConcurrencyOverLimit(provider(50, 50))).toBe(false);
    });
    it('accepts an empty field or a whole number from 1 to 99 for the limit', () => {
        expect(parseConcurrencyLimitInput('')).toEqual({ ok: true, limit: null });
        expect(parseConcurrencyLimitInput(' 7 ')).toEqual({ ok: true, limit: 7 });
        expect(parseConcurrencyLimitInput('99')).toEqual({ ok: true, limit: 99 });
        for (const bad of ['0', '100', '2.5', '-1', 'abc', '1e1', '05x']) expect(parseConcurrencyLimitInput(bad)).toEqual({ ok: false });
    });
});
