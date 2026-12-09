import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { DashboardCard } from '@/components/usage/DashboardCard';
import { Text } from '@/components/StyledText';
import { AccountQuotaCards } from './AccountQuotaCards';
import { SegmentedTabs, StableTabPanels } from './SegmentedTabs';
import { getCurrentLanguage } from '@/text';
import {
    useExternalQuotaTabs,
    type ExternalQuotaWidgetPayload,
} from '@/sync/useExternalQuotaTabs';

function primaryQuotaTabLabel(): string {
    const lang = getCurrentLanguage();
    if (lang === 'zh-Hans' || lang === 'zh-SG') return 'AI 额度';
    if (lang === 'zh-TW' || lang === 'zh-HK' || lang === 'zh-MO') return 'AI 額度';
    if (lang === 'ja') return 'AI クォータ';
    return 'AI Quota';
}

function loadingText(title: string): string {
    const lang = getCurrentLanguage();
    if (lang.startsWith('zh')) return `正在读取${title}…`;
    return `Loading ${title}…`;
}

function failedText(title: string): string {
    const lang = getCurrentLanguage();
    if (lang.startsWith('zh')) return `${title}暂时无法读取，请重试。`;
    return `Unable to load ${title}. Please retry.`;
}

function staleBadgeText(): string {
    return getCurrentLanguage().startsWith('zh') ? '上次数据' : 'Stale';
}

function refreshAccessibilityLabel(title: string): string {
    return getCurrentLanguage().startsWith('zh') ? `刷新${title}` : `Refresh ${title}`;
}

