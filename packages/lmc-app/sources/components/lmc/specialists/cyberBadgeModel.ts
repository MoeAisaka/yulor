/** What a badge says, from each of the three records a cyber employee is kept in. */
import type { BriefingDigitalStaff } from '@/sync/apiBriefings';
import type { DigitalSpecialist, LiveReadingRoomSpecialist, SpecialistTriggerKind } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { triggerLabel } from './specialistIcons';

export type BadgeTone = 'active' | 'scheduled' | 'attention' | 'idle';
export interface CyberBadge {
    id: string;
    name: string;
    role: string;
    avatarUrl?: string | null;
    /** Under the name, in capitals. */
    subtitle: string;
    status: { tone: BadgeTone; label: string };
    facts: { label: string; value: string }[];
}

const SUBTITLE = 'YULOR · DIGITAL STAFF';

const orders = (kinds: SpecialistTriggerKind[]) => kinds.map(triggerLabel).join(' / ');
const filled = (facts: CyberBadge['facts']) => facts.filter((fact) => fact.value.trim());

export function badgeOfStaff(member: BriefingDigitalStaff, statusLabel: string): CyberBadge {
    return {
        id: member.id, name: member.name, role: member.role, avatarUrl: member.avatarUrl, subtitle: SUBTITLE,
        status: { tone: member.status, label: statusLabel },
        facts: filled([
            { label: t('lmc.staffBadge.duty'), value: member.duty },
            { label: t('lmc.staffBadge.output'), value: [member.metricValue, member.metricUnit].filter(Boolean).join(' ') },
        ]),
    };
}

export function badgeOfLive(item: LiveReadingRoomSpecialist, statusLabel: string): CyberBadge {
    const kinds = (['manual', 'schedule', 'webhook'] as const).filter((kind) => item.triggers?.[kind]);
    return {
        id: item.id, name: item.name, role: item.role, avatarUrl: item.avatarUrl, subtitle: SUBTITLE,
        status: { tone: item.status === 'needs_approval' ? 'attention' : item.status === 'standby' ? 'idle' : item.status, label: statusLabel },
        facts: filled([
            { label: t('lmc.staffBadge.duty'), value: item.duty },
            { label: t('lmc.staffBadge.orders'), value: orders(kinds) },
            { label: t('lmc.staffBadge.week'), value: t('lmc.specialists.weekStats', { runs: item.runs7d, done: item.completed7d }) },
        ]),
    };
}

export function badgeOfSpecialist(specialist: DigitalSpecialist, status: CyberBadge['status'], kinds: SpecialistTriggerKind[]): CyberBadge {
    return {
        id: specialist.id, name: specialist.name, role: specialist.role, avatarUrl: specialist.avatarUrl, subtitle: SUBTITLE, status,
        facts: filled([
            { label: t('lmc.staffBadge.duty'), value: specialist.duty },
            { label: t('lmc.staffBadge.orders'), value: orders(kinds) },
            { label: t('lmc.staffBadge.owner'), value: specialist.ownerName },
            { label: t('lmc.staffBadge.week'), value: t('lmc.specialists.weekStats', { runs: specialist.stats.runs7d, done: specialist.stats.completed7d }) },
        ]),
    };
}
