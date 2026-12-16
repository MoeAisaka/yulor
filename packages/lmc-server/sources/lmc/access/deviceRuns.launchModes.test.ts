import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    buildSharedSwitchMetadataPatch,
    resolveSharedRuntimeLaunchModes,
    sanitizeInteractiveSessionPolicyFields,
} from './deviceRuns';
import { memberPolicyStore } from './memberPolicies';

describe('resolveSharedRuntimeLaunchModes', () => {
    it('prefers live decrypted metadata picks over initial sharedLaunch values on refresh/resume', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            {
                modelMode: 'gemini-4-neon',
                effortLevel: 'high',
                permissionMode: 'bypassPermissions',
                fastMode: false,
            },
            {
                modelMode: 'gemini-4-argon',
                effortLevel: 'low',
                permissionMode: 'default',
                fastMode: true,
            },
        );
        expect(resolved).toEqual({
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'bypassPermissions',
            fastMode: false,
        });
    });

    it('falls back to initial sharedLaunch values when metadata has not yet recorded mode fields', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            { flavor: 'claude', sharedDevice: true },
            {
                modelMode: 'claude-opus-5-5',
                effortLevel: 'max',
                permissionMode: 'default',
                fastMode: true,
            },
        );
        expect(resolved).toEqual({
            modelMode: 'claude-opus-5-5',
            effortLevel: 'max',
            permissionMode: 'default',
            fastMode: true,
        });
    });

    it('honors explicit null resets in metadata instead of resurrecting stale sharedLaunch values', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            {
                modelMode: 'claude-opus-5-5',
                effortLevel: null,
                fastMode: null,
            },
            {
                modelMode: 'claude-sonnet-5-5',
                effortLevel: 'high',
                fastMode: true,
            },
        );
        expect(resolved).toEqual({
            modelMode: 'claude-opus-5-5',
            fastMode: false,
        });
    });

    it('filters invalid permission modes fail-closed while falling back to valid launch mode', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            { permissionMode: 'invalid-mode' },
            { permissionMode: 'bypassPermissions' },
        );
        expect(resolved).toEqual({
            permissionMode: 'bypassPermissions',
            fastMode: false,
        });
    });
});

describe('buildSharedSwitchMetadataPatch', () => {
    it('arms pendingHandoff, clears only target native id, updates launch modes, and builds full rollbackPatch', () => {
        const currentMeta: Record<string, unknown> = {
            flavor: 'agy',
            agyConversationId: 'conv-agy-1',
            claudeSessionId: 'stale-claude-0',
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'yolo',
            sharedLaunch: { project: 'demo', modelMode: 'gemini-4-neon', effortLevel: 'high', permissionMode: 'yolo' },
            clusterManaged: true,
            clusterLeaseEpoch: 3,
        };
        const { nextMeta, rollbackPatch } = buildSharedSwitchMetadataPatch(currentMeta, {
            fromEngine: 'agy',
            toEngine: 'claude',
            modelMode: 'claude-opus-5-5',
            permissionMode: 'bypassPermissions',
            fallbackBriefing: '## Goal\nContinue work on Claude',
            now: 1_700_000_000_000,
        });

        // Keeps `flavor` as outgoing engine so arriving runner detects switched=true.
        expect(nextMeta.flavor).toBe('agy');
        // Keeps outgoing native ID intact for rollback while clearing stale target ID.
        expect(nextMeta.agyConversationId).toBe('conv-agy-1');
        expect(nextMeta.claudeSessionId).toBeUndefined();
        expect(nextMeta.modelMode).toBe('claude-opus-5-5');
        expect(nextMeta.effortLevel).toBeNull();
        expect(nextMeta.permissionMode).toBe('bypassPermissions');
        expect(nextMeta.sharedLaunch).toEqual({
            project: 'demo',
            modelMode: 'claude-opus-5-5',
            effortLevel: null,
            permissionMode: 'bypassPermissions',
        });
        expect(nextMeta.clusterLeaseEpoch).toBe(4);
        expect(nextMeta.sessionConfigState).toBe('verifying');
        expect(nextMeta.engineThreadHistory).toEqual([
            { engine: 'Antigravity', flavor: 'agy', id: 'conv-agy-1', endedAt: 1_700_000_000_000 },
        ]);
        expect(nextMeta.pendingHandoff).toEqual({
            from: 'Antigravity',
            fromFlavor: 'agy',
            source: 'compiled',
            briefing: '## Goal\nContinue work on Claude',
            priorThread: { engine: 'Antigravity', id: 'conv-agy-1' },
        });
        expect(rollbackPatch).toMatchObject({
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'yolo',
            claudeSessionId: 'stale-claude-0',
            clusterLeaseEpoch: 3,
            pendingHandoff: undefined,
        });
    });

    it('falls back to default briefing when empty and ignores invalid permissionMode fail-closed', () => {
        const { nextMeta } = buildSharedSwitchMetadataPatch(
            { flavor: 'claude', permissionMode: 'default' },
            {
                fromEngine: 'claude',
                toEngine: 'agy',
                modelMode: 'gemini-4-neon',
                permissionMode: 'not-a-valid-mode',
                fallbackBriefing: '   ',
                now: 1_700_000_000_000,
            },
        );
        expect(nextMeta.permissionMode).toBe('default');
        expect((nextMeta.pendingHandoff as { briefing?: string }).briefing).toContain('read_session_transcript');
    });

    it('updates host placement and rollbackPatch cleanly when relocating across hosts during switch-engine', () => {
        const { nextMeta, rollbackPatch } = buildSharedSwitchMetadataPatch(
            {
                flavor: 'claude',
                machineId: 'm-revoked',
                host: 'node-a',
                clusterManaged: false,
                claudeSessionId: 'claude-prev-1',
            },
            {
                fromEngine: 'claude',
                toEngine: 'agy',
                modelMode: 'gemini-4-neon',
                fallbackBriefing: 'Compiled prior turns',
                relocation: {
                    targetMachineId: 'm-healthy',
                    targetHostName: 'node-b',
                    targetClusterManaged: true,
                    leaseEpoch: 5,
                },
                now: 1_700_000_000_000,
            },
        );
        expect(nextMeta).toMatchObject({
            flavor: 'claude',
            machineId: 'm-healthy',
            host: 'node-b',
            clusterManaged: true,
            clusterLeaseEpoch: 5,
            clusterRebalancedFrom: 'm-revoked',
            clusterRebalanceReason: 'engine_switch_relocate',
            modelMode: 'gemini-4-neon',
        });
        expect(rollbackPatch).toMatchObject({
            machineId: 'm-revoked',
            host: 'node-a',
            clusterManaged: false,
        });
    });
});

