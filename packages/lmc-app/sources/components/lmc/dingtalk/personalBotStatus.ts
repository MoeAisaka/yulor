import type { SettingsTone } from '@/components/lmc/settings/settingsPrimitives';
import type { DingtalkBlockedGroupEntry, DingtalkBotStatus } from '@/sync/apiDingtalk';
import { getDateLocale, t } from '@/text';

/** Connection badge shared by the member's own card and the administrator's whitelist section. */
export function personalBotStateBadge(state: DingtalkBotStatus['state']): { label: string; tone: SettingsTone } {
    switch (state) {
        case 'connected': return { label: t('dingtalk.bot.stateConnected'), tone: 'success' };
        case 'connecting': return { label: t('dingtalk.bot.stateConnecting'), tone: 'accent' };
        case 'reconnecting': return { label: t('dingtalk.bot.stateReconnecting'), tone: 'warning' };
        case 'error': return { label: t('dingtalk.bot.stateError'), tone: 'danger' };
        default: return { label: t('dingtalk.bot.stateStopped'), tone: 'neutral' };
    }
}

export function blockedGroupSummary(entry: DingtalkBlockedGroupEntry): string {
    const seen = new Date(entry.lastSeenAt);
    return [
        entry.title ? entry.conversationId : '',
        entry.lastSenderName ? t('dingtalk.bot.blockedFrom', { name: entry.lastSenderName }) : '',
        t('dingtalk.bot.blockedHits', { count: entry.hitCount }),
        Number.isNaN(seen.getTime()) ? '' : seen.toLocaleString(getDateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    ].filter(Boolean).join(' · ');
}
