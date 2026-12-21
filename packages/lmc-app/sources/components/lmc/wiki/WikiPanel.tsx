import * as React from 'react';
import { Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { lmcColors, uiFont, uiHeight, uiRadius, uiSpace, uiStableGutter } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useMarketplaceStore, type MarketplaceItemView } from '@/sync/apiMarketplace';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { openChangelog } from '../ChangelogDialog';
import { openFeedback } from '../FeedbackDialog';
import { openLanSshGuide } from '../lazyDialogs';
import { openLeaderboard } from '../LeaderboardDialog';
import { openReflectDialog } from '../ReflectDialog';
import { openReviewQueueDialog } from '../ReviewQueueDialog';
import { openMissionsHub, openScheduledRoutines } from '../ScheduledRoutinesDialog';
import { openLmcSettings } from '../settings/LmcSettingsDialog';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';
import { openUsage } from '../UsageDialog';
import {
    WIKI_ACTION_LABELS,
    WIKI_ARTICLES,
    WIKI_CATEGORIES,
    filterWikiArticles,
    groupWikiCapabilities,
    resolveWikiPermissions,
    searchWikiArticles,
    type WikiActionKey,
    type WikiArticle,
    type WikiCategory,
    type WikiRole,
    type WikiText,
} from './wikiCatalog';

/** Below this the categories move from a side column to a row of chips. */
const WIDE_BREAKPOINT = 720;

type Section = WikiCategory | 'capabilities';

const CATEGORY_ICONS: Record<Section, keyof typeof Ionicons.glyphMap> = {
    quickstart: 'rocket-outline',
    capabilities: 'cube-outline',
    autonomy: 'git-network-outline',
    devices: 'laptop-outline',
    team: 'people-outline',
    governance: 'shield-checkmark-outline',
};
const CAPABILITIES_LABEL: WikiText = { zh: '我的可用能力', en: 'My capabilities' };

const ROLE_LABELS: Record<WikiRole, WikiText> = {
    member: { zh: '成员', en: 'Member' },
    co_admin: { zh: '协管员', en: 'Co-admin' },
    admin: { zh: '管理员', en: 'Admin' },
    owner: { zh: '所有者', en: 'Owner' },
};

const useZh = () => isChineseLanguage(getCurrentLanguage());

function useWikiPermissions() {
    const { loaded, accountId, role, isAdmin } = useCurrentLmcAccount();
    return React.useMemo(() => resolveWikiPermissions({ loaded, accountId, role, isAdmin }), [loaded, accountId, role, isAdmin]);
}

/** Says for whom the guide is cut, so a missing topic does not look like a mistake. */
export function WikiRoleBadge() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = useZh();
    const { role } = useWikiPermissions();
    const label = zh ? `当前视图：${ROLE_LABELS[role].zh}` : `View: ${ROLE_LABELS[role].en}`;
    return (
        <View testID="wiki-role-badge" style={{ paddingHorizontal: 9, paddingVertical: 2, borderRadius: uiRadius.pill, backgroundColor: colors.subtle }}>
            <Text numberOfLines={1} style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>{label}</Text>
        </View>
    );
}

/** Text with `keys and commands` set apart. */
function GuideText({ text, color }: { text: string; color: string }) {
    const { theme } = useUnistyles();
    return (
        <Text selectable style={{ flex: 1, minWidth: 0, ...uiFont.body, color, ...Typography.default() }}>
            {text.split('`').map((part, index) => index % 2 === 0 ? part : (
                <Text key={index} style={{ fontSize: uiFont.bodySm.fontSize, color: theme.colors.text, backgroundColor: lmcColors(theme).subtle, borderRadius: 4, paddingHorizontal: 4, ...Typography.mono() }}>{part}</Text>
            ))}
        </Text>
    );
}

