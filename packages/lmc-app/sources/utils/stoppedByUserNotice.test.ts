import { describe, expect, it } from 'vitest';
import { isAbortedByUserEventMessage, shouldShowStoppedByUserFooter } from './stoppedByUserNotice';

describe('stoppedByUserNotice', () => {
    it('detects legacy Claude Code Aborted by user event strings', () => {
        expect(isAbortedByUserEventMessage('Aborted by user')).toBe(true);
        expect(isAbortedByUserEventMessage('  aborted by user. ')).toBe(true);
        expect(isAbortedByUserEventMessage('Turn failed')).toBe(false);
    });

    it('shows the footer only when idle and latest turn status is stopped', () => {
        const stoppedLifecycle = {
            seq: 12,
            turnId: 't1',
            thinking: false,
            timing: { startedAt: 1000, endedAt: 5000, startSeq: 10, approximate: false, status: 'stopped' as const },
        };
        expect(shouldShowStoppedByUserFooter({
            isCurrentTurnRunning: false,
            turnLifecycle: stoppedLifecycle,
        })).toBe(true);
        expect(shouldShowStoppedByUserFooter({
            isCurrentTurnRunning: true,
            turnLifecycle: stoppedLifecycle,
        })).toBe(false);
        expect(shouldShowStoppedByUserFooter({
            isCurrentTurnRunning: false,
            turnLifecycle: { ...stoppedLifecycle, timing: { ...stoppedLifecycle.timing, status: 'completed' } },
        })).toBe(false);
        expect(shouldShowStoppedByUserFooter({
            isCurrentTurnRunning: false,
            turnLifecycle: { ...stoppedLifecycle, timing: { ...stoppedLifecycle.timing, status: 'error' } },
        })).toBe(false);
    });

    it('avoids duplicate notice when trailing message is already Aborted by user', () => {
        const stoppedLifecycle = {
            seq: 12,
            turnId: 't1',
            thinking: false,
            timing: { startedAt: 1000, endedAt: 5000, startSeq: 10, approximate: false, status: 'stopped' as const },
        };
        expect(shouldShowStoppedByUserFooter({
            isCurrentTurnRunning: false,
            turnLifecycle: stoppedLifecycle,
            latestItem: {
                type: 'message',
                id: 'm1',
                message: {
                    kind: 'agent-event',
                    id: 'm1',
                    createdAt: 5001,
                    event: { type: 'message', message: 'Aborted by user' },
                },
            },
        })).toBe(false);
    });

    it('shows notice right below prompt aborted before any token, but hides after a newer follow-up prompt', () => {
        const stoppedLifecycle = {
            seq: 12,
            turnId: 't1',
            thinking: false,
            timing: { startedAt: 1000, endedAt: 5000, startSeq: 10, approximate: false, status: 'stopped' as const },
        };
        // Prompt sent at t=1000 before turn ended at t=5000 -> show notice
        expect(shouldShowStoppedByUserFooter({
            isCurrentTurnRunning: false,
            turnLifecycle: stoppedLifecycle,
            latestItem: {
                type: 'message',
                id: 'u1',
                message: {
                    kind: 'user-text',
                    id: 'u1',
                    localId: null,
                    createdAt: 1000,
                    text: 'run something',
                },
            },
        })).toBe(true);

        // Brand-new follow-up prompt sent at t=9000 (> endedAt + 1500) -> hide stale stopped notice
        expect(shouldShowStoppedByUserFooter({
            isCurrentTurnRunning: false,
            turnLifecycle: stoppedLifecycle,
            latestItem: {
                type: 'message',
                id: 'u2',
                message: {
                    kind: 'user-text',
                    id: 'u2',
                    localId: null,
                    createdAt: 9000,
                    text: 'next prompt',
                },
            },
        })).toBe(false);
    });
});
