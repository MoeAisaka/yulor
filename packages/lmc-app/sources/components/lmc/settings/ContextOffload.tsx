/** How a pinned context reaches each turn, for the details, the preview and the budget strip. */
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { uiFont, uiRadius, uiSpace, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';
import { DialogButton } from './MarketplaceEditOverlay';
import { offloadStats } from './contextInjection';

export function ContextOffloadSummary({ item, zh }: { item: MarketplaceItemView; zh: boolean }) {
    const { theme } = useUnistyles();
    const stats = offloadStats(item);
    if (!stats) return null;
    const tone = uiTones(theme).success;
    const label = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    const value = { ...uiFont.caption, color: theme.colors.text, ...Typography.default() };
    const rows: Array<[string, string, string]> = [
        ['skill', 'Skill', item.offloadSkillSlug ?? ''],
        ['trigger', zh ? '触发场景' : 'Trigger', item.context?.triggerHint || item.description],
        ['core', zh ? '一句话底线' : 'Core rule', item.context?.coreRule ?? ''],
    ];
    return (
        <View testID="marketplace-context-offload" style={{ gap: uiSpace.sm, padding: uiSpace.md, borderRadius: uiRadius.card, borderWidth: 1, borderColor: theme.colors.divider }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <View style={{ paddingHorizontal: uiSpace.sm, paddingVertical: 2, borderRadius: uiRadius.pill, backgroundColor: tone.bg }}>
                    <Text style={{ ...uiFont.caption, color: tone.fg, ...Typography.default('semiBold') }}>{zh ? '索引外置' : 'Skill index'}</Text>
                </View>
                <Text testID="marketplace-context-offload-tokens" style={value}>
                    {zh
                        ? `每轮 ~${stats.index.toLocaleString()} tokens · 全文 ~${stats.full.toLocaleString()} · 省约 ${stats.saved}%`
                        : `~${stats.index.toLocaleString()} tokens a turn · full ~${stats.full.toLocaleString()} · ${stats.saved}% saved`}
                </Text>
            </View>
            {rows.filter(([, , text]) => text).map(([key, name, text]) => (
                <View key={key} testID={`marketplace-context-offload-${key}`} style={{ gap: 1 }}>
                    <Text style={label}>{name}</Text>
                    <Text selectable style={key === 'skill' ? { ...value, ...Typography.mono() } : value}>{text}</Text>
                </View>
            ))}
        </View>
    );
}

/** A quiet offer to move a long context behind an index. The press opens the editor already switched. */
export function ContextOffloadSuggestion({ text, onPress, zh, testID }: { text: string; onPress: () => void; zh: boolean; testID: string }) {
    const { theme } = useUnistyles();
    return (
        <View
            testID={testID}
            style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm, paddingHorizontal: uiSpace.md, paddingVertical: uiSpace.sm, borderRadius: uiRadius.card, backgroundColor: uiTones(theme).neutral.bg }}
        >
            <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{text}</Text>
            <DialogButton testID={`${testID}-action`} label={zh ? '转为索引外置' : 'Move to skill index'} onPress={onPress} />
        </View>
    );
}
