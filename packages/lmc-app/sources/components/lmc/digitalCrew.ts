/**
 * Electronic employees: one roster over autopilot missions, scheduled routines and team digital
 * specialists. No React and no translation calls, so every rule here can be unit tested.
 */
import type { AgentPersonaIcon, AutopilotMission } from 'lmc-wire';
import type { DigitalSpecialist } from '@/sync/apiSpecialists';
import type { ScheduledRoutine } from '@/sync/settings';

export const CREW_NAME_MAX = 32;
export const CREW_ROLE_MAX = 24;
/** The order of the icon strip. Every one has a glyph in `SPECIALIST_ICON_NAMES`. */
export const CREW_ICONS = ['radar', 'document', 'analytics', 'megaphone', 'shield', 'code', 'sparkles', 'rocket', 'layers', 'pulse'] as const satisfies readonly AgentPersonaIcon[];

/** The name tag as the forms hold it; empty text and `null` mean "not set". */
export interface CrewPersona {
    agentName: string;
    agentRole: string;
    agentIcon: AgentPersonaIcon | null;
}
/** Where a name tag comes from: a mission, a routine, or anything shaped like one. */
export interface CrewTagged {
    agentName?: string | null;
    agentRole?: string | null;
    agentIcon?: AgentPersonaIcon | null;
}

export const EMPTY_PERSONA: CrewPersona = { agentName: '', agentRole: '', agentIcon: null };

export const personaOf = (item: CrewTagged | null | undefined): CrewPersona => ({
    agentName: item?.agentName?.trim() ?? '',
    agentRole: item?.agentRole?.trim() ?? '',
    agentIcon: item?.agentIcon ?? null,
});

export const hasPersona = (item: CrewTagged | null | undefined): boolean => {
    const { agentName, agentRole, agentIcon } = personaOf(item);
    return Boolean(agentName || agentRole || agentIcon);
};

/** Characters, not UTF-16 units, so a cut never leaves half of one; the server counts units, so both limits hold. */
function cut(text: string, max: number): string {
    let out = '';
    for (const char of text.trim()) {
        if (out.length + char.length > max) break;
        out += char;
    }
    return out.trim();
}

/** Every field, with `null` for the empty ones: that is how the server and the routine list clear a tag. */
export function personaPatch(persona: CrewPersona): { agentName: string | null; agentRole: string | null; agentIcon: AgentPersonaIcon | null } {
    return { agentName: cut(persona.agentName, CREW_NAME_MAX) || null, agentRole: cut(persona.agentRole, CREW_ROLE_MAX) || null, agentIcon: persona.agentIcon };
}

/** Only what was filled in, for a new mission. */
export function personaFields(persona: CrewPersona): { agentName?: string; agentRole?: string; agentIcon?: AgentPersonaIcon } {
    const { agentName, agentRole, agentIcon } = personaPatch(persona);
    return { ...(agentName ? { agentName } : {}), ...(agentRole ? { agentRole } : {}), ...(agentIcon ? { agentIcon } : {}) };
}

export interface CrewPreset {
    id: 'patrol' | 'briefing' | 'sentinel' | 'anchor' | 'guard' | 'watch';
    icon: AgentPersonaIcon;
    zh: string;
    en: string;
}

/** The role is stored as the person's own text, so it stays in the language it was picked in. */
export const CREW_PRESETS: readonly CrewPreset[] = [
    { id: 'patrol', icon: 'radar', zh: '巡检专员', en: 'Patrol Ops' },
    { id: 'briefing', icon: 'document', zh: '日报助手', en: 'Briefing Aide' },
    { id: 'sentinel', icon: 'analytics', zh: '数据哨兵', en: 'Data Sentinel' },
    { id: 'anchor', icon: 'megaphone', zh: '播报主播', en: 'News Anchor' },
    { id: 'guard', icon: 'shield', zh: '发布守卫', en: 'Release Guard' },
    { id: 'watch', icon: 'code', zh: '研发值守', en: 'Dev Watch' },
];
export type CrewPresetId = CrewPreset['id'];

/** Sets the role and its icon and leaves the name to the person. */
export const applyCrewPreset = (persona: CrewPersona, preset: CrewPreset, zh: boolean): CrewPersona =>
    ({ ...persona, agentRole: zh ? preset.zh : preset.en, agentIcon: preset.icon });
export const isCrewPreset = (persona: CrewPersona, preset: CrewPreset): boolean =>
    persona.agentIcon === preset.icon && (persona.agentRole.trim() === preset.zh || persona.agentRole.trim() === preset.en);

export type CrewStatus = 'attention' | 'working' | 'standby' | 'done';
export type CrewSource = 'mission' | 'routine' | 'specialist';

