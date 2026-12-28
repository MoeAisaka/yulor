import * as React from 'react';
import { Image, Platform, ScrollView, TextInput, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { openImagePreview } from '@/components/ImagePreviewModal';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { SlidingRowThumb, SlidingThumb, useSlidingRowThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { lmcColors, uiFont, uiHeight, uiRadius, uiSpace, uiStableGutter, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useNewSessionDraft } from '@/hooks/useNewSessionDraft';
import { paneMotionAllowed, usePaneMotion } from '@/hooks/usePaneMotion';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useMarketplaceStore, type MarketplaceItemView } from '@/sync/apiMarketplace';
import { storage } from '@/sync/storage';
import { useCommunityFeatures } from '@/sync/useMemberHonors';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { useWorkspaceBus } from '../workspaceBusStore';
import { openChangelog } from '../ChangelogDialog';
import { openFeedback } from '../FeedbackDialog';
import { openLanSshGuide } from '../lazyDialogs';
import { openLeaderboard } from '../LeaderboardDialog';
import { openMarketplace } from '../MarketplaceDialog';
import { openReflectDialog } from '../ReflectDialog';
import { openReviewQueueDialog } from '../ReviewQueueDialog';
import { openMissionsHub, openScheduledRoutines } from '../ScheduledRoutinesDialog';
import { openLmcSettings } from '../settings/LmcSettingsDialog';
import { SettingsSegmentedControl } from '../settings/settingsPrimitives';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';
import { openUsage } from '../UsageDialog';
import { openYulorTierDialog } from '../YulorTierDialog';
import {
    WIKI_ACTION_LABELS,
    WIKI_ARTICLES,
    WIKI_CATEGORIES,
    WIKI_OS_OPTIONS,
    arrangeWikiCategory,
    detectWikiOs,
    filterWikiArticles,
    groupWikiCapabilities,
    isWikiOsAware,
    resolveWikiArticle,
    resolveWikiPermissions,
    searchWikiArticles,
    type WikiActionKey,
    type WikiArticle,
    type WikiCategory,
    type WikiOs,
    type WikiRole,
    type WikiText,
} from './wikiCatalog';
import {
    WIKI_ASK_STARTERS,
    answerWikiQuestion,
    buildWikiAskSessionPrompt,
} from './wikiAsk';
import { WIKI_SHOTS, type WikiShot } from './wikiShots';

/** Below this the categories move from a side column to a row of chips. */
const WIDE_BREAKPOINT = 720;

type Section = WikiCategory | 'ask' | 'capabilities';

const CATEGORY_ICONS: Record<Section, keyof typeof Ionicons.glyphMap> = {
    quickstart: 'rocket-outline',
    ask: 'sparkles-outline',
    capabilities: 'cube-outline',
    autonomy: 'git-network-outline',
    devices: 'laptop-outline',
    team: 'people-outline',
    governance: 'shield-checkmark-outline',
};
const ASK_LABEL: WikiText = { zh: '直接问 Yulor', en: 'Ask Yulor' };
const CAPABILITIES_LABEL: WikiText = { zh: '我的可用能力', en: 'My capabilities' };

const ROLE_LABELS: Record<WikiRole, WikiText> = {
    member: { zh: '成员', en: 'Member' },
    co_admin: { zh: '协管员', en: 'Co-admin' },
    executive: { zh: '高管', en: 'Executive' },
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

/** Remembered while the app is open, so the guide does not forget a choice when it is closed. */
let pickedOs: WikiOs | null = null;

function shotUri(image: WikiShot['light']): string {
    if (typeof image === 'string') return image;
    return typeof image === 'object' ? image.uri : Image.resolveAssetSource(image)?.uri ?? '';
}

/** A small picture beside the text; pressing it opens the full size. */
function ShotThumbnail({ id, shot, wide }: { id: string; shot: WikiShot; wide: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = useZh();
    const caption = zh ? shot.caption.zh : shot.caption.en;
    const uri = shotUri(theme.dark ? shot.dark : shot.light);
    return (
        <Pressable
            testID={`wiki-shot-${id}`}
            accessibilityRole="imagebutton"
            accessibilityLabel={zh ? `查看大图：${caption}` : `View larger: ${caption}`}
            onPress={() => openImagePreview(uri, caption)}
            style={({ pressed }) => ({ width: wide ? 248 : 216, maxWidth: '100%', flexShrink: 0, alignSelf: 'flex-start', gap: 6, borderRadius: uiRadius.control, opacity: pressed ? 0.8 : 1 })}
        >
            <View style={{ width: '100%', aspectRatio: 16 / 10, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, overflow: 'hidden', backgroundColor: colors.subtle }}>
                <Image source={{ uri }} accessibilityIgnoresInvertColors resizeMode="cover" style={{ width: '100%', height: '100%' }} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Ionicons name="expand-outline" size={12} color={theme.colors.textSecondary} />
                <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>{caption}</Text>
            </View>
        </Pressable>
    );
}

function ArticleCard({ article, os, wide, phone, expanded, onToggle, onAction, onLayoutY }: {
    article: WikiArticle;
    os: WikiOs;
    wide: boolean;
    phone: boolean;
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
    const { steps, tips } = resolveWikiArticle(article, { zh, os, phone });
    const shot = WIKI_SHOTS[article.id];
    const thumbnail = shot ? <ShotThumbnail id={article.id} shot={shot} wide={wide} /> : null;
    const heading = (
        <>
            <View style={{ width: 32, height: 32, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle }}>
                <Ionicons name={article.icon} size={17} color={colors.brandInk} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: uiSpace.sm }}>
                    <Text accessibilityRole="header" style={{ ...uiFont.chat, color: theme.colors.text, ...Typography.default('semiBold') }}>{pick(article.title)}</Text>
                    {phone && article.formFactor === 'desktop' ? (
                        <View testID={`wiki-desktop-badge-${article.id}`} style={{ paddingHorizontal: 7, paddingVertical: 1, borderRadius: uiRadius.pill, backgroundColor: colors.subtle }}>
                            <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? '电脑端' : 'Computer'}</Text>
                        </View>
                    ) : null}
                </View>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>{pick(article.summary).replace(/`/g, '')}</Text>
            </View>
        </>
    );
    const text = (
        <View style={{ gap: uiSpace.md, ...(wide ? { flex: 1, minWidth: 0 } : {}) }}>
            {wide ? null : thumbnail}
            <View style={{ gap: uiSpace.sm }}>
                {steps.map((step, index) => (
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
    const body = (
        <View style={{ flexDirection: wide ? 'row' : 'column', gap: uiSpace.xl, paddingHorizontal: uiSpace.lg, paddingBottom: uiSpace.lg }}>
            {text}
            {wide ? thumbnail : null}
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
            <JumpButton testID="wiki-open-marketplace" label={zh ? WIKI_ACTION_LABELS.marketplace.zh : WIKI_ACTION_LABELS.marketplace.en} onPress={onOpenMarketplace} />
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
        </View>
    );
}

function WikiAskPane({
    draft,
    submitted,
    onDraftChange,
    onSubmit,
    articles,
    os,
    phone,
    onOpenArticle,
    onAction,
    onAskInCurrentSession,
    onAskInNewSession,
    activeSessionTitle,
    feedbackEnabled,
}: {
    draft: string;
    submitted: string;
    onDraftChange: (value: string) => void;
    onSubmit: (value?: string) => void;
    articles: readonly WikiArticle[];
    os: WikiOs;
    phone: boolean;
    onOpenArticle: (article: WikiArticle) => void;
    onAction: (action: WikiActionKey) => void;
    onAskInCurrentSession: (prompt: string) => void;
    onAskInNewSession: (prompt: string) => void;
    activeSessionTitle: string | null;
    feedbackEnabled: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const zh = useZh();
    const { data } = useMarketplaceStore();
    const answer = React.useMemo(() => answerWikiQuestion({
        question: submitted,
        articles,
        capabilities: data?.items ?? [],
        zh,
        os,
        phone,
    }), [submitted, articles, data?.items, zh, os, phone]);
    const handoffPrompt = React.useMemo(() => buildWikiAskSessionPrompt({
        question: submitted,
        matchedArticles: answer.matchedArticles.map((hit) => hit.article),
        matchedCapabilities: answer.matchedCapabilities,
        zh,
    }), [submitted, answer.matchedArticles, answer.matchedCapabilities, zh]);
    const pick = (text: WikiText) => (zh ? text.zh : text.en);
    const hasQuestion = submitted.trim().length > 0;
    const secondary = { ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() };

    return (
        <View testID="wiki-ask-pane" style={{ gap: uiSpace.md }}>
            <Text style={secondary}>
                {zh
                    ? '直接描述你想做什么或遇到的问题：先即时检索使用指南和你的可用能力，也可以一键带问题进入对话让 Yulor 帮着处理。'
                    : 'Describe what you want to do or ask: check matching guides and live capabilities first, or hand the question straight to Yulor in chat.'}
            </Text>

            <View style={{ gap: uiSpace.sm, padding: uiSpace.md, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                    <Ionicons name="sparkles-outline" size={16} color={colors.brandInk} />
                    <TextInput
                        testID="wiki-ask-input"
                        accessibilityLabel={zh ? '输入你想问 Yulor 的问题' : 'Ask Yulor a question'}
                        value={draft}
                        onChangeText={onDraftChange}
                        onSubmitEditing={() => onSubmit()}
                        returnKeyType="search"
                        placeholder={zh ? '例如：怎么绑定电脑、怎么收藏会话、有什么取数工具？' : 'e.g. How do I bind my PC, star a chat, or find available tools?'}
                        placeholderTextColor={theme.colors.textSecondary}
                        style={{ flex: 1, minWidth: 0, minHeight: uiHeight.md, fontSize: uiFont.body.fontSize, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
                    />
                    {draft.length > 0 ? (
                        <Pressable
                            testID="wiki-ask-clear"
                            accessibilityRole="button"
                            accessibilityLabel={zh ? '清空问题' : 'Clear question'}
                            onPress={() => { onDraftChange(''); onSubmit(''); }}
                            style={{ width: uiHeight.sm, height: uiHeight.sm, borderRadius: uiRadius.tag, alignItems: 'center', justifyContent: 'center' }}
                        >
                            <Ionicons name="close" size={14} color={theme.colors.textSecondary} />
                        </Pressable>
                    ) : null}
                    <Pressable
                        testID="wiki-ask-submit"
                        accessibilityRole="button"
                        accessibilityLabel={zh ? '提问' : 'Ask'}
                        disabled={!draft.trim()}
                        onPress={() => onSubmit()}
                        style={({ pressed }) => ({
                            height: uiHeight.md,
                            paddingHorizontal: uiSpace.md,
                            borderRadius: uiRadius.control,
                            backgroundColor: draft.trim() ? colors.brand : colors.subtle,
                            alignItems: 'center',
                            justifyContent: 'center',
                            opacity: pressed ? 0.8 : 1,
                        })}
                    >
                        <Text style={{ ...uiFont.bodySm, color: draft.trim() ? colors.onBrand : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {zh ? '立即查找' : 'Find answer'}
                        </Text>
                    </Pressable>
                </View>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {WIKI_ASK_STARTERS.map((starter, index) => (
                        <Pressable
                            key={index}
                            testID={`wiki-ask-starter-${index}`}
                            accessibilityRole="button"
                            onPress={() => {
                                const text = pick(starter);
                                onDraftChange(text);
                                onSubmit(text);
                            }}
                            style={({ pressed }) => ({
                                maxWidth: '100%',
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: uiRadius.pill,
                                borderWidth: 1,
                                borderColor: colors.border,
                                backgroundColor: colors.subtle,
                                opacity: pressed ? 0.72 : 1,
                            })}
                        >
                            <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default() }}>
                                {pick(starter)}
                            </Text>
                        </Pressable>
                    ))}
                </View>
            </View>

            {hasQuestion ? (
                <View testID="wiki-ask-results" style={{ gap: uiSpace.md }}>
                    {answer.matchedArticles.length > 0 ? (
                        <View style={{ gap: uiSpace.sm }}>
                            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? `相关使用指南 · ${answer.matchedArticles.length} 篇` : `Matching guides · ${answer.matchedArticles.length}`}
                            </Text>
                            {answer.matchedArticles.map(({ article, previewSteps }) => (
                                <View
                                    key={article.id}
                                    testID={`wiki-ask-hit-${article.id}`}
                                    style={{ gap: uiSpace.sm, padding: uiSpace.lg, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                                        <View style={{ width: 28, height: 28, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle }}>
                                            <Ionicons name={article.icon} size={15} color={colors.brandInk} />
                                        </View>
                                        <View style={{ flex: 1, minWidth: 0 }}>
                                            <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{pick(article.title)}</Text>
                                            <Text numberOfLines={2} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{pick(article.summary).replace(/`/g, '')}</Text>
                                        </View>
                                    </View>
                                    {previewSteps.length > 0 ? (
                                        <View style={{ gap: 4 }}>
                                            {previewSteps.map((step, idx) => (
                                                <View key={idx} style={{ flexDirection: 'row', gap: 8 }}>
                                                    <Text style={{ width: 14, textAlign: 'right', ...uiFont.bodySm, color: colors.tertiary, ...Typography.mono() }}>{idx + 1}</Text>
                                                    <GuideText text={step} color={theme.colors.text} />
                                                </View>
                                            ))}
                                        </View>
                                    ) : null}
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm, paddingTop: 2 }}>
                                        <Pressable
                                            testID={`wiki-ask-open-article-${article.id}`}
                                            accessibilityRole="button"
                                            onPress={() => onOpenArticle(article)}
                                            style={({ pressed }) => ({
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 5,
                                                height: uiHeight.sm,
                                                paddingHorizontal: 10,
                                                borderRadius: uiRadius.control,
                                                borderWidth: 1,
                                                borderColor: colors.border,
                                                opacity: pressed ? 0.72 : 1,
                                            })}
                                        >
                                            <Ionicons name="book-outline" size={13} color={theme.colors.text} />
                                            <Text style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '查看完整指南' : 'Read full guide'}</Text>
                                        </Pressable>
                                        {article.action ? (
                                            <JumpButton
                                                testID={`wiki-ask-action-${article.id}`}
                                                label={pick(WIKI_ACTION_LABELS[article.action])}
                                                onPress={() => onAction(article.action!)}
                                            />
                                        ) : null}
                                    </View>
                                </View>
                            ))}
                        </View>
                    ) : null}

                    {answer.matchedCapabilities.length > 0 ? (
                        <View testID="wiki-ask-capabilities" style={{ gap: uiSpace.sm, padding: uiSpace.lg, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: uiSpace.sm }}>
                                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '你账号下匹配到的可用能力' : 'Matching capabilities for your account'}
                                </Text>
                                <Pressable
                                    testID="wiki-ask-open-marketplace"
                                    accessibilityRole="button"
                                    onPress={() => onAction('marketplace')}
                                    style={({ pressed }) => ({ paddingHorizontal: 6, paddingVertical: 2, borderRadius: uiRadius.tag, opacity: pressed ? 0.7 : 1 })}
                                >
                                    <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>{zh ? '打开能力市场' : 'Open Marketplace'}</Text>
                                </Pressable>
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {answer.matchedCapabilities.map((item) => (
                                    <View
                                        key={item.id}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 5,
                                            maxWidth: '100%',
                                            minHeight: uiHeight.sm,
                                            paddingHorizontal: 10,
                                            borderRadius: uiRadius.pill,
                                            backgroundColor: item.enabled ? colors.brandSoft : 'transparent',
                                            borderWidth: 1,
                                            borderColor: item.enabled ? 'transparent' : colors.border,
                                        }}
                                    >
                                        <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: item.enabled ? colors.brandInk : theme.colors.textSecondary, ...Typography.default() }}>
                                            {zh ? item.name : item.nameEn}
                                        </Text>
                                        {item.workflow?.slashCommand ? (
                                            <Text style={{ ...uiFont.micro, color: item.enabled ? colors.brandInk : theme.colors.textSecondary, ...Typography.mono() }}>
                                                /{item.workflow.slashCommand}
                                            </Text>
                                        ) : null}
                                    </View>
                                ))}
                            </View>
                        </View>
                    ) : null}

                    <View
                        testID="wiki-ask-handoff-card"
                        style={{
                            gap: uiSpace.sm,
                            padding: uiSpace.lg,
                            borderRadius: uiRadius.card,
                            borderWidth: 1,
                            borderColor: answer.hasDirectMatch ? colors.border : tones.accent.border,
                            backgroundColor: answer.hasDirectMatch ? colors.subtle : tones.accent.bg,
                        }}
                    >
                        <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {answer.hasDirectMatch
                                ? (zh ? '需要结合当前项目直接问 AI？' : 'Want Yulor to walk you through it in chat?')
                                : (zh ? '指南里没有直接命中，直接把问题交给 Yulor 吧' : 'No direct guide match yet. Ask Yulor in chat directly.')}
                        </Text>
                        <Text style={secondary}>
                            {activeSessionTitle
                                ? (zh
                                    ? `可一键填入当前会话「${activeSessionTitle}」的输入框，或新建独立会话继续提问。`
                                    : `Insert directly into "${activeSessionTitle}" or start a fresh chat with this question.`)
                                : (zh
                                    ? '会帮你整理好问题上下文并自动填入新会话输入框，确认即可发送。'
                                    : 'Prefills a new chat with your question and context so you can send right away.')}
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm, paddingTop: 2 }}>
                            {activeSessionTitle ? (
                                <Pressable
                                    testID="wiki-ask-send-current"
                                    accessibilityRole="button"
                                    onPress={() => onAskInCurrentSession(handoffPrompt)}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 6,
                                        height: uiHeight.md,
                                        paddingHorizontal: uiSpace.md,
                                        borderRadius: uiRadius.control,
                                        backgroundColor: colors.brand,
                                        opacity: pressed ? 0.8 : 1,
                                    })}
                                >
                                    <Ionicons name="chatbubble-ellipses-outline" size={14} color={colors.onBrand} />
                                    <Text style={{ ...uiFont.bodySm, color: colors.onBrand, ...Typography.default('semiBold') }}>
                                        {zh ? '填入当前会话继续问' : 'Ask in current chat'}
                                    </Text>
                                </Pressable>
                            ) : null}
                            <Pressable
                                testID="wiki-ask-new-session"
                                accessibilityRole="button"
                                onPress={() => onAskInNewSession(handoffPrompt)}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 6,
                                    height: uiHeight.md,
                                    paddingHorizontal: uiSpace.md,
                                    borderRadius: uiRadius.control,
                                    backgroundColor: activeSessionTitle ? theme.colors.surface : colors.brand,
                                    borderWidth: activeSessionTitle ? 1 : 0,
                                    borderColor: colors.border,
                                    opacity: pressed ? 0.8 : 1,
                                })}
                            >
                                <Ionicons name="add-circle-outline" size={14} color={activeSessionTitle ? theme.colors.text : colors.onBrand} />
                                <Text style={{ ...uiFont.bodySm, color: activeSessionTitle ? theme.colors.text : colors.onBrand, ...Typography.default('semiBold') }}>
                                    {zh ? '新开会话直接问 Yulor' : 'Ask in a new chat'}
                                </Text>
                            </Pressable>
                            {feedbackEnabled ? (
                                <Pressable
                                    testID="wiki-ask-feedback"
                                    accessibilityRole="button"
                                    onPress={() => onAction('feedback')}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 5,
                                        height: uiHeight.md,
                                        paddingHorizontal: uiSpace.md,
                                        borderRadius: uiRadius.control,
                                        opacity: pressed ? 0.7 : 1,
                                    })}
                                >
                                    <Ionicons name="bulb-outline" size={14} color={theme.colors.textSecondary} />
                                    <Text style={{ ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {zh ? '缺功能？去提反馈' : 'Request feature'}
                                    </Text>
                                </Pressable>
                            ) : null}
                        </View>
                    </View>
                </View>
            ) : null}
        </View>
    );
}

