import { describe, expect, it } from 'vitest';
import {
    NoProgressSchema,
    PlatformNoticeEphemeralSchema,
    PlatformNoticePublicResponseSchema,
    PlatformNoticeSchema,
} from './index';

describe('platformNotice wire contract', () => {
    it('validates scheduled and restarting platform notices', () => {
        const notice = PlatformNoticeSchema.parse({
            id: 'upd-20261216',
            revision: 2,
            kind: 'update',
            scope: 'server',
            phase: 'restarting',
            startsAt: 1797419000000,
            expectedMs: 45_000,
            note: { zh: '常规版本升级', en: 'Routine release update' },
            updatedAt: 1797419010000,
        });
        expect(notice.phase).toBe('restarting');
        expect(notice.expectedMs).toBe(45_000);

        const ephemeral = PlatformNoticeEphemeralSchema.parse({
            type: 'platform-notice',
            notice,
            serverNow: 1797419010500,
        });
        expect(ephemeral.notice?.id).toBe('upd-20261216');

        const pub = PlatformNoticePublicResponseSchema.parse({
            notice: null,
            serverNow: 1797419020000,
            recommendedExpectedMs: 38_000,
        });
        expect(pub.notice).toBeNull();
        expect(pub.recommendedExpectedMs).toBe(38_000);
    });

    it('accepts optional upstreamRetrySummary in NoProgressSchema', () => {
        const parsed = NoProgressSchema.parse({
            since: 1000,
            observedAt: 2000,
            thresholdMs: 90_000,
            toolProcesses: { status: 'none', checkedAt: 2000 },
            systemPrompt: { status: 'none', checkedAt: 2000 },
            upstreamRetrySummary: 'HTTP 429 retry #2',
        });
        expect(parsed.upstreamRetrySummary).toBe('HTTP 429 retry #2');
    });
});
