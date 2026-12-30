import { describe, expect, it } from 'vitest';
import { AGENT_PERSONA_ICONS, type AutopilotMission } from 'lmc-wire';
import type { DigitalSpecialist } from '@/sync/apiSpecialists';
import { ScheduledRoutineSchema, type ScheduledRoutine } from '@/sync/settings';
import {
    CREW_ICONS, CREW_NAME_MAX, CREW_PRESETS, CREW_ROLE_MAX, EMPTY_PERSONA, applyCrewPreset, buildDigitalCrewRoster, crewFilterPill, hasPersona, isCrewPreset, matchesCrewFilter, matchesCrewQuery, partitionCrew, personaFields, personaOf, personaPatch, selectCrewGlance,
} from './digitalCrew';

const mission = (id: string, patch: Record<string, unknown> = {}) => ({ id, title: `Mission ${id}`, goal: 'Goal', status: 'running', sessionId: null, journal: [], pendingApproval: null, updatedAt: 100, ...patch }) as unknown as AutopilotMission;
const routine = (id: string, patch: Partial<ScheduledRoutine> = {}): ScheduledRoutine => ({ id, title: `Routine ${id}`, sessionId: 's1', prompt: 'Check\nit', scheduleKind: 'daily', enabled: true, createdAt: 50, ...patch });
const specialist = (id: string, patch: Record<string, unknown> = {}) => ({
    id, name: `Specialist ${id}`, role: 'Analyst', duty: 'Watches', icon: 'analytics', enabled: true, canApprove: true, updatedAt: 10, recentRuns: [], ...patch,
    stats: { pendingApprovals: 0, activeRuns: 0, lastRunAt: null, ...(patch.stats as object) },
}) as unknown as DigitalSpecialist;
const build = (input: Partial<Parameters<typeof buildDigitalCrewRoster>[0]>) => buildDigitalCrewRoster({ missions: [], routines: [], specialists: [], lockedSessionIds: [], ...input });
const keys = (input: Partial<Parameters<typeof buildDigitalCrewRoster>[0]>) => build(input).members.map((member) => member.key);

describe('persona', () => {
    it('has six presets whose roles fit the server limit in both languages', () => {
        expect(CREW_PRESETS.map((preset) => preset.icon)).toEqual(['radar', 'document', 'analytics', 'megaphone', 'shield', 'code']);
        for (const preset of CREW_PRESETS) for (const label of [preset.zh, preset.en]) expect(label.length).toBeLessThanOrEqual(CREW_ROLE_MAX);
        expect([...CREW_ICONS].sort()).toEqual([...AGENT_PERSONA_ICONS].sort());
    });

    it('fills in role and icon from a preset and keeps the name', () => {
        const next = applyCrewPreset({ ...EMPTY_PERSONA, agentName: 'Pip' }, CREW_PRESETS[0], false);
        expect(next).toEqual({ agentName: 'Pip', agentRole: 'Patrol Ops', agentIcon: 'radar' });
        expect([isCrewPreset(next, CREW_PRESETS[0]), isCrewPreset({ ...next, agentRole: 'Other' }, CREW_PRESETS[0])]).toEqual([true, false]);
    });

    it('sends null for what was emptied, leaves empties out of a new mission, and never cuts a character in half', () => {
        expect(personaPatch({ agentName: '  ', agentRole: ' Guard ', agentIcon: null })).toEqual({ agentName: null, agentRole: 'Guard', agentIcon: null });
        expect(personaFields({ agentName: '', agentRole: 'Guard', agentIcon: null })).toEqual({ agentRole: 'Guard' });
        const long = personaPatch({ agentName: `${'a'.repeat(CREW_NAME_MAX - 1)}🚀`, agentRole: '', agentIcon: null }).agentName;
        expect(long).toBe('a'.repeat(CREW_NAME_MAX - 1));
        expect([hasPersona({ agentName: null, agentRole: '  ' }), hasPersona({ agentIcon: 'code' }), hasPersona(null)]).toEqual([false, true, false]);
        expect(personaOf(undefined)).toEqual(EMPTY_PERSONA);
    });

    it('keeps a routine whose tag comes from a newer app', () => {
        const parsed = ScheduledRoutineSchema.parse({ ...routine('r'), agentName: 'x'.repeat(80), agentRole: 'Guard', agentIcon: 'hologram' });
        expect([parsed.id, parsed.agentName, parsed.agentRole, parsed.agentIcon]).toEqual(['r', undefined, 'Guard', undefined]);
        expect(ScheduledRoutineSchema.parse({ ...routine('r'), agentName: null, agentIcon: null })).toMatchObject({ agentName: null, agentIcon: null });
    });
});