export function ExternalQuotaCardsView({
    title,
    data,
    failed = false,
}: {
    title: string;
    data: ExternalQuotaWidgetPayload | null;
    failed?: boolean;
}) {
    const { theme } = useUnistyles();
    const [width, setWidth] = React.useState(320);
    const muted = { fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary };

    return (
        <View style={{ gap: 10 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
            {!data && (
                <Text style={muted}>
                    {failed ? failedText(title) : loadingText(title)}
                </Text>
            )}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
                {data?.cards.map((card) => (
                    <DashboardCard
                        key={card.id}
                        style={{
                            width: width >= 550 ? (width - 12) / 2 : '100%',
                            flexGrow: 1,
                            padding: 14,
                            borderRadius: 16,
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            backgroundColor: theme.colors.surface,
                            gap: 14,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                            <Ionicons
                                name={(card.icon as React.ComponentProps<typeof Ionicons>['name']) || 'stats-chart-outline'}
                                size={16}
                                color={theme.colors.textSecondary}
                            />
                            <Text style={{ flex: 1, fontSize: 14, fontWeight: '600', color: theme.colors.text }}>
                                {card.title}
                            </Text>
                            {(failed || card.stale) && (
                                <Text style={muted}>{card.staleLabel || staleBadgeText()}</Text>
                            )}
                        </View>
                        {!card.metrics.length && !!card.emptyText && (
                            <Text style={muted}>{card.emptyText}</Text>
                        )}
                        {card.metrics.map((metric, idx) => {
                            const percent = metric.percent !== null
                                ? Math.max(0, Math.min(100, metric.percent))
                                : null;
                            const barColor = (failed || card.stale || metric.tone === 'muted')
                                ? theme.colors.textSecondary
                                : metric.tone === 'warning'
                                    ? '#C58B43'
                                    : '#538EE8';
                            return (
                                <View
                                    key={metric.id}
                                    testID="external-quota-metric"
                                    style={{
                                        gap: 7,
                                        ...(idx ? { borderTopWidth: 1, borderColor: theme.colors.divider, paddingTop: 12 } : {}),
                                    }}
                                >
                                    <Text style={{ fontSize: 12, color: theme.colors.text }}>{metric.label}</Text>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 5 }}>
                                        <Text
                                            style={{
                                                fontSize: 24,
                                                lineHeight: 29,
                                                fontWeight: '600',
                                                fontVariant: ['tabular-nums'],
                                                color: theme.colors.text,
                                            }}
                                        >
                                            {metric.remainingText}
                                        </Text>
                                        {!!metric.totalText && <Text style={muted}>{metric.totalText}</Text>}
                                    </View>
                                    <View
                                        accessibilityRole="progressbar"
                                        accessibilityLabel={metric.label}
                                        accessibilityValue={percent === null ? { text: '—' } : { min: 0, max: 100, now: percent }}
                                        style={{ height: 5, borderRadius: 3, backgroundColor: theme.colors.divider }}
                                    >
                                        {percent !== null && (
                                            <View style={{ height: 5, borderRadius: 3, width: `${percent}%`, backgroundColor: barColor }} />
                                        )}
                                    </View>
                                    {(metric.metaLeft || metric.metaRight) && (
                                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                            <Text style={muted}>{metric.metaLeft ?? ''}</Text>
                                            <Text style={muted}>{metric.metaRight ?? ''}</Text>
                                        </View>
                                    )}
                                </View>
                            );
                        })}
                        {!!card.footerText && (
                            <Text style={[muted, { fontSize: 10 }]}>{card.footerText}</Text>
                        )}
                    </DashboardCard>
                ))}
            </View>
            {!!data?.footnote && <Text style={muted}>{data.footnote}</Text>}
        </View>
    );
}

/**
 * Renders AI quota cards alongside any operator-configured external quota tabs
 * (backed by Streamable HTTP MCP or HTTP JSON providers). When no external tabs
 * are configured or authorized for the current account, renders AI quota cards directly.
 */
export function ExternalQuotaPanel(props: React.ComponentProps<typeof AccountQuotaCards>) {
    const { theme } = useUnistyles();
    const { tabs, tabStates, refreshTab } = useExternalQuotaTabs(true);
    const [selectedTab, setSelectedTab] = React.useState<string>('ai');
    const idPrefix = React.useId();

    React.useEffect(() => {
        if (selectedTab !== 'ai' && !tabs.some((tab) => tab.id === selectedTab)) {
            setSelectedTab('ai');
        }
    }, [tabs, selectedTab]);

    if (tabs.length === 0) {
        return <AccountQuotaCards {...props} />;
    }

    const segmentItems = [
        { value: 'ai', label: primaryQuotaTabLabel() },
        ...tabs.map((tab) => ({ value: tab.id, label: tab.label })),
    ];

    const panelItems = [
        { value: 'ai', children: <AccountQuotaCards {...props} /> },
        ...tabs.map((tab) => {
            const st = tabStates[tab.id] ?? { data: null, loading: true, failed: false, forbidden: false };
            const title = st.data?.title || tab.label;
            return {
                value: tab.id,
                children: (
                    <View style={{ gap: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={{ color: theme.colors.textSecondary, fontSize: 12 }}>{title}</Text>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={refreshAccessibilityLabel(title)}
                                onPress={() => void refreshTab(tab.id)}
                                disabled={st.loading}
                                style={{ width: 32, height: 32, borderRadius: 16, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
                            >
                                {st.loading ? (
                                    <ActivityIndicator size="small" />
                                ) : (
                                    <Ionicons name="refresh-outline" size={16} color={theme.colors.textSecondary} />
                                )}
                            </Pressable>
                        </View>
                        <ExternalQuotaCardsView title={title} data={st.data} failed={st.failed} />
                    </View>
                ),
            };
        }),
    ];

    return (
        <View style={{ gap: 10 }}>
            <SegmentedTabs
                items={segmentItems}
                selected={selectedTab}
                onSelect={setSelectedTab}
                idPrefix={idPrefix}
                testID="quota-tabs"
            />
            <StableTabPanels
                fitContent
                selected={selectedTab}
                idPrefix={idPrefix}
                testID="quota-tab-panels"
                items={panelItems}
            />
        </View>
    );
}
