import { describe, expect, it } from 'vitest';
import { clearStaleRefreshMetadata, isPendingState, parseCancelRefreshRequest, shouldClearPendingRefreshOnExit } from './refreshState';

describe('refreshState', () => {
    it('identifies pending states accurately', () => {
        expect(isPendingState('queued')).toBe(true);
        expect(isPendingState('refreshing')).toBe(true);
        expect(isPendingState('verifying')).toBe(true);
        expect(isPendingState('applied')).toBe(false);
        expect(isPendingState('error')).toBe(false);
        expect(isPendingState(undefined)).toBe(false);
    });

    it('clears stale refresh fields without stamping sessionConfigUpdatedAt', () => {
        const cleaned = clearStaleRefreshMetadata({
            name: 'keep',
            sessionConfigState: 'queued',
            sessionConfigError: '等原生回合或提示处理完成',
            sessionConfigErrorKind: 'relaunch',
            sessionConfigStage: 'preflight',
            sessionConfigRequestedAt: 1000,
            sessionConfigUpdatedAt: 2000,
            sessionConfigBackgroundWork: ['task-a'],
            pendingHandoff: { from: 'Claude Code', source: 'compiled', briefing: 'x' },
        });
        expect(cleaned).toEqual({
            name: 'keep',
            sessionConfigState: 'applied',
            sessionConfigError: undefined,
            sessionConfigErrorKind: undefined,
            sessionConfigStage: undefined,
            sessionConfigRequestedAt: undefined,
            sessionConfigUpdatedAt: undefined,
            sessionConfigBackgroundWork: undefined,
            pendingHandoff: { from: 'Claude Code', source: 'compiled', briefing: 'x' },
        });

        const cleanedWithHandoff = clearStaleRefreshMetadata(cleaned, { clearPendingHandoff: true });
        expect(cleanedWithHandoff.pendingHandoff).toBeUndefined();
    });

    it('clears queued refresh on normal exit, all pending states on archive, and nothing during refresh handoff', () => {
        expect(shouldClearPendingRefreshOnExit({ sessionConfigState: 'queued' }, { refreshHandoff: false, archiveRequested: false })).toBe(true);
        expect(shouldClearPendingRefreshOnExit({ sessionConfigState: 'refreshing' }, { refreshHandoff: false, archiveRequested: false })).toBe(false);
        expect(shouldClearPendingRefreshOnExit({ sessionConfigState: 'queued' }, { refreshHandoff: true, archiveRequested: false })).toBe(false);
        expect(shouldClearPendingRefreshOnExit({ sessionConfigState: 'refreshing' }, { refreshHandoff: false, archiveRequested: true })).toBe(true);
        expect(shouldClearPendingRefreshOnExit({ sessionConfigState: 'verifying' }, { refreshHandoff: false, archiveRequested: true })).toBe(true);
        expect(shouldClearPendingRefreshOnExit({ sessionConfigState: 'applied', pendingHandoff: { from: 'Claude Code', source: 'engine', briefing: 'x' } }, { refreshHandoff: false, archiveRequested: true })).toBe(true);
        expect(shouldClearPendingRefreshOnExit({ sessionConfigState: 'applied' }, { refreshHandoff: false, archiveRequested: true })).toBe(false);
        expect(shouldClearPendingRefreshOnExit({ sessionConfigState: 'queued' }, { refreshHandoff: false, archiveRequested: false, ownershipLost: true })).toBe(false);
        expect(shouldClearPendingRefreshOnExit({ sessionConfigState: 'refreshing' }, { refreshHandoff: false, archiveRequested: true, ownershipLost: true })).toBe(false);
    });

    it('parses cancel-session-refresh request options fail-closed', () => {
        expect(parseCancelRefreshRequest(undefined)).toEqual({ clearError: false });
        expect(parseCancelRefreshRequest({})).toEqual({ clearError: false });
        expect(parseCancelRefreshRequest({ clearError: 'true', target: 'codex' })).toEqual({ clearError: false, target: 'codex' });
        expect(parseCancelRefreshRequest({ clearError: true, target: 'codex' })).toEqual({ clearError: true, target: 'codex' });
        expect(parseCancelRefreshRequest({ clearError: true, target: 'bogus' })).toEqual({ clearError: true });
    });
});
