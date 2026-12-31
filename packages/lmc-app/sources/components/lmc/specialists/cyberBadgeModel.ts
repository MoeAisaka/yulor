/** What a badge says, from each of the records a cyber employee is kept in. */
import type { BriefingDigitalStaff } from '@/sync/apiBriefings';
import type { DigitalSpecialist, LiveReadingRoomSpecialist, SpecialistAccessScope, SpecialistBusinessLine, SpecialistTriggerKind } from '@/sync/apiSpecialists';
import type { MentionableSpecialist } from '@/sync/collaborationMentionStore';
import { t } from '@/text';
import { triggerLabel } from './specialistIcons';
import { businessLineLabel, memoryScopeLabel, shareTierLabel, specialistShareTier } from './specialistLabels';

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
    scope ? { label: t('lmc.specialists.accessScope'), value: shareTierLabel(scope) } : null;

const lineFact = (line?: SpecialistBusinessLine) => (line ? [{ label: t('lmc.specialists.businessLine'), value: businessLineLabel(line) }] : []);
const sampleFact = (sample?: string) => ({ label: t('lmc.specialists.samplePrompt'), value: sample ?? '' });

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
            ...lineFact(item.businessLine),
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
            { label: t('lmc.specialists.accessScope'), value: shareTierLabel(specialistShareTier(specialist)) },
            ...lineFact(specialist.businessLine),
            { label: t('lmc.staffBadge.duty'), value: specialist.duty },
            sampleFact(specialist.samplePrompt),
            { label: t('lmc.specialists.memoryScope'), value: specialist.memoryScope ? memoryScopeLabel(specialist.memoryScope) : '' },
            { label: t('lmc.staffBadge.orders'), value: orders(kinds) },
            { label: t('lmc.staffBadge.owner'), value: specialist.ownerName },
            { label: t('lmc.staffBadge.week'), value: t('lmc.specialists.weekStats', { runs: specialist.stats.runs7d, done: specialist.stats.completed7d }) },
        ]),
    };
}

/** From the roster behind `@`, which knows no run figures. */
export function badgeOfMentionable(specialist: MentionableSpecialist, status: CyberBadge['status']): CyberBadge {
    const scope = specialist.accessScope ?? 'public';
    return {
        id: specialist.id,
        ...(typeof specialist.badgeNumber === 'number' ? { badgeNumber: specialist.badgeNumber } : {}),
        accessScope: scope,
        name: specialist.name, role: specialist.role, avatarUrl: specialist.avatarUrl, subtitle: SUBTITLE, status,
        facts: filled([
            { label: t('lmc.specialists.accessScope'), value: shareTierLabel(specialist.shareTier ?? (scope === 'exclusive' ? 'exclusive' : 'public')) },
            ...lineFact(specialist.businessLine),
            { label: t('lmc.staffBadge.duty'), value: specialist.duty },
            sampleFact(specialist.samplePrompt),
            { label: t('lmc.staffBadge.owner'), value: specialist.ownerName ?? '' },
        ]),
    };
}
