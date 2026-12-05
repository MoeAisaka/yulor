import { describe, expect, it } from 'vitest';
import type { Session } from '@/sync/storageTypes';
import {
    DEFAULT_MACHINE_TOTAL_CONCURRENCY_LIMIT,
    DEFAULT_OWNER_CONCURRENCY_LIMIT,
    DEFAULT_SHARED_ACCOUNT_CONCURRENCY_LIMIT,
    evaluateMachineConcurrency,
    parseConcurrencyLimitError,
} from './sessionConcurrency';

function makeSession(overrides: Partial<Session> & { id: string }): Session {
    const { metadata: metaOverrides, ...restOverrides } = overrides;
    return {
        seq: 1,
        createdAt: 1000,
        updatedAt: 1000,
        active: true,
        activeAt: 1000,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ...restOverrides,
        metadata: {
            path: '/workspace',
            host: 'workstation-1',
            machineId: 'm1',
            flavor: 'agy',
            ...(metaOverrides ?? {}),
        },
    } as Session;
}

describe('parseConcurrencyLimitError', () => {
    it('parses structured daemon wire tags cleanly', () => {
        const parsed = parseConcurrencyLimitError(
            '[CONCURRENCY_LIMIT:account:6/6] 当前账号在此设备的活跃会话已达并发上限（6/6），请先归档无用的旧会话后再试。',
        );
        expect(parsed).toEqual({
            scope: 'account',
            current: 6,
            limit: 6,
            message: '当前账号在此设备的活跃会话已达并发上限（6/6），请先归档无用的旧会话后再试。',
        });
    });

    it('parses server HTTP 409 concurrency_limit errors without internal prefix', () => {
        const parsed = parseConcurrencyLimitError(
            '当前设备的活跃会话总数已达并发上限（30/30），请先归档无用的旧会话后再试。',
            'concurrency_limit',
        );
        expect(parsed).toEqual({
            scope: 'machine',
            current: 30,
            limit: 30,
            message: '当前设备的活跃会话总数已达并发上限（30/30），请先归档无用的旧会话后再试。',
        });
    });

    it('preserves scope and counts from rawErrorMessage even when displayed message is localized', () => {
        const parsed = parseConcurrencyLimitError(
            'Active session concurrency limit reached; archive unused sessions first to free slots and memory',
            'concurrency_limit',
            '当前设备的活跃会话总数已达并发上限（30/30），请先归档无用的旧会话后再试。',
        );
        expect(parsed).toEqual({
            scope: 'machine',
            current: 30,
            limit: 30,
            message: 'Active session concurrency limit reached; archive unused sessions first to free slots and memory',
        });
    });

    it('prefers structured server concurrency payload when provided', () => {
        const parsed = parseConcurrencyLimitError(
            'Active session concurrency limit reached',
            'concurrency_limit',
            undefined,
            { scope: 'machine', current: 30, limit: 30 },
        );
        expect(parsed).toEqual({
            scope: 'machine',
            current: 30,
            limit: 30,
            message: 'Active session concurrency limit reached',
        });
    });

    it('returns null for unrelated errors', () => {
        expect(parseConcurrencyLimitError('Machine is offline', 'agent_unavailable')).toBeNull();
    });
});

describe('evaluateMachineConcurrency', () => {
    it('defaults to unlimited (0/0/0) and flags atLimit accurately when explicit caps are advertised', () => {
        expect(DEFAULT_SHARED_ACCOUNT_CONCURRENCY_LIMIT).toBe(0);
        expect(DEFAULT_OWNER_CONCURRENCY_LIMIT).toBe(0);
        expect(DEFAULT_MACHINE_TOTAL_CONCURRENCY_LIMIT).toBe(0);

        const sessions = [
            makeSession({ id: 's1', updatedAt: 500, thinking: false }),
            makeSession({ id: 's2', updatedAt: 100, thinking: false }),
            makeSession({ id: 's3', updatedAt: 50, thinking: true }),
            makeSession({ id: 's4', updatedAt: 200, thinking: false }),
            makeSession({ id: 's5', updatedAt: 300, thinking: false }),
            makeSession({ id: 's6', updatedAt: 400, thinking: false }),
            // Archived, offline, shared-from-other, side-chat, and other-machine sessions must NOT count
            makeSession({ id: 'archived', metadata: { path: '/w', host: 'h', machineId: 'm1', lifecycleState: 'archived' } }),
            makeSession({ id: 'offline', active: false }),
            makeSession({ id: 'shared-in', shared: true }),
            makeSession({ id: 'side', metadata: { path: '/w', host: 'h', machineId: 'm1', isSideChat: true } }),
            makeSession({ id: 'other-machine', metadata: { path: '/w', host: 'h', machineId: 'm2' } }),
        ];

        const defaultOwnerEval = evaluateMachineConcurrency({
            machineId: 'm1',
            sessions,
            isSharedMachine: false,
        });
        expect(defaultOwnerEval.activeCount).toBe(6);
        expect(defaultOwnerEval.limit).toBe(0);
        expect(defaultOwnerEval.atLimit).toBe(false);

        const sharedEval = evaluateMachineConcurrency({
            machineId: 'm1',
            sessions,
            isSharedMachine: true,
            sharedMachine: { concurrencyLimits: { accountLimit: 6, machineTotalLimit: 30 } },
        });
        expect(sharedEval.activeCount).toBe(6);
        expect(sharedEval.limit).toBe(6);
        expect(sharedEval.atLimit).toBe(true);
        // Idle oldest first (s2@100 -> s4@200 -> s5@300 -> s6@400 -> s1@500), busy s3 last
        expect(sharedEval.archivableSessions.map((s) => s.id)).toEqual(['s2', 's4', 's5', 's6', 's1', 's3']);

        const ownerEval = evaluateMachineConcurrency({
            machineId: 'm1',
            sessions,
            isSharedMachine: false,
            machineMetadata: {
                host: 'workstation-1',
                homeDir: '/home/owner',
                concurrencyLimits: { sharedAccount: 6, owner: 12, machineTotal: 30 },
            } as any,
        });
        expect(ownerEval.activeCount).toBe(6);
        expect(ownerEval.limit).toBe(12);
        expect(ownerEval.atLimit).toBe(false);
    });

    it('honors machine-advertised custom limits including 0 (unlimited)', () => {
        const sessions = [makeSession({ id: 's1' }), makeSession({ id: 's2' })];
        const unlimited = evaluateMachineConcurrency({
            machineId: 'm1',
            sessions,
            isSharedMachine: true,
            sharedMachine: { concurrencyLimits: { accountLimit: 0, machineTotalLimit: 0 } },
        });
        expect(unlimited.atLimit).toBe(false);
    });
});
