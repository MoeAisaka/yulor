import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    buildSessionDrainMetadataPatch,
    compileDrainHandoffBriefing,
    extractReadableTurnText,
    hasNonEmptyDrainSummary,
    isSessionMetadataArchived,
    mergeDrainSummaries,
    rankAuthorizedPinnedCandidates,
    STRANDED_REVOCATION_THINKING_GRACE_MS,
} from './sessionDrain';
import {
    clearDrainInFlight,
    clearPendingDrain,
    getPendingDrain,
    hasPendingDrainMatch,
    isActiveGraceDrain,
    isDrainInFlight,
    markDrainInFlight,
    registerPendingDrain,
    resetPendingDrainsForTest,
    setPendingDrainExecutor,
    type PendingDrainTrigger,
    type PendingSessionDrain,
} from './sessionDrainGrace';
import {
    clearSessionTelemetrySample,
    isSessionCurrentlyThinking,
    recordSessionActivitySample,
} from './userTelemetry';

describe('sessionDrain pure helpers', () => {
    afterEach(() => {
        resetPendingDrainsForTest();
        setPendingDrainExecutor(null);
        clearSessionTelemetrySample('sess-grace-1');
        clearSessionTelemetrySample('sess-grace-2');
        clearSessionTelemetrySample('sess-grace-3');
    });

    it('executes an evicted pending drain when the capacity limit is reached', () => {
        const evicted: string[] = [];
        setPendingDrainExecutor(async (entry, trigger) => { if (trigger === 'expired') evicted.push(entry.sessionId); });
        for (let i = 0; i < 513; i++) registerPendingDrain({ sessionId: `capacity-${i}`, accountId: 'acct', sourceMachineId: 'machine', engine: 'claude', actorId: 'admin', excludedMachineIds: [], now: 1_000_000 });
        expect(evicted).toContain('capacity-0');
        expect(getPendingDrain('capacity-0', 1_000_000)).toBeNull();
    });

    it('ranks online CLI-ready healthy-egress pinned machines by lowest active runs first', () => {
        const ranked = rankAuthorizedPinnedCandidates([
            {
                machineId: 'm-offline',
                hostOwnerId: 'owner-1',
                hostName: 'offline-host',
                isOnline: false,
                cliReady: true,
                egressBlocked: false,
                activeRuns: 0,
                lastActiveAt: 1000,
            },
            {
                machineId: 'm-busy',
                hostOwnerId: 'owner-1',
                hostName: 'busy-host',
                isOnline: true,
                cliReady: true,
                egressBlocked: false,
                activeRuns: 5,
                lastActiveAt: 2000,
            },
            {
                machineId: 'm-egress-bad',
                hostOwnerId: 'owner-1',
                hostName: 'blocked-host',
                isOnline: true,
                cliReady: true,
                egressBlocked: true,
                activeRuns: 0,
                lastActiveAt: 3000,
            },
            {
                machineId: 'm-no-cli',
                hostOwnerId: 'owner-1',
                hostName: 'nocli-host',
                isOnline: true,
                cliReady: false,
                egressBlocked: false,
                activeRuns: 0,
                lastActiveAt: 4000,
            },
            {
                machineId: 'm-best',
                hostOwnerId: 'owner-1',
                hostName: 'best-host',
                isOnline: true,
                cliReady: true,
                egressBlocked: false,
                activeRuns: 1,
                lastActiveAt: 1500,
            },
        ]);

        expect(ranked.map((r) => r.machineId)).toEqual(['m-best', 'm-busy', 'm-egress-bad', 'm-offline']);
        expect(ranked[0]).toMatchObject({ machineId: 'm-best', tier: 2, isOnline: true, clusterManaged: false });
        expect(ranked[3]).toMatchObject({ machineId: 'm-offline', tier: 4, isOnline: false });

        const onlineOnly = rankAuthorizedPinnedCandidates(
            [
                {
                    machineId: 'm-offline',
                    hostOwnerId: 'owner-1',
                    hostName: 'offline-host',
                    isOnline: false,
                    cliReady: true,
                    egressBlocked: false,
                    activeRuns: 0,
                    lastActiveAt: 1000,
                },
            ],
            { allowOfflineFallback: false },
        );
        expect(onlineOnly).toEqual([]);
    });

    it('preserves native thread id, advances lease, and only clears transient archive when explicitly requested', () => {
        const now = 1_760_000_000_000;
        const patchWithReset = buildSessionDrainMetadataPatch(
            {
                machineId: 'm-old',
                host: 'old-host',
                path: '/home/u/proj',
                claudeSessionId: 'claude-native-123',
                archivedBy: 'runner',
                archiveReason: 'stop',
                lifecycleState: 'archived',
            },
            {
                engine: 'claude',
                sourceMachineId: 'm-old',
                targetMachineId: 'm-new',
                targetHostName: 'new-host',
                targetClusterManaged: true,
                hasMatchingVault: true,
                leaseEpoch: 4,
                hasPriorHistory: true,
                clearTransientArchive: true,
                now,
            },
        );

        expect(patchWithReset.machineId).toBe('m-new');
        expect(patchWithReset.host).toBe('new-host');
        expect(patchWithReset.path).toBeUndefined();
        expect(patchWithReset.clusterManaged).toBe(true);
        expect(patchWithReset.clusterLeaseEpoch).toBe(4);
        expect(patchWithReset.clusterRebalancedFrom).toBe('m-old');
        expect(patchWithReset.clusterRebalancedAt).toBe(now);
        expect(patchWithReset.clusterRebalanceReason).toBe('machine_grant_revoked');
        expect(patchWithReset.lifecycleState).toBe('running');
        expect(patchWithReset.archivedBy).toBeUndefined();
        expect(patchWithReset.archiveReason).toBeUndefined();
        expect('claudeSessionId' in patchWithReset).toBe(false);
        expect('pendingHandoff' in patchWithReset).toBe(false);

        // Without clearTransientArchive (e.g. runner was not stopped by this drain),
        // existing archive/lifecycle fields are never overwritten or un-archived.
        const patchNoReset = buildSessionDrainMetadataPatch(
            {
                machineId: 'm-old',
                claudeSessionId: 'claude-native-123',
                archivedBy: 'user',
                lifecycleState: 'archived',
            },
            {
                engine: 'claude',
                sourceMachineId: 'm-old',
                targetMachineId: 'm-new',
                targetHostName: 'new-host',
                targetClusterManaged: true,
                hasMatchingVault: true,
                leaseEpoch: 5,
                hasPriorHistory: true,
                clearTransientArchive: false,
                now,
            },
        );
        expect('lifecycleState' in patchNoReset).toBe(false);
        expect('archivedBy' in patchNoReset).toBe(false);
        expect('archiveReason' in patchNoReset).toBe(false);
        expect(isSessionMetadataArchived({ lifecycleState: 'archived' })).toBe(true);
        expect(isSessionMetadataArchived({ archivedBy: 'user' })).toBe(true);
        expect(isSessionMetadataArchived({ lifecycleState: 'running' })).toBe(false);
    });

    it('archives stale native thread id and arms compiled pendingHandoff when draining a non-vault pinned session with history', () => {
        const now = 1_760_000_000_000;
        const patch = buildSessionDrainMetadataPatch(
            {
                machineId: 'm-old',
                host: 'old-win',
                agyConversationId: 'agy-conv-abc',
                engineThreadHistory: [{ engine: 'Claude Code', flavor: 'claude', id: 'c1', endedAt: 100 }],
            },
            {
                engine: 'agy',
                sourceMachineId: 'm-old',
                targetMachineId: 'm-new',
                targetHostName: 'new-linux',
                targetClusterManaged: false,
                hasMatchingVault: false,
                hasPriorHistory: true,
                fallbackBriefing: '[handoff from Antigravity]\n\nRecent conversation summary:\n\nUser: Ship v2.10.0',
                now,
            },
        );

        expect(patch.machineId).toBe('m-new');
        expect(patch.clusterManaged).toBeUndefined();
        expect(patch.agyConversationId).toBeUndefined();
        expect(patch.engineThreadHistory).toEqual([
            { engine: 'Claude Code', flavor: 'claude', id: 'c1', endedAt: 100 },
            { engine: 'Antigravity', flavor: 'agy', id: 'agy-conv-abc', endedAt: now },
        ]);
        expect(patch.pendingHandoff).toMatchObject({
            from: 'Antigravity',
            fromFlavor: 'agy',
            source: 'compiled',
            internalDrain: true,
            priorThread: { engine: 'Antigravity', id: 'agy-conv-abc' },
        });
    });

    it('does not arm pendingHandoff for brand-new empty sessions or overwrite an existing handoff', () => {
        const now = 1_760_000_000_000;
        const emptyPatch = buildSessionDrainMetadataPatch(
            { codexThreadId: 'codex-1' },
            {
                engine: 'codex',
                sourceMachineId: 'm-old',
                targetMachineId: 'm-new',
                targetHostName: 'new-host',
                targetClusterManaged: false,
                hasMatchingVault: false,
                hasPriorHistory: false,
                now,
            },
        );
        expect(emptyPatch.codexThreadId).toBeUndefined();
        expect(emptyPatch.pendingHandoff).toBeUndefined();

        const existingHandoffPatch = buildSessionDrainMetadataPatch(
            {
                claudeSessionId: 'c-1',
                pendingHandoff: { from: 'Codex', fromFlavor: 'codex', source: 'compiled', briefing: 'Keep me' },
            },
            {
                engine: 'claude',
                sourceMachineId: 'm-old',
                targetMachineId: 'm-new',
                targetHostName: 'new-host',
                targetClusterManaged: false,
                hasMatchingVault: false,
                hasPriorHistory: true,
                fallbackBriefing: 'Should not overwrite',
                now,
            },
        );
        expect(existingHandoffPatch.pendingHandoff).toBeUndefined();
    });

    it('retains completed group answers without reissuing bot instructions or internal text', () => {
        expect(extractReadableTurnText({
            role: 'user', meta: { sentFrom: 'dingtalk-group', displayText: 'original question' },
            content: { type: 'text', text: 'dispatch instructions and original question' },
        })).toEqual({ role: 'user', text: 'original question' });
        const content = { role: 'agent', turn: 'old', ev: { t: 'text', text: 'completed' } };
        expect(extractReadableTurnText({ role: 'session', content })).toEqual({ role: 'assistant', text: 'completed' });
        expect(extractReadableTurnText({ role: 'agent', content: { type: 'session', data: content } }))
            .toEqual({ role: 'assistant', text: 'completed' });
        expect(extractReadableTurnText({ role: 'session', content: { ...content, subagent: 'internal' } })).toBeNull();
        expect(extractReadableTurnText({ role: 'session', content: { ...content, ev: { ...content.ev, thinking: true } } })).toBeNull();
    });

    it('extracts readable user and agent turns while skipping internal handoff messages', () => {
        expect(extractReadableTurnText({ role: 'user', content: { type: 'text', text: 'Fix login bug' } }))
            .toEqual({ role: 'user', text: 'Fix login bug' });
        expect(extractReadableTurnText({
            role: 'user',
            meta: { displayText: '[handoff from Claude Code]' },
            content: { type: 'text', text: '[handoff from Claude Code]\n...' },
        })).toBeNull();
        expect(extractReadableTurnText({
            role: 'agent',
            content: { type: 'output', data: { message: { content: [{ type: 'text', text: 'Patched auth.' }] } } },
        })).toEqual({ role: 'assistant', text: 'Patched auth.' });
        expect(extractReadableTurnText({
            role: 'agent',
            content: { type: 'acp', data: { message: 'All tests passed.' } },
        })).toEqual({ role: 'assistant', text: 'All tests passed.' });

        const briefing = compileDrainHandoffBriefing({
            engine: 'claude',
            sourceHostLabel: 'work-win',
            turns: [
                { role: 'user', text: 'Fix login bug' },
                { role: 'assistant', text: 'Patched auth.' },
            ],
        });
        expect(briefing).toContain('[handoff from Claude Code]');
        expect(briefing).toContain('read_session_transcript');
        expect(briefing).toContain('[internal session drain]');
        expect(briefing).toContain('Do not reply to the handoff, repeat completed work, or dispatch prior tasks again');
        expect(briefing).toContain('User: Fix login bug');
        expect(briefing).toContain('Assistant: Patched auth.');
    });

    it('protects in-flight thinking turns with grace drain and triggers executor immediately on idle or disconnect', async () => {
        const calls: Array<{ entry: PendingSessionDrain; trigger: PendingDrainTrigger }> = [];
        setPendingDrainExecutor(async (entry, trigger) => {
            calls.push({ entry, trigger });
        });

        const now = Date.now();
        recordSessionActivitySample({ sessionId: 'sess-grace-1', accountId: 'acct-1', thinking: true, now });
        expect(isSessionCurrentlyThinking('sess-grace-1', now)).toBe(true);

        const first = registerPendingDrain({
            sessionId: 'sess-grace-1',
            accountId: 'acct-1',
            sourceMachineId: 'm-revoked',
            engine: 'claude',
            actorId: 'admin-1',
            excludedMachineIds: ['m-revoked'],
            now,
        });
        // Repeated revocations must NOT extend the original grace deadline.
        const second = registerPendingDrain({
            sessionId: 'sess-grace-1',
            accountId: 'acct-1',
            sourceMachineId: 'm-revoked',
            engine: 'claude',
            actorId: 'admin-1',
            excludedMachineIds: ['m-revoked-2'],
            now: now + 60_000,
        });
        expect(second.expiresAt).toBe(first.expiresAt);
        expect(second.excludedMachineIds).toEqual(expect.arrayContaining(['m-revoked', 'm-revoked-2']));

        const match = { accountId: 'acct-1', machineId: 'm-revoked', engine: 'claude' };
        expect(isActiveGraceDrain('sess-grace-1', match, now)).toBe(true);
        expect(isActiveGraceDrain('sess-grace-1', { ...match, machineId: 'm-other' }, now)).toBe(false);
        expect(hasPendingDrainMatch('sess-grace-1', match, now)).toBe(true);

        // Turn finishes -> triggers executor with 'idle' and removes from pending map.
        recordSessionActivitySample({ sessionId: 'sess-grace-1', accountId: 'acct-1', thinking: false, now: now + 1000 });
        expect(getPendingDrain('sess-grace-1', now + 1000)).toBeNull();
        expect(isActiveGraceDrain('sess-grace-1', match, now + 1000)).toBe(false);
        expect(calls).toHaveLength(1);
        expect(calls[0].trigger).toBe('idle');
        expect(calls[0].entry.sessionId).toBe('sess-grace-1');

        // Runner disconnects while thinking -> triggers executor with 'cleared'.
        recordSessionActivitySample({ sessionId: 'sess-grace-2', accountId: 'acct-1', thinking: true, now });
        registerPendingDrain({
            sessionId: 'sess-grace-2',
            accountId: 'acct-1',
            sourceMachineId: 'm-revoked',
            engine: 'agy',
            actorId: 'admin-1',
            excludedMachineIds: ['m-revoked'],
            now,
        });
        clearSessionTelemetrySample('sess-grace-2');
        expect(calls).toHaveLength(2);
        expect(calls[1].trigger).toBe('cleared');
        expect(calls[1].entry.sessionId).toBe('sess-grace-2');
    });

    it('keeps in-flight drain guard intact when clearPendingDrain is called and blocks new turns cleanly', () => {
        const now = Date.now();
        const entry = registerPendingDrain({
            sessionId: 'sess-grace-3',
            accountId: 'acct-1',
            sourceMachineId: 'm-revoked',
            engine: 'codex',
            actorId: 'admin-1',
            excludedMachineIds: ['m-revoked'],
            now,
        });
        expect(markDrainInFlight(entry)).toBe(true);
        expect(markDrainInFlight(entry)).toBe(false);
        clearPendingDrain('sess-grace-3');
        expect(isDrainInFlight('sess-grace-3')).toBe(true);
        // Still matches pending drain so new sends get 409 session_draining during rebind window,
        // while isActiveGraceDrain is false so old runner cannot keep executing.
        const match = { accountId: 'acct-1', machineId: 'm-revoked', engine: 'codex' };
        expect(hasPendingDrainMatch('sess-grace-3', match, now)).toBe(true);
        expect(isActiveGraceDrain('sess-grace-3', match, now)).toBe(false);

        clearDrainInFlight('sess-grace-3');
        expect(isDrainInFlight('sess-grace-3')).toBe(false);
        expect(hasPendingDrainMatch('sess-grace-3', match, now)).toBe(false);
    });

    it('merges drain summaries and detects non-empty summaries accurately', () => {
        const merged = mergeDrainSummaries(
            { drained: 2, deferredBusy: 1, stranded: 0, stoppedRunners: 2, targetMachineIds: ['m2'] },
            { drained: 1, deferredBusy: 0, stranded: 1, stoppedRunners: 1, targetMachineIds: ['m2', 'm3'] },
            null,
        );
        expect(merged).toEqual({
            drained: 3,
            deferredBusy: 1,
            stranded: 1,
            stoppedRunners: 3,
            targetMachineIds: ['m2', 'm3'],
        });
        expect(hasNonEmptyDrainSummary(merged)).toBe(true);
        expect(hasNonEmptyDrainSummary({ drained: 0, deferredBusy: 0, stranded: 0, stoppedRunners: 0, targetMachineIds: [] })).toBe(false);
    });

    it('bounds stranded thinking revocations with stopOnTurnEnd and 90s cap', () => {
        const now = Date.now();
        recordSessionActivitySample({ sessionId: 'sess-grace-1', accountId: 'acct-1', thinking: true, now });
        const entry = registerPendingDrain({
            sessionId: 'sess-grace-1',
            accountId: 'acct-1',
            sourceMachineId: 'm-revoked',
            engine: 'claude',
            actorId: 'admin-1',
            excludedMachineIds: ['m-revoked'],
            ttlMs: STRANDED_REVOCATION_THINKING_GRACE_MS,
            stopOnTurnEnd: true,
            now,
        });
        expect(entry.stopOnTurnEnd).toBe(true);
        expect(entry.expiresAt).toBe(now + 90_000);
        expect(isActiveGraceDrain('sess-grace-1', { accountId: 'acct-1', machineId: 'm-revoked', engine: 'claude' }, now)).toBe(true);
    });
});
