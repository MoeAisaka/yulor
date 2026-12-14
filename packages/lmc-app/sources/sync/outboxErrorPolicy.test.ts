import { describe, expect, it } from 'vitest';
import {
    canAttemptOutboxAutoResume,
    classifyOutboxHttpError,
    collectRecoverableOutboxDraft,
    OUTBOX_AUTO_RESUME_COOLDOWN_MS,
} from './outboxErrorPolicy';

describe('outboxErrorPolicy', () => {
    it('routes 409 session_offline to auto_resume only for shared-device sessions', () => {
        expect(classifyOutboxHttpError({ status: 409, code: 'session_offline', canAutoResumeSharedDevice: true }))
            .toBe('auto_resume');
        expect(classifyOutboxHttpError({ status: 409, code: 'session_offline', canAutoResumeSharedDevice: false }))
            .toBe('drop_permanent');
    });

    it('drops permanent 4xx errors instead of looping forever', () => {
        for (const [status, code] of [
            [400, 'invalid_message'],
            [403, 'prompt_policy_blocked'],
            [403, 'device_forbidden'],
            [403, 'device_changed'],
            [404, undefined],
            [409, 'agent_upgrade_required'],
            [409, undefined],
            [413, undefined],
            [422, undefined],
        ] as const) {
            expect(classifyOutboxHttpError({ status, code, canAutoResumeSharedDevice: true })).toBe('drop_permanent');
        }
    });

    it('keeps transient status codes retryable', () => {
        for (const status of [401, 408, 429, 500, 502, 503, 504]) {
            expect(classifyOutboxHttpError({ status, canAutoResumeSharedDevice: true })).toBe('retry');
        }
    });

    it('enforces auto-resume cooldown per session', () => {
        const now = 1_000_000;
        expect(canAttemptOutboxAutoResume(undefined, now)).toBe(true);
        expect(canAttemptOutboxAutoResume(now - OUTBOX_AUTO_RESUME_COOLDOWN_MS + 1, now)).toBe(false);
        expect(canAttemptOutboxAutoResume(now - OUTBOX_AUTO_RESUME_COOLDOWN_MS, now)).toBe(true);
    });

    it('collects non-empty user draft text from dropped batches', () => {
        expect(collectRecoverableOutboxDraft([{ draftText: undefined }, { draftText: '  ' }])).toBeNull();
        expect(collectRecoverableOutboxDraft([
            { draftText: undefined },
            { draftText: '最新苹果商店的日区apple id 在哪里填付款地址' },
        ])).toBe('最新苹果商店的日区apple id 在哪里填付款地址');
    });
});
