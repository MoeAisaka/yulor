import { describe, expect, it, vi } from 'vitest';
import { MetadataSchema, type Machine, type Session } from '@/sync/storageTypes';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    AppState: { currentState: 'active' },
}));
vi.mock('expo-notifications', () => ({
    scheduleNotificationAsync: vi.fn(async () => 'id-1'),
}));
vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

import { isHiddenSpecialistSession } from './specialistSessionVisibility';
import { buildDeviceEngineGroups, collectArchivedSessions } from './deviceEngineGroups';
import { partitionSessionsByAccount } from './accountSessionGroups';
import { isStageManagerEligible, selectStageManagerSessions } from './stageManagerSessions';
import { collectRecentTargets } from './recentTargets';
import { isEligibleLiaisonSession } from './liaisonMessage';
import { resolveLoungeExit } from './briefingsViewModel';
import { collectCompletedSessionsForNotification } from '../sessionCompletionNotifications';
import { selectEligibleHubSessions } from '@/components/lmc/missionsViewModel';
import { buildReflectRecap } from './reflectRecap';
import { detectSessionSchedules } from './scheduledRoutines';

function makeSession(id: string, overrides: Omit<Partial<Session>, 'metadata'> & { metadata?: Record<string, unknown> } = {}): Session {
    return {
        id,
        seq: 5,
        createdAt: 1000,
        updatedAt: 2000,
        active: true,
        activeAt: 2000,
        presence: 'online',
        thinking: false,
        thinkingAt: 0,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        ...overrides,
        metadata: {
            path: '/srv/work/repo',
            host: 'host-a',
            machineId: 'm1',
            flavor: 'agy',
            name: id,
            ...(overrides.metadata ?? {}),
        } as Session['metadata'],
    };
}

const machine: Machine = {
    id: 'm1',
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    active: true,
    activeAt: 1,
    metadata: { host: 'host-a', platform: 'linux', happyCliVersion: '1.2.360', happyHomeDir: '/h', homeDir: '/h' },
    metadataVersion: 1,
    daemonState: null,
    daemonStateVersion: 1,
};

