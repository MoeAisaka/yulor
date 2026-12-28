import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    claimConfidentialCleanupMarker,
    clearConfidentialCleanupMarker,
    hasLocalConfidentialTranscript,
    isConfidentialSessionMetadata,
    recordConfidentialCleanupMarker,
    scrubConfidentialLocalTranscript,
    scrubConfidentialSessionTargets,
    sweepStaleConfidentialLocalTranscripts,
} from './confidentialCleanup';
import { isMetadataPeerIsolated } from '@/daemon/peerSessionAwareness';
import { CONFIDENTIAL_EXCLUDED_TOOL_NAMES, QUICK_ASK_ALLOWED_TOOL_NAMES } from '@/claude/utils/startHappyServer';
import { AttentionNotifier } from '@/modules/attention/attentionEvents';

describe('Confidential session CLI hygiene & attention requestId', () => {
    let tempDir = '';

    afterEach(() => {
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
        tempDir = '';
        vi.useRealTimers();
    });

    it('identifies confidential metadata and isolates it from peer awareness and cross-session tools', () => {
        expect(isConfidentialSessionMetadata({ confidential: { mode: 'executive' } })).toBe(true);
        expect(isConfidentialSessionMetadata({ confidential: true })).toBe(true);
        expect(isConfidentialSessionMetadata({ confidential: { mode: 'other' } })).toBe(false);
        expect(isConfidentialSessionMetadata({})).toBe(false);

        expect(isMetadataPeerIsolated({ confidential: { mode: 'executive' } } as any)).toBe(true);
        expect(QUICK_ASK_ALLOWED_TOOL_NAMES.has('manage_feedback')).toBe(true);
        expect(CONFIDENTIAL_EXCLUDED_TOOL_NAMES.has('team_liaison')).toBe(true);
        expect(CONFIDENTIAL_EXCLUDED_TOOL_NAMES.has('read_session_transcript')).toBe(true);
        expect(CONFIDENTIAL_EXCLUDED_TOOL_NAMES.has('manage_lan_ssh')).toBe(true);
    });

    it('scrubs ALL agy artifacts (brain, conversations db/wal/shm/pb, annotations pbtxt), Claude project JSONL, and Codex rollout JSONL without touching siblings', () => {
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-cli-conf-'));

        // 1) Antigravity layout
        const agyRoot = join(tempDir, 'agy');
        const targetBrain = join(agyRoot, 'brain', 'conv-secret-12345');
        const siblingBrain = join(agyRoot, 'brain', 'conv-normal-67890');
        const convDir = join(agyRoot, 'conversations');
        const annDir = join(agyRoot, 'annotations');
        mkdirSync(targetBrain, { recursive: true });
        mkdirSync(siblingBrain, { recursive: true });
        mkdirSync(convDir, { recursive: true });
        mkdirSync(annDir, { recursive: true });
        writeFileSync(join(targetBrain, 'transcript.jsonl'), '{"secret":"boss-plan"}\n');
        writeFileSync(join(siblingBrain, 'transcript.jsonl'), '{"normal":"keep"}\n');
        for (const suffix of ['.db', '.db-wal', '.db-shm', '.pb']) {
            writeFileSync(join(convDir, `conv-secret-12345${suffix}`), 'secret');
            writeFileSync(join(convDir, `conv-normal-67890${suffix}`), 'keep');
        }
        writeFileSync(join(annDir, 'conv-secret-12345.pbtxt'), 'secret');
        writeFileSync(join(annDir, 'conv-normal-67890.pbtxt'), 'keep');

        // Path traversal is rejected safely
        const traversal = scrubConfidentialLocalTranscript({
            engine: 'agy',
            conversationId: '../brain',
            agyAppDataDir: agyRoot,
        });
        expect(traversal.removedPaths).toEqual([]);
        expect(existsSync(targetBrain)).toBe(true);

        const agyRes = scrubConfidentialLocalTranscript({
            engine: 'agy',
            conversationId: 'conv-secret-12345',
            agyAppDataDir: agyRoot,
        });
        expect(agyRes.removedPaths).toHaveLength(6);
        expect(existsSync(targetBrain)).toBe(false);
        expect(existsSync(join(convDir, 'conv-secret-12345.db'))).toBe(false);
        expect(existsSync(join(convDir, 'conv-secret-12345.db-wal'))).toBe(false);
        expect(existsSync(join(convDir, 'conv-secret-12345.db-shm'))).toBe(false);
        expect(existsSync(join(convDir, 'conv-secret-12345.pb'))).toBe(false);
        expect(existsSync(join(annDir, 'conv-secret-12345.pbtxt'))).toBe(false);
        // Sibling untouched
        expect(existsSync(siblingBrain)).toBe(true);
        expect(existsSync(join(convDir, 'conv-normal-67890.db'))).toBe(true);
        expect(existsSync(join(annDir, 'conv-normal-67890.pbtxt'))).toBe(true);

        // 2) Claude project JSONL + sidecar folder (`subagents/*.jsonl`, `tool-results/*`)
        const claudeRoot = join(tempDir, 'claude');
        const claudeProj = join(claudeRoot, 'projects', '-tmp-workspace');
        const claudeSidecarSub = join(claudeProj, 'claude-sess-99999', 'subagents');
        const claudeSidecarTools = join(claudeProj, 'claude-sess-99999', 'tool-results');
        const claudeKeepSidecar = join(claudeProj, 'claude-normal-11111', 'subagents');
        mkdirSync(claudeSidecarSub, { recursive: true });
        mkdirSync(claudeSidecarTools, { recursive: true });
        mkdirSync(claudeKeepSidecar, { recursive: true });
        const claudeSecret = join(claudeProj, 'claude-sess-99999.jsonl');
        const claudeKeep = join(claudeProj, 'claude-normal-11111.jsonl');
        writeFileSync(claudeSecret, '{"secret":"claude"}\n');
        writeFileSync(join(claudeSidecarSub, 'sub-1.jsonl'), '{"secret":"subagent"}\n');
        writeFileSync(join(claudeSidecarTools, 'tool-1.txt'), 'secret-tool-output');
        writeFileSync(claudeKeep, '{"normal":"keep"}\n');
        writeFileSync(join(claudeKeepSidecar, 'keep.jsonl'), '{"normal":"keep"}\n');

        const claudeRes = scrubConfidentialLocalTranscript({
            engine: 'claude',
            claudeSessionId: 'claude-sess-99999',
            claudeConfigDir: claudeRoot,
        });
        expect(claudeRes.removedPaths).toContain(claudeSecret);
        expect(claudeRes.removedPaths).toContain(join(claudeProj, 'claude-sess-99999'));
        expect(existsSync(claudeSecret)).toBe(false);
        expect(existsSync(join(claudeProj, 'claude-sess-99999'))).toBe(false);
        expect(existsSync(claudeKeep)).toBe(true);
        expect(existsSync(join(claudeKeepSidecar, 'keep.jsonl'))).toBe(true);

        // 3) Codex rollout JSONL
        const codexRoot = join(tempDir, 'codex');
        const codexDay = join(codexRoot, 'sessions', '2026', '12', '28');
        mkdirSync(codexDay, { recursive: true });
        const codexSecret = join(codexDay, 'rollout-2026-12-28T00-00-00-thread-secret-777.jsonl');
        const codexKeep = join(codexDay, 'rollout-2026-12-28T00-00-00-thread-normal-888.jsonl');
        writeFileSync(codexSecret, '{"secret":"codex"}\n');
        writeFileSync(codexKeep, '{"normal":"keep"}\n');

        const codexRes = scrubConfidentialLocalTranscript({
            engine: 'codex',
            codexThreadId: 'thread-secret-777',
            codexHomeDir: codexRoot,
        });
        expect(codexRes.removedPaths).toEqual([codexSecret]);
        expect(existsSync(codexSecret)).toBe(false);
        expect(existsSync(codexKeep)).toBe(true);

        // 4) Explicit transcriptFilePath requires matching allowedRootDir containment
        const outsideJsonl = join(tempDir, 'outside-secret.jsonl');
        writeFileSync(outsideJsonl, '{"x":1}\n');
        expect(scrubConfidentialLocalTranscript({
            engine: 'claude',
            transcriptFilePath: outsideJsonl,
            allowedRootDir: claudeRoot,
        }).removedPaths).toEqual([]);
        expect(existsSync(outsideJsonl)).toBe(true);
        expect(scrubConfidentialLocalTranscript({
            engine: 'claude',
            transcriptFilePath: outsideJsonl,
            allowedRootDir: tempDir,
        }).removedPaths).toEqual([outsideJsonl]);
        expect(existsSync(outsideJsonl)).toBe(false);
    });

    it('sweeps orphaned confidential transcripts left by crashed processes while leaving live PIDs untouched', () => {
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-cli-sweep-'));
        const lmcHome = join(tempDir, 'lmc-home');
        const agyRoot = join(tempDir, 'agy');
        const deadBrain = join(agyRoot, 'brain', 'conv-crashed-1234');
        const aliveBrain = join(agyRoot, 'brain', 'conv-running-5678');
        mkdirSync(deadBrain, { recursive: true });
        mkdirSync(aliveBrain, { recursive: true });
        writeFileSync(join(deadBrain, 'transcript.jsonl'), 'crashed-secret');
        writeFileSync(join(aliveBrain, 'transcript.jsonl'), 'running-secret');

        // Alive marker written by current process PID
        recordConfidentialCleanupMarker(lmcHome, 'sess-alive-1234', {
            engine: 'agy',
            conversationId: 'conv-running-5678',
            agyAppDataDir: agyRoot,
        });
        // Dead PID marker (PID 99999999)
        const markerFile = join(lmcHome, 'confidential-markers', 'sess-dead-1234.json');
        writeFileSync(markerFile, JSON.stringify({
            pid: 99_999_999,
            updatedAt: Date.now() - 60_000,
            target: {
                engine: 'agy',
                conversationId: 'conv-crashed-1234',
                agyAppDataDir: agyRoot,
            },
        }));

        const swept = sweepStaleConfidentialLocalTranscripts(lmcHome);
        expect(swept.sweptMarkers).toBe(1);
        expect(existsSync(deadBrain)).toBe(false);
        expect(existsSync(markerFile)).toBe(false);
        expect(existsSync(aliveBrain)).toBe(true);

        // Refresh handoff protection (P1-A): dead PID with handoff marker MUST survive own replacement sweep AND peer sweeps within grace window
        const refreshBrain = join(agyRoot, 'brain', 'conv-refresh-9999');
        mkdirSync(refreshBrain, { recursive: true });
        writeFileSync(join(refreshBrain, 'transcript.jsonl'), 'refresh-db');
        const handoffMarker = join(lmcHome, 'confidential-markers', 'sess-refresh-9999.json');
        const now = Date.now();
        writeFileSync(handoffMarker, JSON.stringify({
            pid: 99_999_998,
            updatedAt: now,
            handoff: true,
            handoffExpiresAt: now + 90_000,
            target: {
                engine: 'agy',
                conversationId: 'conv-refresh-9999',
                agyAppDataDir: agyRoot,
            },
        }));
        // Own replacement sweeps excluding its own sessionId -> DB preserved
        expect(sweepStaleConfidentialLocalTranscripts(lmcHome, { excludeSessionId: 'sess-refresh-9999', nowMs: now + 1_000 }).sweptMarkers).toBe(0);
        expect(existsSync(refreshBrain)).toBe(true);
        // Another concurrent session sweeps during grace period -> DB preserved
        expect(sweepStaleConfidentialLocalTranscripts(lmcHome, { excludeSessionId: 'sess-other-1111', nowMs: now + 10_000 }).sweptMarkers).toBe(0);
        expect(existsSync(refreshBrain)).toBe(true);
        // Once past grace window with dead PID -> abandoned refresh IS swept cleanly
        expect(sweepStaleConfidentialLocalTranscripts(lmcHome, { nowMs: now + 120_000 }).sweptMarkers).toBe(1);
        expect(existsSync(refreshBrain)).toBe(false);

        clearConfidentialCleanupMarker(lmcHome, 'sess-alive-1234');
        expect(existsSync(join(lmcHome, 'confidential-markers', 'sess-alive-1234.json'))).toBe(false);
    });

    it('merges multiple native IDs per session and scrubs prior-engine transcripts on engine switch (P2-2)', () => {
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-cli-multi-'));
        const lmcHome = join(tempDir, 'lmc-home');
        const agyRoot = join(tempDir, 'agy');
        const claudeRoot = join(tempDir, 'claude');
        const agyBrain = join(agyRoot, 'brain', 'conv-agy-orig-001');
        const claudeProj = join(claudeRoot, 'projects', '-tmp-exec');
        mkdirSync(agyBrain, { recursive: true });
        mkdirSync(claudeProj, { recursive: true });
        writeFileSync(join(agyBrain, 'transcript.jsonl'), 'agy-secret');
        const claude1 = join(claudeProj, 'claude-id-first-001.jsonl');
        const claude2 = join(claudeProj, 'claude-id-second-002.jsonl');
        writeFileSync(claude1, 'claude-secret-1');
        writeFileSync(claude2, 'claude-secret-2');

        // 1) agy starts and hands off for engine switch to claude
        recordConfidentialCleanupMarker(lmcHome, 'sess-switch-9001', {
            engine: 'agy',
            conversationId: 'conv-agy-orig-001',
            agyAppDataDir: agyRoot,
        }, { handoff: true });

        // 2) claude claims the session marker -> prior agy transcript is immediately scrubbed!
        const claimed = claimConfidentialCleanupMarker(lmcHome, 'sess-switch-9001', 'claude');
        expect(claimed.scrubbedOtherPaths).toContain(agyBrain);
        expect(existsSync(agyBrain)).toBe(false);

        // 3) claude rotates across two native session IDs within the same confidential session
        recordConfidentialCleanupMarker(lmcHome, 'sess-switch-9001', {
            engine: 'claude',
            claudeSessionId: 'claude-id-first-001',
            claudeConfigDir: claudeRoot,
        });
        recordConfidentialCleanupMarker(lmcHome, 'sess-switch-9001', {
            engine: 'claude',
            claudeSessionId: 'claude-id-second-002',
            claudeConfigDir: claudeRoot,
        });

        // 4) Finalize scrubs BOTH claude IDs (not just the latest!) and removes the marker
        expect(hasLocalConfidentialTranscript({ engine: 'claude', claudeSessionId: 'claude-id-second-002', claudeConfigDir: claudeRoot })).toBe(true);
        const finalRes = scrubConfidentialSessionTargets(lmcHome, 'sess-switch-9001', {
            engine: 'claude',
            claudeSessionId: 'claude-id-second-002',
            claudeConfigDir: claudeRoot,
        });
        expect(finalRes.removedPaths).toContain(claude1);
        expect(finalRes.removedPaths).toContain(claude2);
        expect(existsSync(claude1)).toBe(false);
        expect(existsSync(claude2)).toBe(false);
        expect(hasLocalConfidentialTranscript({ engine: 'claude', claudeSessionId: 'claude-id-second-002', claudeConfigDir: claudeRoot })).toBe(false);
    });

    it('forwards requestId in AttentionNotifier events for exact DingTalk card binding', async () => {
        vi.useFakeTimers();
        const sent: Array<{ kind: string; requestId?: string }> = [];
        const notifier = new AttentionNotifier({
            title: () => 'Test',
            delayMs: 100,
            send: async (event) => { sent.push({ kind: event.kind, requestId: event.requestId }); },
        });
        notifier.pending('req-42', { kind: 'permission', what: 'tool_permission', name: 'Bash', requestId: 'req-42' });
        await vi.advanceTimersByTimeAsync(150);
        expect(sent).toEqual([{ kind: 'permission', requestId: 'req-42' }]);
        notifier.stop();
    });
});