describe('buildDigitalCrewRoster', () => {
    it('puts attention first, then working, standby and done; tagged before untagged; recent first', () => {
        const input = {
            missions: [
                mission('done', { status: 'completed', updatedAt: 900, agentRole: 'X' }), mission('run-old', { updatedAt: 1 }), mission('run-new', { updatedAt: 2 }), mission('run-tagged', { updatedAt: 0, agentRole: 'Guard' }),
                mission('ask', { status: 'awaiting_approval', updatedAt: 3 }), mission('gone', { status: 'cancelled' }),
            ],
            routines: [routine('idle'), routine('broken', { lastStatus: 'error', lastError: 'Timed out', lastRunAt: 5 })],
            specialists: [specialist('sp')],
        };
        const expected = ['routine:broken', 'mission:ask', 'mission:run-tagged', 'mission:run-new', 'mission:run-old', 'specialist:sp', 'routine:idle', 'mission:done'];
        expect(keys(input)).toEqual(expected);
        expect(keys({ missions: [...input.missions].reverse(), routines: [...input.routines].reverse(), specialists: input.specialists })).toEqual(expected);
        expect(keys({ missions: [mission('b'), mission('a')] })).toEqual(['mission:a', 'mission:b']);
    });

    it('leaves out everything that belongs to a locked chat', () => {
        expect(keys({ missions: [mission('m', { sessionId: 'secret' }), mission('free')], routines: [routine('r', { sessionId: 'secret' })], lockedSessionIds: ['secret'] })).toEqual(['mission:free']);
    });

    it('counts who is on duty, and asks for no tag on finished work', () => {
        const { summary } = build({
            missions: [mission('a'), mission('b', { status: 'awaiting_approval' }), mission('c', { status: 'draft' }), mission('d', { status: 'completed' }), mission('e', { status: 'waiting_quota' })],
            routines: [routine('on', { agentName: 'Pip' }), routine('off', { enabled: false }), routine('used', { maxRuns: 1, runCount: 1 })],
            specialists: [specialist('sp'), specialist('rest', { enabled: false })],
        });
        expect(summary).toEqual({ total: 10, activeCount: 5, workingCount: 1, attentionCount: 1, taggedCount: 3, untaggedCount: 5 });
    });

    it('names a member after its tag, or its task, and says the latest thing in one line', () => {
        const [tagged, plain] = build({ routines: [routine('t', { agentName: 'Pip', agentRole: 'Guard', agentIcon: 'shield', lastSummary: 'All\n fine' }), routine('p')] }).members;
        expect(tagged).toMatchObject({ name: 'Pip', title: 'Routine t', role: 'Guard', icon: 'shield', summary: 'All fine', tagged: true });
        expect(plain).toMatchObject({ name: 'Routine p', role: null, icon: 'pulse', summary: 'Check it', tagged: false });
        expect(build({ missions: [mission('m', { status: 'blocked', blockedReason: 'No access' })] }).members[0]).toMatchObject({ status: 'attention', summary: 'No access', icon: 'rocket' });
    });

    it('calls a specialist for attention only when this person can approve', () => {
        const status = (canApprove: boolean) => build({ specialists: [specialist('s', { canApprove, stats: { pendingApprovals: 1, activeRuns: 1 } })] }).members[0].status;
        expect([status(true), status(false)]).toEqual(['attention', 'working']);
    });

    it('sorts mixed tagged routines, missions, and numbered specialists transitively and keeps specialists in badge order', () => {
        const s1 = specialist('a', { badgeNumber: 1, updatedAt: 100, createdAt: 1000 });
        const s2 = specialist('b', { badgeNumber: 2, updatedAt: 300, createdAt: 2000 });
        const s3 = specialist('c', { badgeNumber: 3, updatedAt: 50, createdAt: 3000 });
        const rTagged = routine('r1', { agentName: 'Bot', agentRole: 'Ops', lastRunAt: 200 });
        const mTagged = mission('m1', { status: 'draft', agentName: 'Watch', agentRole: 'Ops', updatedAt: 400 });

        const forward = keys({ specialists: [s3, s1, s2], routines: [rTagged], missions: [mTagged] });
        const reversed = keys({ specialists: [s2, s3, s1], routines: [rTagged], missions: [mTagged] });
        const expected = ['specialist:a', 'specialist:b', 'specialist:c', 'mission:m1', 'routine:r1'];
        expect(forward).toEqual(expected);
        expect(reversed).toEqual(expected);
    });
});

