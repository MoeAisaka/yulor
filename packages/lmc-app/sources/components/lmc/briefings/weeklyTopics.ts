/** Pure rules for the week's fixed topics. */
import type { BriefingWeeklyTopic } from '@/sync/apiBriefings';

export const MAX_WEEKLY_TOPICS = 5;

export function weeklyTopicsOf(topics: readonly BriefingWeeklyTopic[] | null | undefined): BriefingWeeklyTopic[] {
    return (topics ?? []).filter((topic) => topic.title.trim()).slice(0, MAX_WEEKLY_TOPICS);
}

/** Five beside each other, three and two, or a stack on a phone. */
export function topicColumns(paneWidth: number, count: number): number {
    const most = paneWidth >= 1180 ? 5 : paneWidth >= 700 ? 3 : 1;
    return Math.max(1, Math.min(most, count));
}

export function topicStatusLabel(topic: Pick<BriefingWeeklyTopic, 'status' | 'statusLabel'>, zh: boolean): string {
    if (topic.statusLabel?.trim()) return topic.statusLabel.trim();
    const labels = {
        on_track: zh ? '正常推进' : 'On track',
        highlight: zh ? '本周亮点' : 'Highlight',
        watch: zh ? '需要留意' : 'Watch',
        risk: zh ? '存在风险' : 'At risk',
    };
    return labels[topic.status] ?? labels.on_track;
}

/** The question shown, and the facts that go with it. */
export function topicAsk(topic: BriefingWeeklyTopic, zh: boolean): { question: string; about: string } {
    const question = topic.askPrompt?.trim() || (zh ? `「${topic.title}」目前进展如何？有什么风险，下一步做什么？` : `How is "${topic.title}" going? What are the risks and the next step?`);
    const about = [topic.slot, topic.title, topicStatusLabel(topic, zh), topic.keyMetric, topic.summary, ...topic.bullets].map((part) => part?.trim()).filter(Boolean).join(zh ? '；' : '; ');
    return { question, about };
}
