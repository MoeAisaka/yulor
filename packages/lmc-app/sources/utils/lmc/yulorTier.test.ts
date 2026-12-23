import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LanSshDeviceEntry } from '@/sync/apiAccounts';

const { fetchProfile, session } = vi.hoisted(() => ({
    fetchProfile: vi.fn(),
    session: { token: null as string | null },
}));

vi.mock('@/sync/apiAccounts', () => ({ fetchPortableSshProfile: fetchProfile }));
vi.mock('@/sync/sync', () => ({
    sync: { getCredentials: () => (session.token ? { token: session.token } : null) },
}));

import { __resetYulorTierForTest, invalidateYulorTier, refreshYulorTier } from '@/sync/useYulorTier';
import { SUPPORTED_LANGUAGE_CODES } from '@/text/_all';
import { LATEST_COMPANION_VERSION, isCompanionOutdated, resolveYulorTier } from './yulorTier';
import {
    YULOR_TIER_COPY,
    formatYulorMemberTierBadgeLabel,
    formatYulorTierStatus,
    getYulorTierCopy,
    type YulorTierCopy,
} from './yulorTierCopy';

function device(alias: string, companionVersion?: string, installed = true): LanSshDeviceEntry {
    return {
        alias,
        host: '192.0.2.10',
        port: 22,
        username: 'user',
        os: 'macos',
        verifiedAt: '2026-01-01T00:00:00.000Z',
        lastTestStatus: 'ok',
        ...(companionVersion === undefined
            ? {}
            : { companion: { installed, version: companionVersion, port: 7788, installedAt: '2026-01-01T00:00:00.000Z' } }),
    };
}

describe('resolveYulorTier', () => {
    it('is basic with no bound PC and points at SSH', () => {
        for (const devices of [null, undefined, []]) {
            expect(resolveYulorTier(devices)).toEqual({
                tier: 'basic',
                boundDeviceCount: 0,
                companionDeviceCount: 0,
                outdatedCompanionCount: 0,
                nextTier: 'plus',
                primaryAction: 'ssh',
            });
        }
    });

    it('is plus with SSH only, including a companion record that is not installed', () => {
        expect(resolveYulorTier([device('a'), device('b', '1.6.0', false)])).toEqual({
            tier: 'plus',
            boundDeviceCount: 2,
            companionDeviceCount: 0,
            outdatedCompanionCount: 0,
            nextTier: 'pro',
            primaryAction: 'companion',
        });
    });

    it('stays plus when only some bound PCs run the companion', () => {
        expect(resolveYulorTier([device('a'), device('b', LATEST_COMPANION_VERSION)])).toEqual({
            tier: 'plus',
            boundDeviceCount: 2,
            companionDeviceCount: 1,
            outdatedCompanionCount: 0,
            nextTier: 'pro',
            primaryAction: 'companion',
        });
    });

    it('stays plus and prioritizes installing missing companions even if another companion is outdated', () => {
        expect(resolveYulorTier([device('a'), device('b', '1.4.0')])).toEqual({
            tier: 'plus',
            boundDeviceCount: 2,
            companionDeviceCount: 1,
            outdatedCompanionCount: 1,
            nextTier: 'pro',
            primaryAction: 'companion',
        });
    });

    it('is pro only once every bound PC runs the companion', () => {
        expect(resolveYulorTier([device('a', LATEST_COMPANION_VERSION), device('b', LATEST_COMPANION_VERSION)])).toEqual({
            tier: 'pro',
            boundDeviceCount: 2,
            companionDeviceCount: 2,
            outdatedCompanionCount: 0,
            nextTier: null,
            primaryAction: 'manage',
        });
    });

    it('counts companions older than the latest version and offers the update', () => {
        const summary = resolveYulorTier([device('a', '1.4.1'), device('b', LATEST_COMPANION_VERSION), device('c', '')]);
        expect(summary.tier).toBe('pro');
        expect(summary.outdatedCompanionCount).toBe(2);
        expect(summary.primaryAction).toBe('upgrade_companion');
    });

    it('compares versions numerically', () => {
        expect(LATEST_COMPANION_VERSION).toBe('1.10.0');
        expect(isCompanionOutdated(undefined)).toBe(true);
        expect(isCompanionOutdated('  ')).toBe(true);
        expect(isCompanionOutdated('1.3.9')).toBe(true);
        expect(isCompanionOutdated('1.4.1')).toBe(true);
        expect(isCompanionOutdated('1.5.0')).toBe(true);
        expect(isCompanionOutdated('1.6.0')).toBe(true);
        expect(isCompanionOutdated('1.7.0')).toBe(true);
        expect(isCompanionOutdated('1.7.1')).toBe(true);
        expect(isCompanionOutdated('1.8.0')).toBe(true);
        expect(isCompanionOutdated('1.10.0')).toBe(false);
        expect(isCompanionOutdated('1.10.0')).toBe(false);
    });
});

/** Every string in a locale, with function entries called so their text is checked too. */
function strings(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (typeof value === 'function') return strings((value as (a: number, b: number) => string)(1, 2));
    return Object.values(value as object).flatMap(strings);
}

function keys(value: unknown, prefix = ''): string[] {
    if (!value || typeof value !== 'object') return [prefix];
    return Object.entries(value).flatMap(([k, v]) => keys(v, `${prefix}.${k}`));
}

