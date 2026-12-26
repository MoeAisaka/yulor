import type { Ionicons } from '@expo/vector-icons';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { formatNextRunLabel, formatRoutineScheduleSummary } from '@/utils/lmc/scheduledRoutines';
import type { UiTone } from '@/components/ui/tokens';
import { t } from '@/text';
import type { CrewMember, CrewSource } from './digitalCrew';
import { MISSION_STATUS_KEYS } from './missionsViewModel';
import { specialistIcon } from './specialists/specialistIcons';

export const crewSourceLabel = (source: CrewSource): string =>
    t(source === 'mission' ? 'lmc.crew.sourceMission' : source === 'routine' ? 'lmc.crew.sourceRoutine' : 'lmc.crew.sourceSpecialist');

/** The icon someone picked, or the one its section has in the hub's navigation. */
export function crewGlyph(member: CrewMember): keyof typeof Ionicons.glyphMap {
    if (member.source === 'routine' && !member.routine.agentIcon) return 'time-outline';
    if (member.source === 'mission' && !member.mission.agentIcon) return 'rocket-outline';
    return specialistIcon(member.icon);
}

export function crewStatusView(member: CrewMember): { label: string; tone: UiTone } {
    switch (member.status) {
        case 'attention': {
            const approval = member.source === 'specialist' || (member.source === 'mission' && member.mission.status === 'awaiting_approval');
            return { label: t(approval ? 'lmc.missions.statusAwaitingApproval' : 'lmc.crew.statusAttention'), tone: 'warning' };
        }
        case 'working': return { label: t('lmc.crew.statusWorking'), tone: 'accent' };
        case 'done': return { label: t('lmc.crew.statusDone'), tone: 'neutral' };
        default:
            if (member.onDuty) return { label: t('lmc.crew.statusOnCall'), tone: 'success' };
            // A draft was never started, so it is not paused either.
            return { label: t(member.source === 'mission' ? MISSION_STATUS_KEYS[member.mission.status] : 'lmc.crew.statusOff'), tone: 'neutral' };
    }
}

/** When it works: a routine's plan and next run, or how long ago the others last did something. */
export function crewScheduleText(member: CrewMember, now: number): string {
    if (member.source === 'routine') {
        const plan = formatRoutineScheduleSummary(member.routine);
        return member.onDuty ? `${plan} · ${t('lmc.workspace.routinesNextRun', { time: formatNextRunLabel(member.routine, now) })}` : plan;
    }
    if (member.source === 'specialist') {
        const { runs7d, completed7d } = member.specialist.stats;
        return t('lmc.specialists.weekStats', { runs: runs7d, done: completed7d });
    }
    return member.updatedAt > 0 ? t('lmc.crew.updated', { when: formatRelativeShort(member.updatedAt, now) }) : '';
}

/** One line under the name. What it says comes first while it waits or works, its plan otherwise. */
export function crewDetailLine(member: CrewMember, now: number): string {
    const task = member.name === member.title ? '' : member.title;
    const plan = crewScheduleText(member, now);
    const talking = member.status === 'attention' || member.status === 'working';
    return (talking ? [member.summary, task, plan] : [task, plan, member.summary]).filter(Boolean).join(' · ');
}
