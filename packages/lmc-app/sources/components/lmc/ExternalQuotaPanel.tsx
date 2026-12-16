import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { DashboardCard } from '@/components/usage/DashboardCard';
import { Text } from '@/components/StyledText';
import { AccountQuotaCards, accountQuotaCardStyles, quotaGridLayout } from './AccountQuotaCards';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { lmcColors } from './lmcColors';
import { SegmentedTabs, StableTabPanels } from './SegmentedTabs';
import { getCurrentLanguage, t } from '@/text';
import { quotaCardsCollapsedByDefault, quotaToneColor } from '@/sync/quotaDisplay';
import { externalCardSummary, externalMetricTone } from '@/sync/externalQuotaDisplay';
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

/** Which operator cards a person opened or closed, kept while the page lives (as for the AI cards). */
const rememberedCollapse = new Map<string, boolean>();

/**
 * Operator quota cards (data plans, balances) in the same anatomy as the AI
 * quota cards: one header line, then compact meters. In the account menu they
 * fold to a one-line summary, by default once there are three.
 */
export function ExternalQuotaCardsView({
    title,
    data,
    failed = false,
    collapsible = false,
}: {
    title: string;
    data: ExternalQuotaWidgetPayload | null;
    failed?: boolean;
    collapsible?: boolean;
}) {
    const { theme } = useUnistyles();
    const s = accountQuotaCardStyles;
    const [width, setWidth] = React.useState(320);
    const [selectedCardId, setSelectedCardId] = React.useState<string>('all');
    const [collapseOverrides, setCollapseOverrides] = React.useState<Record<string, boolean>>(() => Object.fromEntries(rememberedCollapse));
    const zh = getCurrentLanguage().startsWith('zh');
    const cards = data?.cards ?? [];
    // A folding list is already short; the filter chips stay where cards are always open.
    const showFilter = !collapsible && cards.length >= 2;
    const effectiveSelected = showFilter && selectedCardId !== 'all' && cards.some((c) => c.id === selectedCardId) ? selectedCardId : 'all';
    const visibleCards = effectiveSelected === 'all' ? cards : cards.filter((c) => c.id === effectiveSelected);
    const cols = width >= 900 && visibleCards.length >= 3 ? 3 : width >= 550 && visibleCards.length >= 2 ? 2 : 1;
    const grid = quotaGridLayout({ count: cols, containerWidth: width });
    const collapsedByDefault = quotaCardsCollapsedByDefault(cards.length);
    const collapseKey = (id: string) => `${title}\u0000${id}`;
    const isCollapsed = (id: string) => collapsible && (collapseOverrides[collapseKey(id)] ?? collapsedByDefault);
    const toggleCollapsed = (id: string) => {
        const next = !isCollapsed(id);
        rememberedCollapse.set(collapseKey(id), next);
        setCollapseOverrides((prev) => ({ ...prev, [collapseKey(id)]: next }));
    };

    return (
        <View style={{ gap: 8 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
            {!data && (
                <Text style={s.note}>
                    {failed ? failedText(title) : loadingText(title)}
                </Text>
            )}
            {showFilter && (
                <View style={s.manageBar} testID="external-quota-card-filter">
                    {[{ id: 'all', title: zh ? `全部 (${cards.length})` : `All (${cards.length})` }, ...cards].map((item) => {
                        const active = effectiveSelected === item.id;
                        return (
                            <Pressable
                                key={item.id}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                onPress={() => setSelectedCardId(item.id)}
                                style={({ pressed }) => [
                                    s.manageChip,
                                    active ? { backgroundColor: lmcColors(theme).brandSoft, borderColor: lmcColors(theme).brandInk } : s.manageChipActive,
                                    pressed && { opacity: 0.75 },
                                ]}
                            >
                                <Text style={[s.manageChipText, { fontSize: 11 }, active && { color: lmcColors(theme).brandInk }]}>
                                    {item.title}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
            )}
            <View testID="external-quota-grid" style={grid.container}>
                {visibleCards.map((card) => {
                    const stale = failed || card.stale;
                    const collapsed = isCollapsed(card.id);
                    const summary = collapsed ? externalCardSummary(card, failed) : [];
                    const staleLabel = stale ? <Text numberOfLines={1} style={s.note}>{card.staleLabel || staleBadgeText()}</Text> : null;
                    const header = (
                        <View style={s.header}>
                            <View style={s.headerMain}>
                                <Ionicons
                                    name={(card.icon as React.ComponentProps<typeof Ionicons>['name']) || 'stats-chart-outline'}
                                    size={16}
                                    color={theme.colors.textSecondary}
                                />
                                {/* Titles are the operator's words and can be long; the figures beside them are not cut. */}
                                <Text numberOfLines={1} style={[s.name, { flexShrink: 1 }]}>{card.title}</Text>
                            </View>
                            <View style={s.headerSide}>
                                {collapsed ? (
                                    <View
                                        testID={`external-quota-summary-${card.id}`}
                                        style={s.summary}
                                        accessibilityLabel={summary.length
                                            ? summary.map((figure) => `${figure.label} ${figure.text}`).join(' · ')
                                            : (card.emptyText || card.staleLabel || staleBadgeText())}
                                    >
                                        {summary.length
                                            ? summary.map((figure) => (
                                                <Text
                                                    key={figure.id}
                                                    numberOfLines={1}
                                                    style={[s.summaryFigure, {
                                                        color: figure.tone === 'good' ? theme.colors.text
                                                            : figure.tone === 'unknown' ? theme.colors.textSecondary
                                                                : quotaToneColor(figure.tone, theme.dark),
                                                    }]}
                                                >
                                                    {figure.text}
                                                </Text>
                                            ))
                                            : staleLabel ?? <Text style={s.note}>—</Text>}
                                    </View>
                                ) : staleLabel}
                                {collapsible && <SmoothChevron mode="down-up" expanded={!collapsed} size={14} color={theme.colors.textSecondary} />}
                            </View>
                        </View>
                    );
                    const details = (
                        <View style={[s.body, cols > 1 && s.bodyFill]}>
                            {!card.metrics.length && !!card.emptyText && (
                                <Text style={s.note}>{card.emptyText}</Text>
                            )}
                            {card.metrics.map((metric) => {
                                const percent = metric.percent !== null
                                    ? Math.max(0, Math.min(100, metric.percent))
                                    : null;
                                return (
                                    <View key={metric.id} testID="external-quota-metric" style={{ gap: 4 }}>
                                        <View style={s.windowHead}>
                                            <Text numberOfLines={1} style={[s.label, { flexShrink: 1 }]}>{metric.label}</Text>
                                            <Text numberOfLines={1} style={{ flexShrink: 0 }}>
                                                <Text style={[s.value, { fontVariant: ['tabular-nums'] }]}>{metric.remainingText}</Text>
                                                {!!metric.totalText && <Text style={s.note}> {metric.totalText}</Text>}
                                            </Text>
                                        </View>
                                        <View
                                            accessibilityRole="progressbar"
                                            accessibilityLabel={metric.label}
                                            accessibilityValue={percent === null ? { text: '—' } : { min: 0, max: 100, now: percent }}
                                            style={s.track}
                                        >
                                            {percent !== null && (
                                                <View style={{ position: 'absolute', height: 5, borderRadius: 3, width: `${percent}%`, backgroundColor: quotaToneColor(externalMetricTone(metric, stale), theme.dark) }} />
                                            )}
                                        </View>
                                        {(metric.metaLeft || metric.metaRight) && (
                                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', columnGap: 8, flexWrap: 'wrap' }}>
                                                <Text style={s.note}>{metric.metaLeft ?? ''}</Text>
                                                <Text style={s.note}>{metric.metaRight ?? ''}</Text>
                                            </View>
                                        )}
                                    </View>
                                );
                            })}
                            {!!card.footerText && (
                                <Text style={[s.note, { fontSize: 10, lineHeight: 14 }, cols > 1 && { marginTop: 'auto' }]}>{card.footerText}</Text>
                            )}
                        </View>
                    );
                    return (
                        <DashboardCard
                            key={card.id}
                            testID={`external-quota-card-${card.id}`}
                            style={[s.card, grid.card, collapsed && { alignSelf: 'flex-start' }]}
                        >
                            {collapsible ? (
                                <Pressable
                                    interaction="none"
                                    testID={`external-quota-toggle-${card.id}`}
                                    accessibilityRole="button"
                                    accessibilityState={{ expanded: !collapsed }}
                                    aria-expanded={!collapsed}
                                    accessibilityLabel={t(collapsed ? 'localFeatures.quotaExpandCard' : 'localFeatures.quotaCollapseCard', { name: card.title })}
                                    onPress={() => toggleCollapsed(card.id)}
                                    hitSlop={8}
                                >
                                    {header}
                                </Pressable>
                            ) : header}
                            {collapsible ? (
                                <SmoothCollapsible expanded={!collapsed} style={{ flexGrow: 1 }}>
                                    {details}
                                </SmoothCollapsible>
                            ) : details}
                        </DashboardCard>
                    );
                })}
            </View>
            {!!data?.footnote && <Text style={s.note}>{data.footnote}</Text>}
        </View>
    );
}

/**
 * Renders AI quota cards alongside any operator-configured external quota tabs
 * (backed by Streamable HTTP MCP or HTTP JSON providers). When no external tabs
 * are configured or authorized for the current account, renders AI quota cards directly.
 */
export function ExternalQuotaPanel({
    tabTrackRadius,
    ...props
}: React.ComponentProps<typeof AccountQuotaCards> & { tabTrackRadius?: number }) {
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
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2 }}>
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
                        <ExternalQuotaCardsView title={title} data={st.data} failed={st.failed} collapsible={props.collapsible} />
                    </View>
                ),
            };
        }),
    ];

    return (
        <View style={{ gap: 12 }}>
            <SegmentedTabs
                items={segmentItems}
                selected={selectedTab}
                onSelect={setSelectedTab}
                idPrefix={idPrefix}
                testID="quota-tabs"
                trackRadius={tabTrackRadius}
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