function JumpButton({ label, onPress, testID }: { label: string; onPress: () => void; testID: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={onPress}
            style={({ pressed }) => ({ alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6, height: uiHeight.md, paddingHorizontal: uiSpace.md, borderRadius: uiRadius.control, backgroundColor: colors.brandSoft, opacity: pressed ? 0.75 : 1 })}
        >
            <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.bodySm, color: colors.brandInk, ...Typography.default('semiBold') }}>{label}</Text>
            <Ionicons name="arrow-forward" size={14} color={colors.brandInk} />
        </Pressable>
    );
}

function ArticleCard({ article, expanded, onToggle, onAction, onLayoutY }: {
    article: WikiArticle;
    expanded: boolean;
    /** Absent where every card is open anyway. */
    onToggle?: () => void;
    onAction: (action: WikiActionKey) => void;
    onLayoutY?: (y: number) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = useZh();
    const pick = (text: WikiText) => (zh ? text.zh : text.en);
    const tips = (zh ? article.tips?.zh : article.tips?.en) ?? [];
    const heading = (
        <>
            <View style={{ width: 32, height: 32, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle }}>
                <Ionicons name={article.icon} size={17} color={colors.brandInk} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text accessibilityRole="header" style={{ ...uiFont.chat, color: theme.colors.text, ...Typography.default('semiBold') }}>{pick(article.title)}</Text>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>{pick(article.summary).replace(/`/g, '')}</Text>
            </View>
        </>
    );
    const body = (
        <View style={{ gap: uiSpace.md, paddingHorizontal: uiSpace.lg, paddingBottom: uiSpace.lg }}>
            <View style={{ gap: uiSpace.sm }}>
                {(zh ? article.steps.zh : article.steps.en).map((step, index) => (
                    <View key={index} style={{ flexDirection: 'row', gap: 10 }}>
                        <Text style={{ width: 16, textAlign: 'right', ...uiFont.body, color: colors.tertiary, ...Typography.mono() }}>{index + 1}</Text>
                        <GuideText text={step} color={theme.colors.text} />
                    </View>
                ))}
            </View>
            {tips.length > 0 ? (
                <View style={{ gap: 4, padding: uiSpace.md, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}>
                    {tips.map((tip, index) => (
                        <View key={index} style={{ flexDirection: 'row', gap: uiSpace.sm }}>
                            <Ionicons name="bulb-outline" size={13} color={theme.colors.textSecondary} style={{ marginTop: 5 }} />
                            <GuideText text={tip} color={theme.colors.textSecondary} />
                        </View>
                    ))}
                </View>
            ) : null}
            {article.action ? <JumpButton testID={`wiki-action-${article.id}`} label={pick(WIKI_ACTION_LABELS[article.action])} onPress={() => onAction(article.action!)} /> : null}
        </View>
    );
    const row = { flexDirection: 'row', alignItems: 'flex-start', gap: uiSpace.md, padding: uiSpace.lg } as const;
    return (
        <View
            testID={`wiki-article-${article.id}`}
            onLayout={onLayoutY ? (event) => onLayoutY(event.nativeEvent.layout.y) : undefined}
            style={{ borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, overflow: 'hidden' }}
        >
            {onToggle ? (
                <>
                    {/* The card clips it, so its corners are the card's minus the border. */}
                    <Pressable testID={`wiki-toggle-${article.id}`} accessibilityRole="button" accessibilityLabel={pick(article.title)} accessibilityState={{ expanded }} aria-expanded={expanded} onPress={onToggle} style={{ ...row, borderRadius: uiRadius.card - 1 }}>
                        {heading}
                        <View style={{ marginTop: 6 }}><SmoothChevron expanded={expanded} mode="forward-down" size={16} color={theme.colors.textSecondary} /></View>
                    </Pressable>
                    <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>{body}</SmoothCollapsible>
                </>
            ) : <><View style={row}>{heading}</View>{body}</>}
        </View>
    );
}

const KIND_LABELS: Record<MarketplaceItemView['kind'], WikiText> = {
    mcp: { zh: 'MCP 工具', en: 'MCP tools' },
    skill: { zh: '技能', en: 'Skills' },
    workflow: { zh: '工作流', en: 'Workflows' },
    context: { zh: '固定上下文', en: 'Pinned contexts' },
};
const CHIP_LIMIT = 12;

function MyCapabilities({ onOpenMarketplace }: { onOpenMarketplace: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = useZh();
    const { data, error } = useMarketplaceStore();
    const groups = React.useMemo(() => groupWikiCapabilities(data?.items ?? []), [data?.items]);
    const secondary = { ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() };
    const chips = (items: MarketplaceItemView[], on: boolean) => (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {items.slice(0, CHIP_LIMIT).map((item) => (
                <View key={item.id} testID={`wiki-capability-${item.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%', minHeight: uiHeight.sm, paddingHorizontal: 10, borderRadius: uiRadius.pill, backgroundColor: on ? colors.brandSoft : 'transparent', borderWidth: 1, borderColor: on ? 'transparent' : colors.border }}>
                    <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: on ? colors.brandInk : theme.colors.textSecondary, ...Typography.default() }}>{zh ? item.name : item.nameEn}</Text>
                    {item.workflow?.slashCommand ? <Text style={{ ...uiFont.micro, color: on ? colors.brandInk : theme.colors.textSecondary, ...Typography.mono() }}>/{item.workflow.slashCommand}</Text> : null}
                </View>
            ))}
            {items.length > CHIP_LIMIT ? <Text style={{ ...uiFont.caption, alignSelf: 'center', color: theme.colors.textSecondary }}>{zh ? `另有 ${items.length - CHIP_LIMIT} 项` : `${items.length - CHIP_LIMIT} more`}</Text> : null}
        </View>
    );
    return (
        <View testID="wiki-capabilities" style={{ gap: uiSpace.md }}>
            <Text style={secondary}>{zh ? '根据你的账号和所在部门实时显示。已开启的会在会话中直接可用，其余可以在能力市场里开启。' : 'Live for your account and department. What is on works in your sessions right away; turn on the rest in the Marketplace.'}</Text>
            {!data ? (
                <Text testID="wiki-capabilities-status" style={secondary}>{error ? (zh ? '暂时读不到能力列表，可以直接打开能力市场查看。' : 'The list is not available right now. Open the Marketplace instead.') : (zh ? '正在读取…' : 'Loading…')}</Text>
            ) : groups.map((group) => (
                <View key={group.kind} testID={`wiki-capabilities-${group.kind}`} style={{ gap: 10, padding: uiSpace.lg, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: uiSpace.sm }}>
                        <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? KIND_LABELS[group.kind].zh : KIND_LABELS[group.kind].en}</Text>
                        <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary }}>{zh ? `已开启 ${group.enabled.length} · 可开启 ${group.available.length}` : `${group.enabled.length} on · ${group.available.length} available`}</Text>
                    </View>
                    {group.enabled.length > 0 ? chips(group.enabled, true) : null}
                    {group.available.length > 0 ? chips(group.available, false) : null}
                    {group.enabled.length + group.available.length === 0 ? <Text style={secondary}>{zh ? '暂时没有对你开放的项目' : 'Nothing is open to you here yet'}</Text> : null}
                </View>
            ))}
            <JumpButton testID="wiki-open-marketplace" label={zh ? WIKI_ACTION_LABELS.marketplace.zh : WIKI_ACTION_LABELS.marketplace.en} onPress={onOpenMarketplace} />
        </View>
    );
}

