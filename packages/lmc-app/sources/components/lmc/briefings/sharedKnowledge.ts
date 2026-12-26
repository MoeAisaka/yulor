/** What the Reading Room says about the team's shared knowledge, apart from how it looks. */
import type { SharedKnowledgeItem, SharedKnowledgeOverview, SharedKnowledgeQueryResult, SharedKnowledgeUnitCount, SharedKnowledgeUnitType } from '@/sync/apiBriefings';
import { t } from '@/text';

export function unitTypeLabel(type: SharedKnowledgeUnitType): string {
    switch (type) {
        case 'procedure': return t('lmc.crystals.typeProcedure');
        case 'decision': return t('lmc.crystals.typeDecision');
        case 'insight': return t('lmc.crystals.typeInsight');
        case 'plan': return t('lmc.crystals.typePlan');
        case 'learning': return t('lmc.crystals.typeLearning');
        case 'event': return t('lmc.crystals.typeEvent');
        case 'context': return t('lmc.crystals.typeContext');
        // A type this version does not know yet reads as a plain fact, as it does on the server.
        default: return t('lmc.crystals.typeFact');
    }
}

export const importancePercent = (importance: number) => Math.round(Math.max(0, Math.min(1, Number.isFinite(importance) ? importance : 0)) * 100);

/** The types to choose from. The chosen one stays, even when its last entry has just gone. */
export function typeChoices(counts: readonly SharedKnowledgeUnitCount[], chosen: SharedKnowledgeUnitType | null): SharedKnowledgeUnitCount[] {
    const present = counts.filter((entry) => entry.count > 0);
    return chosen && !present.some((entry) => entry.id === chosen) ? [...present, { id: chosen, count: 0 }] : present;
}

/** The answer came from a service that is down and left nothing behind to show. */
export const isUnreachable = (answer: Pick<SharedKnowledgeOverview, 'degraded' | 'totalCount'>) => answer.degraded && answer.totalCount === 0;

/** Takes the newer totals from an answer. An outage does not wipe what is already on the page; it only marks it as old. */
export function withAnswer(base: SharedKnowledgeOverview, answer: SharedKnowledgeQueryResult, featured: SharedKnowledgeItem[] | null): SharedKnowledgeOverview {
    if (isUnreachable(answer)) return { ...base, degraded: true };
    const { enabled, degraded, totalCount, updatedAt, unitTypes } = answer;
    return { enabled, degraded, totalCount, updatedAt, unitTypes, featured: featured ?? base.featured };
}

/** The question for a new chat, with the whole entry as reference material. */
export function composeCrystalAsk(item: SharedKnowledgeItem): string {
    return `${t('lmc.crystals.askQuestion', { title: item.title })}\n\n${t('lmc.crystals.askNote')}\n\n### ${item.title}\n${item.content}`;
}

/** The entry as it is copied: its title once, then the text. */
export function crystalText(item: SharedKnowledgeItem): string {
    return item.content.startsWith(item.title) ? item.content : `${item.title}\n\n${item.content}`;
}
