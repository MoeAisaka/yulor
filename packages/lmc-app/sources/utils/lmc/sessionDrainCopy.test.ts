import { describe, expect, it, vi } from 'vitest';
import type { SupportedLanguage } from '@/text/_all';

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'en',
}));

import {
    formatMachineRevocationDrainNotice,
    mergeClientDrainSummaries,
    SESSION_DRAIN_COPY,
} from './sessionDrainCopy';
import { classifyOutboxHttpError } from '@/sync/outboxErrorPolicy';

const ALL_LANGUAGES: SupportedLanguage[] = [
    'en',
    'zh-Hans',
    'zh-SG',
    'zh-TW',
    'zh-HK',
    'zh-MO',
    'ja',
    'de',
    'es',
    'fr',
    'ru',
];

const NON_CJK_LANGUAGES: SupportedLanguage[] = ['en', 'de', 'es', 'fr', 'ru'];

describe('sessionDrainCopy and outbox draining policy', () => {
    it('formats drain summaries across all 11 supported languages without CJK leakage in non-CJK locales', () => {
        const sample = {
            drained: 2,
            deferredBusy: 1,
            stranded: 1,
            stoppedRunners: 2,
            targetMachineIds: ['m-2'],
        };

        for (const lang of ALL_LANGUAGES) {
            expect(SESSION_DRAIN_COPY[lang]).toBeDefined();
            const text = formatMachineRevocationDrainNotice(sample, lang);
            expect(text).toBeTruthy();
            expect(text).toContain('2');
            expect(text).toContain('1');
            if (NON_CJK_LANGUAGES.includes(lang)) {
                expect(text).not.toMatch(/[\u4e00-\u9fff]/);
            }
        }
    });

    it('returns null for empty summaries and merges multiple summaries cleanly', () => {
        expect(formatMachineRevocationDrainNotice(null, 'zh-Hans')).toBeNull();
        expect(formatMachineRevocationDrainNotice({
            drained: 0,
            deferredBusy: 0,
            stranded: 0,
            stoppedRunners: 0,
            targetMachineIds: [],
        }, 'en')).toBeNull();

        const merged = mergeClientDrainSummaries(
            { drained: 1, deferredBusy: 0, stranded: 0, stoppedRunners: 1, targetMachineIds: ['m-2'] },
            { drained: 0, deferredBusy: 2, stranded: 0, stoppedRunners: 0, targetMachineIds: ['m-2', 'm-3'] },
        );
        expect(merged).toEqual({
            drained: 1,
            deferredBusy: 2,
            stranded: 0,
            stoppedRunners: 1,
            targetMachineIds: ['m-2', 'm-3'],
        });
        const zh = formatMachineRevocationDrainNotice(merged, 'zh-Hans');
        expect(zh).toContain('已排空迁移 1 个会话');
        expect(zh).toContain('2 个运行中会话将在当前回合结束后自动迁移');
    });

    it('retries 409 session_draining in outbox error policy', () => {
        expect(classifyOutboxHttpError({
            status: 409,
            code: 'session_draining',
            canAutoResumeSharedDevice: true,
        })).toBe('retry');
        expect(classifyOutboxHttpError({
            status: 409,
            code: 'session_draining',
            canAutoResumeSharedDevice: false,
        })).toBe('retry');
    });
});