export function WikiPanel({ initialArticleId, onClose }: { initialArticleId?: string; onClose: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = useZh();
    const router = useRouter();
    const permissions = useWikiPermissions();
    const wide = useWindowDimensions().width >= WIDE_BREAKPOINT;
    const articles = React.useMemo(() => filterWikiArticles(WIKI_ARTICLES, permissions), [permissions]);
    const initial = React.useMemo(() => articles.find((article) => article.id === initialArticleId), [articles, initialArticleId]);
    const [chosen, setChosen] = React.useState<Section | null>(null);
    const [query, setQuery] = React.useState('');
    const [open, setOpen] = React.useState<Record<string, boolean>>({});
    const scrollRef = React.useRef<ScrollView>(null);
    const jumped = React.useRef(false);
    const chipsRef = React.useRef<ScrollView>(null);

    const sections = React.useMemo(() => {
        const [first, ...rest] = WIKI_CATEGORIES
            .map(({ key, label }) => ({ key: key as Section, label, count: articles.filter((article) => article.category === key).length }))
            .filter((section) => section.count > 0);
        return [first, { key: 'capabilities' as Section, label: CAPABILITIES_LABEL, count: 0 }, ...rest];
    }, [articles]);
    // A role that changes while reading can take a category away; the first one is always there.
    const wanted = chosen ?? initial?.category ?? 'quickstart';
    const section = sections.some(({ key }) => key === wanted) ? wanted : 'quickstart';
    const searching = query.trim().length > 0;
    const shown = searching ? searchWikiArticles(articles, query, zh) : articles.filter((article) => article.category === section);
    const label = (text: WikiText) => (zh ? text.zh : text.en);

    const chipX = React.useRef<Partial<Record<Section, number>>>({});
    const revealChip = (key: Section) => chipsRef.current?.scrollTo({ x: Math.max(0, (chipX.current[key] ?? 0) - 40), animated: chosen !== null });

    const choose = (next: Section) => {
        setChosen(next);
        revealChip(next);
        setQuery('');
        scrollRef.current?.scrollTo({ y: 0, animated: false });
    };
    const jump = (action: WikiActionKey) => {
        // The changelog is read and closed again, so the guide stays open under it.
        if (action === 'changelog') { openChangelog(); return; }
        onClose();
        const run: Record<Exclude<WikiActionKey, 'changelog'>, () => void> = {
            new_session: () => router.navigate('/new'),
            marketplace: () => openLmcSettings('marketplace'),
            feedback: openFeedback,
            leaderboard: openLeaderboard,
            routines: openScheduledRoutines,
            missions: openMissionsHub,
            review_queue: openReviewQueueDialog,
            reflect: openReflectDialog,
            connect_pc: () => openLanSshGuide(),
            usage: openUsage,
            members: () => openLmcSettings('members'),
            devices: () => openLmcSettings('devices'),
            memory: () => openLmcSettings('appearance'),
            notifications: () => openLmcSettings('general'),
        };
        // After this dialog has let go of the focus, so the next one can take it.
        setTimeout(run[action], 0);
    };

    const search = (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, height: uiHeight.md + 4, paddingLeft: 10, paddingRight: 4, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
            <Ionicons name="search" size={14} color={theme.colors.textSecondary} />
            <TextInput
                testID="wiki-search"
                accessibilityLabel={zh ? '搜索指南' : 'Search the guide'}
                value={query}
                onChangeText={(text) => { setQuery(text); scrollRef.current?.scrollTo({ y: 0, animated: false }); }}
                placeholder={zh ? '搜索功能或命令' : 'Search features'}
                placeholderTextColor={theme.colors.textSecondary}
                autoCapitalize="none"
                autoCorrect={false}
                style={{ flex: 1, minWidth: 0, fontSize: uiFont.bodySm.fontSize, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
            />
            {query ? (
                <Pressable testID="wiki-search-clear" accessibilityRole="button" accessibilityLabel={zh ? '清空搜索' : 'Clear search'} onPress={() => setQuery('')} style={{ width: uiHeight.sm, height: uiHeight.sm, borderRadius: uiRadius.tag, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="close" size={14} color={theme.colors.textSecondary} />
                </Pressable>
            ) : null}
        </View>
    );
    const tabs = sections.map(({ key, label: text, count }) => {
        const active = !searching && key === section;
        const ink = active ? theme.colors.text : theme.colors.textSecondary;
        return (
            <Pressable
                key={key}
                testID={`wiki-category-${key}`}
                accessibilityRole="tab"
                accessibilityLabel={label(text)}
                accessibilityState={{ selected: active }}
                aria-selected={active}
                onLayout={wide ? undefined : (event) => { chipX.current[key] = event.nativeEvent.layout.x; if (active) revealChip(key); }}
                onPress={() => choose(key)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, height: wide ? 36 : uiHeight.md, paddingHorizontal: wide ? 10 : uiSpace.md, borderRadius: uiRadius.control, backgroundColor: active ? colors.rowSelected : 'transparent' }}
            >
                {wide ? <Ionicons name={CATEGORY_ICONS[key]} size={16} color={active ? colors.brandInk : theme.colors.textSecondary} /> : null}
                <StableTabLabel label={label(text)} active={active} color={ink} style={uiFont.bodySm} align={wide ? 'flex-start' : 'center'} />
                {wide && count > 0 ? <Text style={{ marginLeft: 'auto', ...uiFont.micro, color: colors.tertiary, ...Typography.mono() }}>{count}</Text> : null}
            </Pressable>
        );
    });

    const current = sections.find(({ key }) => key === section)!;
    return (
        <View testID="wiki-panel" style={{ flex: 1, minHeight: 0, flexDirection: wide ? 'row' : 'column' }}>
            {wide ? (
                <View style={{ width: 228, flexShrink: 0, padding: uiSpace.md, gap: uiSpace.md, borderRightWidth: 1, borderColor: theme.colors.divider }}>
                    {search}
                    <View accessibilityRole="tablist" style={{ gap: 2 }}>{tabs}</View>
                </View>
            ) : (
                <View style={{ flexShrink: 0, gap: uiSpace.sm, paddingTop: uiSpace.md, paddingBottom: uiSpace.sm, borderBottomWidth: 1, borderColor: theme.colors.divider }}>
                    <View style={{ paddingHorizontal: uiSpace.md }}>{search}</View>
                    <ScrollView ref={chipsRef} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" accessibilityRole="tablist" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 4, paddingHorizontal: uiSpace.md }}>{tabs}</ScrollView>
                </View>
            )}
            <ScrollView
                ref={scrollRef}
                testID="wiki-content"
                keyboardShouldPersistTaps="handled"
                style={[{ flex: 1, minWidth: 0, minHeight: 0 }, Platform.OS === 'web' && uiStableGutter]}
                contentContainerStyle={{ gap: uiSpace.md, padding: wide ? uiSpace.xl : uiSpace.md, paddingBottom: uiSpace.xl }}
            >
                <Text accessibilityRole="header" style={{ ...uiFont.title, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {searching ? (zh ? `找到 ${shown.length} 篇` : `${shown.length} ${shown.length === 1 ? 'result' : 'results'}`) : label(current.label)}
                </Text>
                {!searching && section === 'capabilities' ? <MyCapabilities onOpenMarketplace={() => jump('marketplace')} /> : shown.map((article) => (
                    <ArticleCard
                        key={article.id}
                        article={article}
                        expanded={wide || (open[article.id] ?? article.id === initial?.id)}
                        onToggle={wide ? undefined : () => setOpen((state) => ({ ...state, [article.id]: !(state[article.id] ?? article.id === initial?.id) }))}
                        onAction={jump}
                        onLayoutY={article.id === initial?.id ? (y) => {
                            if (jumped.current) return;
                            jumped.current = true;
                            scrollRef.current?.scrollTo({ y: Math.max(0, y - uiSpace.md), animated: false });
                        } : undefined}
                    />
                ))}
                {searching && shown.length === 0 ? (
                    <Text testID="wiki-no-results" style={{ ...uiFont.bodySm, color: theme.colors.textSecondary }}>{zh ? '没有找到相关内容，换个词试试。' : 'Nothing matches. Try another word.'}</Text>
                ) : null}
            </ScrollView>
        </View>
    );
}