interface CrewMemberBase {
    /** Unique over all three sources. */
    key: string;
    id: string;
    /** The name on the tag, or the task's own title without one. */
    name: string;
    /** The task's title; the same as `name` for an untagged one. */
    title: string;
    role: string | null;
    icon: AgentPersonaIcon;
    tagged: boolean;
    status: CrewStatus;
    /** Enabled, under way or available: what "on duty" counts. A paused or finished one is not. */
    onDuty: boolean;
    sessionId: string | null;
    /** The latest thing it said, or what it is there for. One line. */
    summary: string;
    updatedAt: number;
}
export type CrewMember = CrewMemberBase & (
    | { source: 'mission'; mission: AutopilotMission }
    | { source: 'routine'; routine: ScheduledRoutine }
    | { source: 'specialist'; specialist: DigitalSpecialist }
);

export interface CrewSummary {
    total: number;
    activeCount: number;
    workingCount: number;
    attentionCount: number;
    taggedCount: number;
    /** Without a tag and not finished: nobody needs to name a job that is over. */
    untaggedCount: number;
}
export interface DigitalCrewRoster { members: CrewMember[]; summary: CrewSummary }

const STATUS_RANK: Record<CrewStatus, number> = { attention: 0, working: 1, standby: 2, done: 3 };
const SOURCE_ICON: Record<CrewSource, AgentPersonaIcon> = { mission: 'rocket', routine: 'pulse', specialist: 'sparkles' };
const oneLine = (...texts: (string | null | undefined)[]) => (texts.find((text) => text?.trim()) ?? '').replace(/\s+/g, ' ').trim();
const latest = (...times: (number | null | undefined)[]) => Math.max(0, ...times.map((time) => (Number.isFinite(time) ? time as number : 0)));

const base = (source: CrewSource, id: string, title: string, tag: CrewTagged) => {
    const persona = personaOf(tag);
    return { key: `${source}:${id}`, id, title, name: persona.agentName || title, role: persona.agentRole || null, icon: persona.agentIcon ?? SOURCE_ICON[source], tagged: hasPersona(tag) };
};

/** Accepted by the server and not over: the mission itself decides when it takes its next turn. */
const UNDER_WAY = new Set<AutopilotMission['status']>(['running', 'awaiting_approval', 'waiting_quota', 'waiting_schedule']);

function missionMember(mission: AutopilotMission): CrewMember {
    const { status } = mission;
    const stuck = status === 'blocked' || status === 'awaiting_approval' || (status === 'paused' && mission.pauseReason === 'unknown_remote_outcome');
    return {
        ...base('mission', mission.id, mission.title, mission),
        source: 'mission', mission,
        status: stuck ? 'attention' : status === 'running' ? 'working' : status === 'completed' ? 'done' : 'standby',
        onDuty: UNDER_WAY.has(status),
        sessionId: mission.sessionId ?? null,
        summary: oneLine(mission.blockedReason, stuck ? mission.pendingApproval?.reason : null, mission.journal?.at(-1)?.summary, mission.goal),
        updatedAt: latest(mission.updatedAt),
    };
}

const usedUp = (routine: ScheduledRoutine) => typeof routine.maxRuns === 'number' && routine.maxRuns > 0 && (routine.runCount ?? 0) >= routine.maxRuns;

function routineMember(routine: ScheduledRoutine): CrewMember {
    const over = usedUp(routine);
    const failed = routine.enabled && routine.lastStatus === 'error';
    return {
        ...base('routine', routine.id, routine.title, routine),
        source: 'routine', routine,
        status: over ? 'done' : failed ? 'attention' : routine.enabled && routine.pendingRunAt ? 'working' : 'standby',
        onDuty: routine.enabled && !over,
        sessionId: routine.sessionId || null,
        summary: oneLine(failed ? routine.lastError : null, routine.lastSummary, routine.prompt),
        updatedAt: latest(routine.lastRunAt, routine.createdAt),
    };
}

function specialistMember(specialist: DigitalSpecialist): CrewMember {
    const { stats, enabled } = specialist;
    const run = specialist.recentRuns?.[0];
    // Someone else's approval is not this person's to give, so for them it is simply still at work.
    const waiting = specialist.canApprove && stats.pendingApprovals > 0;
    return {
        ...base('specialist', specialist.id, specialist.name, { agentName: specialist.name, agentRole: specialist.role, agentIcon: specialist.icon }),
        source: 'specialist', specialist,
        status: waiting ? 'attention' : stats.activeRuns > 0 ? 'working' : 'standby',
        onDuty: enabled,
        sessionId: null,
        summary: oneLine(waiting ? run?.pendingApproval?.reason : null, run?.progressNote, run?.summary, specialist.duty),
        updatedAt: latest(stats.lastRunAt, specialist.updatedAt),
    };
}

/** Specialists stay grouped ahead of missions/routines within the same status+tag tier so sequential badge sorting is strictly transitive across mixed sources. */
const SOURCE_TIER: Record<CrewSource, number> = { specialist: 0, mission: 1, routine: 1 };

