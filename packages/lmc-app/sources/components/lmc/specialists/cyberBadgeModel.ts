/** What a badge says, from each of the three records a cyber employee is kept in. */
import type { BriefingDigitalStaff } from '@/sync/apiBriefings';
import type { DigitalSpecialist, LiveReadingRoomSpecialist, SpecialistAccessScope, SpecialistTriggerKind } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { triggerLabel } from './specialistIcons';

export type BadgeTone = 'active' | 'scheduled' | 'attention' | 'idle';
export interface CyberBadge {
    id: string;
    badgeNumber?: number | null;
    accessScope?: SpecialistAccessScope;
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
const scopeFact = (scope?: SpecialistAccessScope): CyberBadge['facts'][number] | null =>
    scope ? { label: t('lmc.specialists.accessScope'), value: scope === 'exclusive' ? t('lmc.specialists.scopeExclusive') : t('lmc.specialists.scopePublic') } : null;

export function badgeOfStaff(member: BriefingDigitalStaff, statusLabel: string): CyberBadge {
    const scope = member.accessScope;
    return {
        id: member.id,
        ...(typeof member.badgeNumber === 'number' ? { badgeNumber: member.badgeNumber } : {}),
        ...(scope ? { accessScope: scope } : {}),
        name: member.name, role: member.role, avatarUrl: member.avatarUrl, subtitle: SUBTITLE,
        status: { tone: member.status, label: statusLabel },
        facts: filled([
            ...(scopeFact(scope) ? [scopeFact(scope)!] : []),
            { label: t('lmc.staffBadge.duty'), value: member.duty },
            { label: t('lmc.staffBadge.output'), value: [member.metricValue, member.metricUnit].filter(Boolean).join(' ') },
        ]),
    };
}

export function badgeOfLive(item: LiveReadingRoomSpecialist, statusLabel: string): CyberBadge {
    const kinds = (['manual', 'schedule', 'webhook'] as const).filter((kind) => item.triggers?.[kind]);
    const scope = item.accessScope;
    return {
        id: item.id,
        ...(typeof item.badgeNumber === 'number' ? { badgeNumber: item.badgeNumber } : {}),
        ...(scope ? { accessScope: scope } : {}),
        name: item.name, role: item.role, avatarUrl: item.avatarUrl, subtitle: SUBTITLE,
        status: { tone: item.status === 'needs_approval' ? 'attention' : item.status === 'standby' ? 'idle' : item.status, label: statusLabel },
        facts: filled([
            ...(scopeFact(scope) ? [scopeFact(scope)!] : []),
            { label: t('lmc.staffBadge.duty'), value: item.duty },
            { label: t('lmc.staffBadge.orders'), value: orders(kinds) },
            { label: t('lmc.staffBadge.week'), value: t('lmc.specialists.weekStats', { runs: item.runs7d, done: item.completed7d }) },
        ]),
    };
}

export function badgeOfSpecialist(specialist: DigitalSpecialist, status: CyberBadge['status'], kinds: SpecialistTriggerKind[]): CyberBadge {
    const scope: SpecialistAccessScope = specialist.accessScope ?? (specialist.audience?.mode === 'targeted' ? 'exclusive' : 'public');
    return {
        id: specialist.id,
        ...(typeof specialist.badgeNumber === 'number' ? { badgeNumber: specialist.badgeNumber } : {}),
        accessScope: scope,
        name: specialist.name, role: specialist.role, avatarUrl: specialist.avatarUrl, subtitle: SUBTITLE, status,
        facts: filled([
            scopeFact(scope)!,
            { label: t('lmc.staffBadge.duty'), value: specialist.duty },
            { label: t('lmc.staffBadge.orders'), value: orders(kinds) },
            { label: t('lmc.staffBadge.owner'), value: specialist.ownerName },
            { label: t('lmc.staffBadge.week'), value: t('lmc.specialists.weekStats', { runs: specialist.stats.runs7d, done: specialist.stats.completed7d }) },
        ]),
    };
}
