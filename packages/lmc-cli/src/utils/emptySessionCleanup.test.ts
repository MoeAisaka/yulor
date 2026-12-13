import { describe, expect, it } from 'vitest';
import type { Metadata } from '@/api/types';
import { hasClaudeResumeArg, isUnstartedEmptySessionMetadata, shouldArchiveEmptySessionOnExit } from './emptySessionCleanup';

function baseMetadata(overrides: Partial<Metadata> = {}): Metadata {
    return {
        path: '/fixture',
        host: 'fixture-host',
        flavor: 'agy',
        machineId: 'machine-1',
        lifecycleState: 'running',
        ...overrides,
    } as Metadata;
}

describe('emptySessionCleanup', () => {
    it('flags a freshly spawned empty session with no thread or messages for archive on exit', () => {
        const meta = baseMetadata({ engineAuth: { status: 'required', checkedAt: 1000 } });
        expect(isUnstartedEmptySessionMetadata(meta)).toBe(true);
        expect(shouldArchiveEmptySessionOnExit(meta, {
            reconnected: false,
            refreshHandoff: false,
            ownershipLost: false,
            hadUserInteraction: false,
        })).toBe(true);
    });

    it('treats an unwritten native Claude UUID with zero interaction as unstarted', () => {
        const meta = baseMetadata({ flavor: 'claude', claudeSessionId: 'draft-uuid' });
        expect(shouldArchiveEmptySessionOnExit(meta, {
            reconnected: false,
            refreshHandoff: false,
            ownershipLost: false,
            hadUserInteraction: false,
            nativeUnwritten: true,
        })).toBe(true);
        // Once written (nativeUnwritten=false), the thread is resumable and must NOT auto-archive.
        expect(shouldArchiveEmptySessionOnExit(meta, {
            reconnected: false,
            refreshHandoff: false,
            ownershipLost: false,
            hadUserInteraction: false,
            nativeUnwritten: false,
        })).toBe(false);
    });

    it('never archives sessions with native thread ids, titles, messages, or forks', () => {
        expect(isUnstartedEmptySessionMetadata(baseMetadata({ agyConversationId: 'conv-1' }))).toBe(false);
        expect(isUnstartedEmptySessionMetadata(baseMetadata({ codexThreadId: 'thread-1' }))).toBe(false);
        expect(isUnstartedEmptySessionMetadata(baseMetadata({ claudeSessionId: 'claude-1' }))).toBe(false);
        expect(isUnstartedEmptySessionMetadata(baseMetadata({ summary: { text: 'Fix bug', updatedAt: 1 } }))).toBe(false);
        expect(isUnstartedEmptySessionMetadata({ ...baseMetadata(), lastMeaningfulMessageAt: 1234 } as Metadata)).toBe(false);
        expect(isUnstartedEmptySessionMetadata(baseMetadata({ parentSessionId: 'parent-1' }))).toBe(false);
        expect(isUnstartedEmptySessionMetadata(baseMetadata({ pendingHandoff: { from: 'Claude Code', fromFlavor: 'claude', source: 'compiled', briefing: 'hi' } }))).toBe(false);
        expect(isUnstartedEmptySessionMetadata(baseMetadata({ orchestration: { role: 'worker', duty: 'CR', hub: { sessionId: 'hub-1' }, createdAt: 1 } as any }))).toBe(false);
        expect(isUnstartedEmptySessionMetadata(baseMetadata({ lifecycleState: 'archived' }))).toBe(false);
        expect(isUnstartedEmptySessionMetadata(null)).toBe(false);
    });

    it('detects all Claude resume and continue CLI flags', () => {
        expect(hasClaudeResumeArg(undefined)).toBe(false);
        expect(hasClaudeResumeArg(['--model', 'opus'])).toBe(false);
        expect(hasClaudeResumeArg(['--resume', 'abc'])).toBe(true);
        expect(hasClaudeResumeArg(['--resume=abc'])).toBe(true);
        expect(hasClaudeResumeArg(['-r', 'abc'])).toBe(true);
        expect(hasClaudeResumeArg(['-r=abc'])).toBe(true);
        expect(hasClaudeResumeArg(['--continue'])).toBe(true);
        expect(hasClaudeResumeArg(['-c'])).toBe(true);
    });

    it('never archives sessions during refresh, reconnect, ownership transfer, or after user interaction', () => {
        const empty = baseMetadata();
        expect(shouldArchiveEmptySessionOnExit(empty, { reconnected: true })).toBe(false);
        expect(shouldArchiveEmptySessionOnExit(empty, { refreshHandoff: true })).toBe(false);
        expect(shouldArchiveEmptySessionOnExit(empty, { ownershipLost: true })).toBe(false);
        expect(shouldArchiveEmptySessionOnExit(empty, { hadUserInteraction: true })).toBe(false);
        for (const state of ['queued', 'refreshing', 'verifying'] as const) {
            expect(shouldArchiveEmptySessionOnExit(baseMetadata({ sessionConfigState: state }), {})).toBe(false);
        }
    });
});
