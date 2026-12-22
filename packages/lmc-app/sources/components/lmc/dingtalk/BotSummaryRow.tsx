import * as React from 'react';
import { View } from 'react-native';
import { Item } from '@/components/Item';
import { effortDisplayName } from '@/components/modelModeOptions';
import { SmoothChevron } from '@/components/lmc/SmoothCollapsible';
import { SettingsRowIcon, useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { ENGINE_NAMES } from '@/sync/engineModelCatalog';
import type { DingtalkBotEffort, DingtalkBotEngine } from '@/sync/apiDingtalk';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import type { BotModelGroup } from './DingtalkBotModelPicker';
import { shortGroupId } from './GroupChips';

const zh = () => isChineseLanguage(getCurrentLanguage());

/** "Claude · Sonnet · High", or "Automatic" when nothing is pinned. */
export function botRouteSummary(
    route: { engine: DingtalkBotEngine | null | undefined; model: string | null | undefined; effort: DingtalkBotEffort | null | undefined },
    groups: readonly BotModelGroup[],
): string {
    const model = route.model
        ? groups.flatMap((group) => group.models).find((entry) => entry.id === route.model)?.name ?? route.model
        : null;
    const effort = !route.effort ? null
        : route.effort === 'low' ? t('dingtalk.bot.effortLow')
            : route.effort === 'medium' ? t('dingtalk.bot.effortMedium')
                : route.effort === 'high' ? t('dingtalk.bot.effortHigh')
                    : effortDisplayName(route.effort);
    const parts = [route.engine ? ENGINE_NAMES[route.engine] : null, model].filter(Boolean);
    const label = zh() ? '默认路由' : 'Route';
    return `${label}: ${[parts.length > 0 ? parts.join(' · ') : t('dingtalk.bot.auto'), effort].filter(Boolean).join(' · ')}`;
}

export function botCardSummary(templateId: string | null | undefined): string {
    const label = zh() ? '卡片模板' : 'Card';
    return `${label}: ${templateId ? shortGroupId(templateId) : (zh() ? '未设置' : 'none')}`;
}

/** The header that stands in for a collapsed block of robot settings. */
export function BotSummaryRow({ testID, title, summary, expanded, onToggle, showDivider }: {
    testID: string;
    title: string;
    summary: string;
    expanded: boolean;
    onToggle: () => void;
    showDivider?: boolean;
}) {
    const tokens = useSettingsTokens();
    return (
        <View testID={testID}>
            <Item
                title={title}
                subtitle={summary}
                subtitleLines={0}
                icon={<SettingsRowIcon name="options-outline" />}
                rightElement={<SmoothChevron expanded={expanded} mode="down-up" size={16} color={tokens.theme.colors.groupped.chevron} />}
                showChevron={false}
                showDivider={showDivider}
                onPress={onToggle}
            />
        </View>
    );
}