describe('sanitizeInteractiveSessionPolicyFields', () => {
    const prevDataDir = process.env.DATA_DIR;
    let tempDir = '';

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-sanitize-policy-'));
        process.env.DATA_DIR = tempDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('strips revoked/worker-only interactive model, effort, fastMode, and sharedLaunch while preserving worker & admin sessions', () => {
        memberPolicyStore.set('acct-1', {
            modelPolicy: {
                allowedModels: { claude: ['claude-sonnet-5-5'] },
                workerOnlyModels: { claude: ['claude-opus-5-5'] },
                allowedEffortLevels: ['low', 'medium'],
                allowFastMode: false,
            },
        }, 'acct-admin');

        const interactive = sanitizeInteractiveSessionPolicyFields(
            {
                flavor: 'claude',
                modelMode: 'claude-opus-5-5',
                effortLevel: 'high',
                fastMode: true,
                sharedLaunch: { modelMode: 'claude-opus-5-5', effortLevel: 'high', permissionMode: 'default' },
            },
            'acct-1',
            'member',
            'claude',
        );
        expect(interactive.changed).toBe(true);
        expect(interactive.nextMeta.modelMode).toBeUndefined();
        expect(interactive.nextMeta.effortLevel).toBeUndefined();
        expect(interactive.nextMeta.fastMode).toBe(false);
        expect(interactive.nextMeta.sharedLaunch).toEqual({ permissionMode: 'default' });

        // Genuine worker session is left untouched by interactive sanitizer.
        const worker = sanitizeInteractiveSessionPolicyFields(
            {
                flavor: 'claude',
                modelMode: 'claude-opus-5-5',
                orchestration: { role: 'worker', hub: { sessionId: 'hub-1' } },
            },
            'acct-1',
            'member',
            'claude',
        );
        expect(worker.changed).toBe(false);
        expect(worker.nextMeta.modelMode).toBe('claude-opus-5-5');

        // Admin is never restricted.
        const admin = sanitizeInteractiveSessionPolicyFields(
            { flavor: 'claude', modelMode: 'claude-opus-5-5', fastMode: true },
            'acct-1',
            'admin',
            'claude',
        );
        expect(admin.changed).toBe(false);
    });

    it('preserves auto permissionMode in resolveSharedRuntimeLaunchModes instead of escalating back to bypassPermissions', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            { permissionMode: 'auto' },
            { permissionMode: 'bypassPermissions' },
        );
        expect(resolved.permissionMode).toBe('auto');
    });
});