describe('yulorTierCopy', () => {
    const cjk = /[　-ヿ㐀-鿿가-힯豈-﫿＀-￯]/;

    it('covers all 11 app languages with the same complete shape', () => {
        expect(SUPPORTED_LANGUAGE_CODES).toHaveLength(11);
        expect(Object.keys(YULOR_TIER_COPY).sort()).toEqual([...SUPPORTED_LANGUAGE_CODES].sort());
        const reference = keys(YULOR_TIER_COPY.en).sort();
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            const copy: YulorTierCopy = getYulorTierCopy(language);
            expect(keys(copy).sort(), language).toEqual(reference);
            for (const text of strings(copy)) expect(text.trim(), language).not.toBe('');
        }
    });

    it('has no CJK characters in the Latin and Cyrillic locales', () => {
        for (const language of ['en', 'es', 'de', 'fr', 'ru'] as const) {
            for (const text of strings(YULOR_TIER_COPY[language])) expect(text, language).not.toMatch(cjk);
        }
    });

    it('names the tiers', () => {
        const zh = YULOR_TIER_COPY['zh-Hans'].tiers;
        expect([zh.basic.title, zh.plus.title, zh.pro.title]).toEqual(['Yulor 基础版', 'Yulor 进阶版', 'Yulor 专业版']);
        expect([zh.basic.badge, zh.plus.badge, zh.pro.badge]).toEqual(['基础版', '进阶版', '专业版']);
        const en = YULOR_TIER_COPY.en.tiers;
        expect([en.basic.title, en.plus.title, en.pro.title]).toEqual(['Yulor Basic', 'Yulor Plus', 'Yulor Pro']);
    });

    it('describes devices, and puts a pending update ahead of the device count', () => {
        const copy = YULOR_TIER_COPY.en;
        expect(formatYulorTierStatus(copy, resolveYulorTier([]))).toBe('No PC bound yet');
        expect(formatYulorTierStatus(copy, resolveYulorTier([device('a')]))).toBe('PCs bound: 1');
        expect(formatYulorTierStatus(copy, resolveYulorTier([device('a', LATEST_COMPANION_VERSION), device('b')]))).toBe('Companion on 1/2 PCs');
        expect(formatYulorTierStatus(copy, resolveYulorTier([device('a', LATEST_COMPANION_VERSION), device('b', LATEST_COMPANION_VERSION)]))).toBe('Companion on 2/2 PCs');
        expect(formatYulorTierStatus(copy, resolveYulorTier([device('a', '1.0.0')]))).toBe('Companion updates: 1');
    });

    it('formats concise admin member tier badge labels with Companion coverage ratios', () => {
        const zh = YULOR_TIER_COPY['zh-Hans'];
        const en = YULOR_TIER_COPY.en;
        expect(formatYulorMemberTierBadgeLabel(zh, resolveYulorTier([]))).toBe('基础版');
        expect(formatYulorMemberTierBadgeLabel(zh, resolveYulorTier([device('a')]))).toBe('进阶版 · 0/1');
        expect(formatYulorMemberTierBadgeLabel(zh, resolveYulorTier([device('a', '1.8.0'), device('b')]))).toBe('进阶版 · 1/2');
        expect(formatYulorMemberTierBadgeLabel(zh, resolveYulorTier([device('a', '1.8.0'), device('b', '1.8.0')]))).toBe('专业版 · 2/2');
        expect(formatYulorMemberTierBadgeLabel(en, resolveYulorTier([]))).toBe('Basic');
        expect(formatYulorMemberTierBadgeLabel(en, resolveYulorTier([device('a', '1.8.0'), device('b')]))).toBe('Plus · 1/2');
        expect(formatYulorMemberTierBadgeLabel(en, resolveYulorTier([device('a', '1.8.0')]))).toBe('Pro · 1/1');
    });
});

describe('tier store', () => {
    const answer = (devices: LanSshDeviceEntry[]) => ({ profile: { devices }, hosts: [] });

    beforeEach(() => {
        __resetYulorTierForTest();
        fetchProfile.mockReset();
        fetchProfile.mockResolvedValue(answer([]));
        session.token = 'token-a';
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('never fetches while signed out', async () => {
        session.token = null;
        await refreshYulorTier();
        await refreshYulorTier(true);
        expect(fetchProfile).not.toHaveBeenCalled();
    });

    it('shares one in-flight request and reuses the answer for 60 seconds', async () => {
        await Promise.all([refreshYulorTier(), refreshYulorTier()]);
        expect(fetchProfile).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(59_000);
        await refreshYulorTier();
        expect(fetchProfile).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(2_000);
        await refreshYulorTier();
        expect(fetchProfile).toHaveBeenCalledTimes(2);
    });

    it('refetches for a new token, on force and after invalidation', async () => {
        await refreshYulorTier();
        session.token = 'token-b';
        await refreshYulorTier();
        await refreshYulorTier(true);
        invalidateYulorTier();
        await refreshYulorTier();
        expect(fetchProfile).toHaveBeenCalledTimes(4);
    });

    it('swallows a failure and tries again on the next call', async () => {
        fetchProfile.mockRejectedValueOnce(new Error('offline'));
        await expect(refreshYulorTier()).resolves.toBeUndefined();
        await refreshYulorTier();
        expect(fetchProfile).toHaveBeenCalledTimes(2);
    });
});