describe('isHiddenSpecialistSession & daily workspace decluttering', () => {
    it('detects specialist sessions strictly via non-empty specialistId or runId', () => {
        expect(isHiddenSpecialistSession(null)).toBe(false);
        expect(isHiddenSpecialistSession({ metadata: null })).toBe(false);
        expect(isHiddenSpecialistSession({ metadata: { specialist: null } })).toBe(false);
        expect(isHiddenSpecialistSession({ metadata: { specialist: {} } })).toBe(false);
        expect(isHiddenSpecialistSession({ metadata: { specialist: { specialistId: '   ', runId: '' } } })).toBe(false);
        expect(isHiddenSpecialistSession({
            metadata: { specialist: { specialistId: 'sp_spec0000001', runId: 'sr_1234567890ab', permissionMode: 'read-only' } },
        })).toBe(true);
        expect(isHiddenSpecialistSession({ metadata: { specialist: { runId: 'sr_only123456' } } })).toBe(true);
    });

    it('hides active and archived specialist sessions from device groups, archived lists, and account partitions', () => {
        const normal = makeSession('normal-1', { updatedAt: 1000 });
        const specialistActive = makeSession('spec-active', {
            updatedAt: 5000,
            metadata: {
                name: '[Specialist] Scheduled patrol',
                specialist: { specialistId: 'sp_spec0000001', runId: 'sr_9fa96bb1c33b568a', permissionMode: 'read-only' },
            },
        });
        const specialistArchived = makeSession('spec-archived', {
            active: false,
            updatedAt: 4000,
            metadata: {
                lifecycleState: 'archived',
                specialist: { specialistId: 'sp_spec0000001', runId: 'sr_e632b421e50df058', permissionMode: 'read-only' },
            },
        });
        const normalArchived = makeSession('normal-arch', {
            active: false,
            metadata: { lifecycleState: 'archived' },
        });

        const groups = buildDeviceEngineGroups([normal, specialistActive, specialistArchived, normalArchived], [machine]);
        const listedIds = groups.flatMap((g) => g.engines.flatMap((e) => e.sessions.map((s) => s.id)));
        expect(listedIds).toEqual(['normal-1']);

        const archived = collectArchivedSessions([normal, specialistActive, specialistArchived, normalArchived]);
        expect(archived.map((s) => s.id)).toEqual(['normal-arch']);

        const partitioned = partitionSessionsByAccount({
            sessions: [normal, specialistActive, specialistArchived, normalArchived],
            isAdmin: true,
            groupByAccount: true,
            currentAccountId: 'acct-admin',
            outboundGrantsBySessionId: {},
            memberNameById: {},
            unknownAccountLabel: 'Unknown',
            splitHubs: false,
        });
        expect(partitioned.ownRest.map((s) => s.id)).toEqual(['normal-1']);
        expect(partitioned.ownArchived.map((s) => s.id)).toEqual(['normal-arch']);
    });

    it('excludes specialist sessions from stage manager rail, recent targets, liaison eligibility, lounge exit fallback, and completion notifications', () => {
        const normal = makeSession('normal-1', { updatedAt: 2000, metadata: { path: '/work/mine' } });
        const specialist = makeSession('spec-1', {
            updatedAt: 9000,
            metadata: {
                path: '/srv/work/repo',
                specialist: { specialistId: 'sp_spec0000001', runId: 'sr_9fa96bb1c33b568a', permissionMode: 'read-only' },
            },
        });

        expect(isStageManagerEligible(specialist)).toBe(false);
        const stage = selectStageManagerSessions({ sessions: [normal, specialist], activeSessionId: 'spec-1' });
        expect(stage.items.map((i) => i.session.id)).toEqual(['normal-1']);

        const targets = collectRecentTargets({ sessions: [normal, specialist], machines: [machine] });
        expect(targets.map((t) => t.path)).toEqual(['/work/mine']);

        expect(isEligibleLiaisonSession(specialist, [])).toBe(false);
        expect(isEligibleLiaisonSession(normal, [])).toBe(true);

        const exit = resolveLoungeExit({
            history: { index: 0, routes: [{ name: 'briefings' }] },
            sessions: [normal, specialist],
            lockedSessionIds: [],
            lockedUnlocked: false,
        });
        expect(exit).toEqual({ kind: 'session', sessionId: 'normal-1' });

        const prev = {
            'normal-1': makeSession('normal-1', { thinking: true }),
            'spec-1': makeSession('spec-1', {
                thinking: true,
                metadata: { specialist: { specialistId: 'sp_spec0000001', runId: 'sr_9fa96bb1c33b568a' } },
            }),
        };
        const next = {
            'normal-1': makeSession('normal-1', { thinking: false }),
            'spec-1': makeSession('spec-1', {
                thinking: false,
                metadata: { specialist: { specialistId: 'sp_spec0000001', runId: 'sr_9fa96bb1c33b568a' } },
            }),
        };
        const completed = collectCompletedSessionsForNotification({
            prevSessions: prev,
            nextSessions: next,
            updatedSessionIds: ['normal-1', 'spec-1'],
            currentViewingSessionId: null,
            isForegroundFocused: false,
            now: 100_000,
            cooldownMap: new Map(),
        });
        expect(completed.map((s) => s.id)).toEqual(['normal-1']);
    });

    it('preserves partial specialist metadata through MetadataSchema and excludes specialist runs from missions, reflect recap, and detected schedules', () => {
        const onlyRunId = MetadataSchema.parse({ path: '/srv/work', host: 'host-a', specialist: { runId: 'sr_only123456' } });
        expect(isHiddenSpecialistSession({ metadata: onlyRunId })).toBe(true);
        const onlySpecId = MetadataSchema.parse({ path: '/srv/work', host: 'host-a', specialist: { specialistId: 'sp_spec0000001' } });
        expect(isHiddenSpecialistSession({ metadata: onlySpecId })).toBe(true);

        const normal = makeSession('normal-1', { updatedAt: 50_000, metadata: { path: '/work/mine' } });
        const specialist = makeSession('spec-1', {
            updatedAt: 90_000,
            metadata: {
                path: '/srv/work/repo',
                specialist: { specialistId: 'sp_spec0000001', runId: 'sr_9fa96bb1c33b568a', permissionMode: 'read-only' },
            },
        });

        const missionChoices = selectEligibleHubSessions([specialist, normal], []);
        expect(missionChoices.map((c) => c.session.id)).toEqual(['normal-1']);

        const recap = buildReflectRecap({
            sessions: [specialist, normal],
            machines: [machine],
            sessionMessages: {},
            rangeDays: 7,
            nowMs: 100_000,
        });
        expect(recap.entries.map((e) => e.sessionId)).toEqual(['normal-1']);

        const detected = detectSessionSchedules(
            { 'normal-1': normal, 'spec-1': specialist },
            {
                'normal-1': {
                    messages: [{
                        kind: 'tool-call',
                        id: 'm1',
                        localId: null,
                        createdAt: 50_000,
                        tool: { name: 'schedule', state: 'completed', input: { CronExpression: '0 9 * * *', Prompt: 'daily check' }, createdAt: 50_000, startedAt: 50_000, completedAt: 50_001, description: null },
                        children: [],
                    } as any],
                },
                'spec-1': {
                    messages: [{
                        kind: 'tool-call',
                        id: 'm2',
                        localId: null,
                        createdAt: 90_000,
                        tool: { name: 'schedule', state: 'completed', input: { CronExpression: '*/30 * * * *', Prompt: 'specialist patrol' }, createdAt: 90_000, startedAt: 90_000, completedAt: 90_001, description: null },
                        children: [],
                    } as any],
                },
            },
        );
        expect(detected.map((d) => d.sessionId)).toEqual(['normal-1']);
    });
});
