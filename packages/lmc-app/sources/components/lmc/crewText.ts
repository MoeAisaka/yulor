import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { formatNextRunLabel, formatRoutineScheduleSummary } from '@/utils/lmc/scheduledRoutines';
import type { UiTone } from '@/components/ui/tokens';
import { t } from '@/text';
import type { CrewMember, CrewSource } from './digitalCrew';

export const crewSourceLabel = (source: CrewSource): string =>
    t(source === 'mission' ? 'lmc.crew.sourceMission' : source === 'routine' ? 'lmc.crew.sourceRoutine' : 'lmc.crew.sourceSpecialist');

export function crewStatusView(member: Pick<CrewMember, 'status' | 'onDuty'>): { label: string; tone: UiTone } {
    switch (member.status) {
        case 'attention': return { label: t('lmc.crew.statusAttention'), tone: 'warning' };
        case 'working': return { label: t('lmc.crew.statusWorking'), tone: 'accent' };
        case 'done': return { label: t('lmc.crew.statusDone'), tone: 'neutral' };
        default: return member.onDuty ? { label: t('lmc.crew.statusOnCall'), tone: 'success' } : { label: t('lmc.crew.statusOff'), tone: 'neutral' };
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