describe('filters and the glance', () => {
    const { members } = build({ missions: [mission('m'), mission('d', { status: 'completed' })], routines: [routine('off', { enabled: false }), ...Array.from({ length: 6 }, (_, i) => routine(`r${i}`, { agentRole: 'Guard' }))], specialists: [specialist('s')] });
    const filtered = (filter: Parameters<typeof matchesCrewFilter>[1]) => members.filter((member) => matchesCrewFilter(member, filter)).length;

    it('filters by source and by what still needs a tag', () => {
        expect((['all', 'mission', 'routine', 'specialist', 'untagged'] as const).map(filtered)).toEqual([10, 2, 7, 1, 2]);
    });

    it('counts as active whoever is enabled or at work, and shows everyone to a caller that still asks for the untagged', () => {
        expect(filtered('active')).toBe(8);
        expect([crewFilterPill('untagged'), crewFilterPill(undefined), crewFilterPill('mission')]).toEqual(['all', 'all', 'mission']);
    });

    it('finds every word in the name, task, role, summary or the extra text, whatever the case', () => {
        const [member] = build({ routines: [routine('x', { title: 'Check pages', agentName: 'Pip', agentRole: 'Guard', lastSummary: '18 pages fine' })] }).members;
        const found = ['', '  ', 'PIP', 'check guard', '18 FINE', 'daily pip'].map((query) => matchesCrewQuery(member, query, 'Daily 09:00'));
        expect(found).toEqual([true, true, true, true, true, true]);
        expect([matchesCrewQuery(member, 'pip backup'), matchesCrewQuery(member, 'daily')]).toEqual([false, false]);
    });

    it('shows five who are on duty, and the rest only when nobody is', () => {
        const glance = selectCrewGlance(members);
        expect([glance.length, glance.every((member) => member.onDuty)]).toEqual([5, true]);
        expect(selectCrewGlance(build({ routines: [routine('off', { enabled: false })] }).members)).toHaveLength(1);
        expect(selectCrewGlance([])).toEqual([]);
    });
});

describe('partitionCrew', () => {
    it('puts what waits first and keeps paused and finished work apart from the live rows', () => {
        const { members } = build({
            missions: [mission('ask', { status: 'awaiting_approval' }), mission('run'), mission('draft', { status: 'draft' }), mission('old', { status: 'completed' })],
            routines: [routine('on'), routine('off', { enabled: false }), routine('used', { maxRuns: 1, runCount: 1 }), routine('broken', { lastStatus: 'error', lastError: 'x' })],
            specialists: [specialist('sp'), specialist('rest', { enabled: false }), specialist('last-run', { enabled: false, stats: { activeRuns: 1 } })],
        });
        const { attention, active, idle } = partitionCrew(members);
        const keysOf = (rows: typeof members) => rows.map((member) => member.key);
        expect(keysOf(attention).sort()).toEqual(['mission:ask', 'routine:broken']);
        expect(keysOf(active)).toEqual(['specialist:last-run', 'mission:run', 'specialist:sp', 'routine:on']);
        expect(keysOf(idle).sort()).toEqual(['mission:draft', 'mission:old', 'routine:off', 'routine:used', 'specialist:rest']);
        expect([...attention, ...active, ...idle]).toHaveLength(members.length);
        expect(partitionCrew([])).toEqual({ attention: [], active: [], idle: [] });
    });
});