export function WikiPanel({ initialArticleId, onClose }: { initialArticleId?: string; onClose: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = useZh();
    const router = useRouter();
    const permissions = useWikiPermissions();
    const communityConfig = useCommunityFeatures();
    const wide = useWindowDimensions().width >= WIDE_BREAKPOINT;
    const phone = !wide || Platform.OS !== 'web';
    const [os, setOs] = React.useState<WikiOs>(() => pickedOs ?? detectWikiOs(typeof navigator === 'undefined' ? undefined : navigator) ?? 'windows');
    const [unfolded, setUnfolded] = React.useState<Partial<Record<Section, boolean>>>({});
    const articles = React.useMemo(() => filterWikiArticles(WIKI_ARTICLES, permissions), [permissions]);
    const initial = React.useMemo(() => articles.find((article) => article.id === initialArticleId), [articles, initialArticleId]);
    const [chosen, setChosen] = React.useState<Section | null>(null);
    const [query, setQuery] = React.useState('');
    const [askDraft, setAskDraft] = React.useState('');
    const [askSubmitted, setAskSubmitted] = React.useState('');
    const [open, setOpen] = React.useState<Record<string, boolean>>({});
    const scrollRef = React.useRef<ScrollView>(null);
    const jumped = React.useRef(false);
    const spot = React.useRef<{ card?: number; fold?: number }>({});
    const chipsRef = React.useRef<ScrollView>(null);

    const activeSessionInfo = React.useMemo(() => {
        const state = storage.getState();
        const sid = state.currentViewingSessionId;
        if (!sid) return null;
        const sess = state.sessions?.[sid];
        if (!sess) return null;
        const name = sess.customName?.trim() || sess.metadata?.summary?.text?.trim() || sess.metadata?.name?.trim() || (zh ? '当前会话' : 'Current chat');
        return { id: sid, title: name };
    }, [zh]);

    const sections = React.useMemo(() => {
        const [first, ...rest] = WIKI_CATEGORIES
            .map(({ key, label }) => ({ key: key as Section, label, count: articles.filter((article) => article.category === key).length }))
            .filter((section) => section.count > 0);
        return [
            first,
            { key: 'ask' as Section, label: ASK_LABEL, count: 0 },
            { key: 'capabilities' as Section, label: CAPABILITIES_LABEL, count: 0 },
            ...rest,
        ];
    }, [articles]);
    // A role that changes while reading can take a category away; the first one is always there.
    const wanted = chosen ?? initial?.category ?? 'quickstart';
    const section = sections.some(({ key }) => key === wanted) ? wanted : 'quickstart';
    const searching = query.trim().length > 0;
    const { first, main, folded } = searching ? { first: [], main: searchWikiArticles(articles, query, zh), folded: [] }
        : (section === 'capabilities' || section === 'ask') ? { first: [], main: [], folded: [] }
            : arrangeWikiCategory(articles, section, phone);
    // Someone sent straight to a folded article finds it open.
    const unfold = unfolded[section] ?? folded.some((article) => article.id === initial?.id);
    const osAware = [...first, ...main, ...(unfold ? folded : [])].some((article) => isWikiOsAware(article, phone));
    const label = (text: WikiText) => (zh ? text.zh : text.en);

    const chipX = React.useRef<Partial<Record<Section, number>>>({});
    const revealChip = (key: Section, animated = Platform.OS !== 'web' || paneMotionAllowed()) => chipsRef.current?.scrollTo({ x: Math.max(0, (chipX.current[key] ?? 0) - 40), animated });
    const pane = searching ? 'search' : section;
    const paneMotion = usePaneMotion<string>(pane, sections.map(({ key }) => key));
    const activeTab = searching ? null : section;
    const rowThumb = useSlidingRowThumb(wide ? activeTab : null);
    const chipThumb = useSlidingThumb(wide ? null : activeTab, sections.map(({ key }) => key).join('|'));
    const thumbed = wide ? rowThumb.spot !== null : chipThumb.box !== null;

    const choose = (next: Section) => {
        setChosen(next);
        revealChip(next);
        setQuery('');
        scrollRef.current?.scrollTo({ y: 0, animated: false });
    };
    const openAskWith = (text: string) => {
        const clean = text.trim();
        setAskDraft(clean);
        setAskSubmitted(clean);
        setChosen('ask');
        revealChip('ask');
        setQuery('');
        scrollRef.current?.scrollTo({ y: 0, animated: false });
    };
    const openArticleFromAsk = (article: WikiArticle) => {
        setQuery('');
        setChosen(article.category);
        revealChip(article.category);
        setOpen((state) => ({ ...state, [article.id]: true }));
        setUnfolded((state) => ({ ...state, [article.category]: true }));
        scrollRef.current?.scrollTo({ y: 0, animated: false });
    };
    const askInCurrentSession = (prompt: string) => {
        if (!activeSessionInfo || !prompt.trim()) return;
        useWorkspaceBus.getState().insertIntoComposer(activeSessionInfo.id, prompt);
        useWorkspaceBus.getState().requestFocusComposer(activeSessionInfo.id);
        onClose();
    };
    const askInNewSession = (prompt: string) => {
        if (prompt.trim()) {
            useNewSessionDraft.getState().setInput(prompt);
        }
        onClose();
        setTimeout(() => router.navigate('/new'), 0);
    };
    const jump = (action: WikiActionKey) => {
        // The changelog is read and closed again, so the guide stays open under it.
        if (action === 'changelog') { openChangelog(); return; }
        onClose();
        const run: Record<Exclude<WikiActionKey, 'changelog'>, () => void> = {
            new_session: () => router.navigate('/new'),
            marketplace: () => openMarketplace(),
            feedback: openFeedback,
            leaderboard: openLeaderboard,
            routines: openScheduledRoutines,
            missions: openMissionsHub,
            review_queue: openReviewQueueDialog,
            reflect: openReflectDialog,
            tier: openYulorTierDialog,
            connect_pc: () => openLanSshGuide(),
            usage: openUsage,
            members: () => openLmcSettings('members'),
            devices: () => openLmcSettings('devices'),
            memory: () => openLmcSettings('appearance'),
            notifications: () => openLmcSettings('notifications'),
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
    const chipProps = (key: Section, active: boolean) => {
        const { ref, onLayout } = chipThumb.segmentProps(key);
        return {
            ref,
            onLayout: (event: LayoutChangeEvent) => { onLayout(event); chipX.current[key] = event.nativeEvent.layout.x; if (active) revealChip(key, false); },
        };
    };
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
                {...(wide ? { ref: rowThumb.rowRef(key) } : chipProps(key, active))}
                onPress={() => choose(key)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, height: wide ? 36 : uiHeight.md, paddingHorizontal: wide ? 10 : uiSpace.md, borderRadius: uiRadius.control, zIndex: 1, backgroundColor: active && !thumbed ? colors.rowSelected : 'transparent' }}
            >
                {wide ? <Ionicons name={CATEGORY_ICONS[key]} size={16} color={active ? colors.brandInk : theme.colors.textSecondary} /> : null}
                <StableTabLabel label={label(text)} active={active} color={ink} style={uiFont.bodySm} align={wide ? 'flex-start' : 'center'} />
                {wide && count > 0 ? <Text style={{ marginLeft: 'auto', ...uiFont.micro, color: colors.tertiary, ...Typography.mono() }}>{count}</Text> : null}
            </Pressable>
        );
    });

    const current = sections.find(({ key }) => key === section)!;
    const inset = wide ? uiSpace.xl : uiSpace.md;
    // Goes once to the article the guide was opened for. One in the fold is measured from the fold's own top.
    const land = (known: { card?: number; fold?: number }) => {
        if (jumped.current) return;
        const { card: y, fold } = Object.assign(spot.current, known);
        if (y === undefined || fold === undefined) return;
        jumped.current = true;
        scrollRef.current?.scrollTo({ y: Math.max(0, inset + fold + y - uiSpace.md), animated: false });
    };
    const card = (article: WikiArticle) => (
        <ArticleCard
            key={article.id}
            article={article}
            os={os}
            wide={wide}
            phone={phone}
            expanded={wide || (open[article.id] ?? article.id === initial?.id)}
            onToggle={wide ? undefined : () => setOpen((state) => ({ ...state, [article.id]: !(state[article.id] ?? article.id === initial?.id) }))}
            onAction={jump}
            onLayoutY={article.id === initial?.id ? (y) => land({ card: y, ...(folded.includes(article) ? {} : { fold: 0 }) }) : undefined}
        />
    );
    const groupLabel = (text: string) => <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{text}</Text>;
    return (
        <View testID="wiki-panel" style={{ flex: 1, minHeight: 0, flexDirection: wide ? 'row' : 'column' }}>
            {wide ? (
                <View style={{ width: 228, flexShrink: 0, padding: uiSpace.md, gap: uiSpace.md, borderRightWidth: 1, borderColor: theme.colors.divider }}>
                    {search}
                    <View accessibilityRole="tablist" style={{ position: 'relative', gap: 2 }}>
                        <SlidingRowThumb testID="wiki-category-thumb" state={rowThumb} style={{ borderRadius: uiRadius.control, backgroundColor: colors.rowSelected }} />
                        {tabs}
                    </View>
                </View>
            ) : (
                <View style={{ flexShrink: 0, gap: uiSpace.sm, paddingTop: uiSpace.md, paddingBottom: uiSpace.sm, borderBottomWidth: 1, borderColor: theme.colors.divider }}>
                    <View style={{ paddingHorizontal: uiSpace.md }}>{search}</View>
                    <ScrollView ref={chipsRef} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" accessibilityRole="tablist" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 4, paddingHorizontal: uiSpace.md }}>
                        <SlidingThumb testID="wiki-category-thumb" state={chipThumb} style={{ top: 0, height: uiHeight.md, borderRadius: uiRadius.control, backgroundColor: colors.rowSelected }} />
                        {tabs}
                    </ScrollView>
                </View>
            )}
            <ScrollView
                ref={scrollRef}
                testID="wiki-content"
                keyboardShouldPersistTaps="handled"
                style={[{ flex: 1, minWidth: 0, minHeight: 0 }, Platform.OS === 'web' && uiStableGutter]}
                contentContainerStyle={{ padding: inset, paddingBottom: uiSpace.xl }}
            >
                <View key={pane} testID={`wiki-pane-${pane}`} {...paneMotion} style={{ gap: uiSpace.md }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: uiSpace.sm, minHeight: uiHeight.md }}>
                    <Text accessibilityRole="header" style={{ ...uiFont.title, color: theme.colors.text, ...Typography.default('semiBold') }}>
                        {searching ? (zh ? `找到 ${main.length} 篇` : `${main.length} ${main.length === 1 ? 'result' : 'results'}`) : label(current.label)}
                    </Text>
                    {osAware ? <SettingsSegmentedControl testID="wiki-os" testIDPrefix="wiki-os" size="sm" value={os} options={WIKI_OS_OPTIONS} onChange={(next) => { pickedOs = next; setOs(next); }} /> : null}
                </View>
                {!searching && section === 'ask' ? (
                    <WikiAskPane
                        draft={askDraft}
                        submitted={askSubmitted}
                        onDraftChange={setAskDraft}
                        onSubmit={(override) => setAskSubmitted((override ?? askDraft).trim())}
                        articles={articles}
                        os={os}
                        phone={phone}
                        onOpenArticle={openArticleFromAsk}
                        onAction={jump}
                        onAskInCurrentSession={askInCurrentSession}
                        onAskInNewSession={askInNewSession}
                        activeSessionTitle={activeSessionInfo?.title ?? null}
                        feedbackEnabled={communityConfig.communityPlazaEnabled || communityConfig.feedbackBoardEnabled}
                    />
                ) : null}
                {!searching && section === 'capabilities' ? <MyCapabilities onOpenMarketplace={() => jump('marketplace')} /> : null}
                {first.length > 0 && main.length > 0 ? groupLabel(zh ? '手机上常用' : 'Best on your phone') : null}
                {first.map(card)}
                {first.length > 0 && main.length > 0 ? groupLabel(zh ? '其他功能' : 'Everything else') : null}
                {main.map(card)}
                {folded.length > 0 ? (
                    <Pressable
                        testID="wiki-desktop-fold"
                        accessibilityRole="button"
                        accessibilityState={{ expanded: unfold }}
                        aria-expanded={unfold}
                        onPress={() => setUnfolded((state) => ({ ...state, [section]: !unfold }))}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: uiHeight.lg, paddingHorizontal: uiSpace.lg, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}
                    >
                        <Ionicons name="desktop-outline" size={15} color={theme.colors.textSecondary} />
                        <Text style={{ flex: 1, ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {zh ? `${unfold ? '收起' : '展开'}电脑端操作指引（${folded.length} 篇）` : `${unfold ? 'Hide' : 'Show'} guides for a computer (${folded.length})`}
                        </Text>
                        <SmoothChevron expanded={unfold} mode="forward-down" size={16} color={theme.colors.textSecondary} />
                    </Pressable>
                ) : null}
                {folded.length > 0 ? (
                    <View onLayout={(event) => land({ fold: event.nativeEvent.layout.y })} style={{ marginTop: -uiSpace.md }}>
                        <SmoothCollapsible expanded={unfold} unmountWhenCollapsed>
                            <View style={{ gap: uiSpace.md, paddingTop: uiSpace.md }}>{folded.map(card)}</View>
                        </SmoothCollapsible>
                    </View>
                ) : null}
                {searching && main.length > 0 ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: uiSpace.sm, padding: uiSpace.md, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
                        <Text style={{ flex: 1, minWidth: 180, ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {zh ? '还是没找到想问的？可以直接向 Yulor 提问。' : 'Still need help? Ask Yulor directly.'}
                        </Text>
                        <JumpButton
                            testID="wiki-search-ask-more"
                            label={zh ? '直接问 Yulor' : 'Ask Yulor'}
                            onPress={() => openAskWith(query)}
                        />
                    </View>
                ) : null}
                {searching && main.length === 0 ? (
                    <View testID="wiki-no-results" style={{ gap: uiSpace.sm, padding: uiSpace.lg, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
                        <Text style={{ ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {zh ? '指南里没有直接匹配到相关条目，换个词试试，或者直接问 Yulor。' : 'Nothing matches in the guide yet. Try another word or ask Yulor directly.'}
                        </Text>
                        <JumpButton
                            testID="wiki-search-ask-cta"
                            label={zh ? `直接问 Yulor：「${query.trim().slice(0, 20)}」` : 'Ask Yulor directly'}
                            onPress={() => openAskWith(query)}
                        />
                    </View>
                ) : null}
                </View>
            </ScrollView>
        </View>
    );
}