function specialistBadgeSortKey(specialist: DigitalSpecialist): number {
    return typeof specialist.badgeNumber === 'number' && Number.isSafeInteger(specialist.badgeNumber) && specialist.badgeNumber > 0
        ? specialist.badgeNumber
        : Number.MAX_SAFE_INTEGER;
}

/** Attention, working, standby, done; then tagged; then specialists by sequential badgeNumber ahead of other sources by recency. Strictly transitive. */
function compareCrew(a: CrewMember, b: CrewMember): number {
    const statusDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (statusDiff !== 0) return statusDiff;
    const tagDiff = Number(b.tagged) - Number(a.tagged);
    if (tagDiff !== 0) return tagDiff;
    const sourceTierDiff = SOURCE_TIER[a.source] - SOURCE_TIER[b.source];
    if (sourceTierDiff !== 0) return sourceTierDiff;
    if (a.source === 'specialist' && b.source === 'specialist') {
        const badgeDiff = specialistBadgeSortKey(a.specialist) - specialistBadgeSortKey(b.specialist);
        if (badgeDiff !== 0) return badgeDiff;
        const createdDiff = (a.specialist.createdAt ?? 0) - (b.specialist.createdAt ?? 0);
        if (createdDiff !== 0) return createdDiff;
    }
    return b.updatedAt - a.updatedAt
        || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export function buildDigitalCrewRoster({ missions, routines, specialists, lockedSessionIds }: {
    missions: readonly AutopilotMission[];
    routines: readonly ScheduledRoutine[];
    specialists: readonly DigitalSpecialist[];
    lockedSessionIds: readonly string[];
}): DigitalCrewRoster {
    const locked = new Set(lockedSessionIds);
    const visible = (sessionId: string | null | undefined) => !sessionId || !locked.has(sessionId);
    const members = [
        ...missions.filter((mission) => mission.status !== 'cancelled' && visible(mission.sessionId)).map(missionMember),
        ...routines.filter((routine) => visible(routine.sessionId)).map(routineMember),
        ...specialists.map(specialistMember),
    ].sort(compareCrew);
    const count = (test: (member: CrewMember) => boolean) => members.filter(test).length;
    return {
        members,
        summary: {
            total: members.length,
            activeCount: count((member) => member.onDuty),
            workingCount: count((member) => member.status === 'working'),
            attentionCount: count((member) => member.status === 'attention'),
            taggedCount: count((member) => member.tagged),
            untaggedCount: count(isUntagged),
        },
    };
}

export const isUntagged = (member: CrewMember): boolean => !member.tagged && member.status !== 'done';
/** Enabled or at work right now, whether or not it also needs a look. */
export const isCrewActive = (member: CrewMember): boolean => member.onDuty || member.status === 'working';

/** `untagged` has no button of its own any more; callers that still pass it see everyone. */
export type CrewFilter = 'all' | 'active' | CrewSource | 'untagged';
export const CREW_FILTERS = ['all', 'active', 'routine', 'mission', 'specialist'] as const satisfies readonly CrewFilter[];
export type CrewFilterPill = (typeof CREW_FILTERS)[number];
export const crewFilterPill = (filter: CrewFilter | undefined): CrewFilterPill => (!filter || filter === 'untagged' ? 'all' : filter);
export function matchesCrewFilter(member: CrewMember, filter: CrewFilter): boolean {
    switch (filter) {
        case 'all': return true;
        case 'active': return isCrewActive(member);
        case 'untagged': return isUntagged(member);
        default: return member.source === filter;
    }
}

/** Every word has to turn up somewhere: in the name, the task, the role, the summary or `extra`. */
export function matchesCrewQuery(member: CrewMember, query: string, extra = ''): boolean {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return true;
    const text = [member.name, member.title, member.role, member.summary, extra].filter(Boolean).join('\n').toLowerCase();
    return words.every((word) => text.includes(word));
}

export interface CrewSections {
    /** Waits for a person. */
    attention: CrewMember[];
    /** On duty or at work. */
    active: CrewMember[];
    /** Paused, switched off, never started or finished. */
    idle: CrewMember[];
}
/** Each member lands in exactly one section, and keeps the roster's order inside it. */
export function partitionCrew(members: readonly CrewMember[]): CrewSections {
    const sections: CrewSections = { attention: [], active: [], idle: [] };
    for (const member of members) sections[member.status === 'attention' ? 'attention' : isCrewActive(member) ? 'active' : 'idle'].push(member);
    return sections;
}

/** The glance shows who is on duty or needs a look; with nobody there, whoever is on the list. */
export function selectCrewGlance(members: readonly CrewMember[], limit = 5): CrewMember[] {
    const present = members.filter((member) => member.onDuty || member.status === 'attention');
    return (present.length > 0 ? present : members).slice(0, limit);
}
