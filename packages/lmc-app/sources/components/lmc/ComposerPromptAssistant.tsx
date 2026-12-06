import * as React from 'react';
import {
    ActivityIndicator,
    Modal as RNModal,
    Platform,
    ScrollView,
    TextInput,
    View,
    useWindowDimensions,
} from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { lmcColors } from './lmcColors';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import {
    computeAnchoredPopoverBox,
    popoverBackdropDataSet,
    popoverMotionDataSet,
    usePopoverPresence,
    useVisualViewportBounds,
} from './PopoverPresence';
import { useMorphButtonTransition } from './StopCircleSquareIcon';
import {
    fetchPromptSuggestions,
    optimizePromptApi,
    useMarketplaceStore,
    type PromptOptimizeMode,
    type PromptOptimizeResult,
    type PromptSuggestionCategory,
    type PromptSuggestionItem,
} from '@/sync/apiMarketplace';

type AssistantTab = 'suggest' | 'optimize';
type CategoryFilter = 'all' | PromptSuggestionCategory;

const FALLBACK_SUGGESTIONS: PromptSuggestionItem[] = [
    {
        id: 'fallback-understand',
        category: 'quickstart',
        title: '快速摸清当前项目',
        titleEn: 'Understand This Project',
        tip: '只读梳理目录结构、核心模块与启动方式，不修改文件',
        tipEn: 'Map workspace structure and run commands read-only',
        prompt: '请先只读浏览当前工作目录的结构、核心模块、启动方式和最近改动，用通俗清晰的要点给我做一份 5 分钟上手导览（暂时不要修改任何文件）。',
        promptEn: 'Please read-only inspect this workspace structure, core modules, run commands, and recent changes, then give me a concise 5-minute onboarding guide.',
    },
    {
        id: 'fallback-clarify',
        category: 'quickstart',
        title: '需求还模糊？先帮我梳理',
        titleEn: 'Clarify Vague Idea First',
        tip: '先提 3 个关键问题对齐边界，再出分步方案',
        tipEn: 'Ask 3 focused questions before proposing a plan',
        prompt: '我想实现一个想法：【在这里用大白话写下你想做什么】。\n请你先不要急着动手，先帮我梳理目标，并列出最关键的 3 个待确认问题；等我回答后再给我分步执行方案。',
        promptEn: 'I want to accomplish: [describe your idea]. Before acting, summarize your understanding and ask the 3 most important clarifying questions.',
    },
    {
        id: 'fallback-meeting',
        category: 'docs',
        title: '整理会议纪要与行动项',
        titleEn: 'Turn Notes Into Action Plan',
        tip: '从零散记录提炼结论、责任人和截止时间',
        tipEn: 'Extract decisions, owners, and due dates from notes',
        prompt: '下面是一段原始讨论记录/会议笔记，请你帮我提炼成结构化纪要：\n1. 核心结论（分点列出）\n2. 待办行动项（表格：事项 / 负责人 / 预期时间 / 依赖项）\n3. 尚未拍板的遗留问题\n\n原始内容：\n【粘贴笔记或聊天记录】',
        promptEn: 'Please organize these raw notes into: 1) Key Decisions, 2) Action Items table, 3) Open Questions.\n\nRaw notes:\n[paste notes]',
    },
    {
        id: 'fallback-bug',
        category: 'engineering',
        title: '精准排查报错与定位根因',
        titleEn: 'Debug Error & Find Root Cause',
        tip: '先定位精确文件和根因，再给最小修复并验证',
        tipEn: 'Locate root cause first, propose minimal fix, verify',
        prompt: '我遇到了一个异常问题，现象如下：\n- 触发步骤：【简述怎么复现】\n- 报错信息：【粘贴日志或截图说明】\n\n请你先排查并说明根因位置（精确到文件和行号），给出最小安全修复方案，确认后再修改代码并跑验证测试。',
        promptEn: 'I hit an error:\n- Repro steps: [steps]\n- Error/logs: [logs]\n\nPlease locate the exact root cause first, propose a minimal fix, then verify with a test.',
    },
];

const QUICK_EXAMPLES_ZH = [
    '帮我查一下这个接口为什么报错',
    '把这段讨论整理成结论和待办',
    '写一条安全的只读统计 SQL',
];

const QUICK_EXAMPLES_EN = [
    'Find why this API endpoint is failing',
    'Turn these rough notes into action items',
    'Draft a safe read-only analytics SQL query',
];

const OPTIMIZE_MODES: Array<{
    mode: PromptOptimizeMode;
    labelZh: string;
    labelEn: string;
}> = [
    { mode: 'structured', labelZh: '结构清晰', labelEn: 'Structured' },
    { mode: 'concise', labelZh: '精炼直给', labelEn: 'Concise' },
    { mode: 'clarify_first', labelZh: '先问后做', labelEn: 'Clarify First' },
];

const CATEGORY_TABS: Array<{ key: CategoryFilter; labelZh: string; labelEn: string }> = [
    { key: 'all', labelZh: '全部', labelEn: 'All' },
    { key: 'docs', labelZh: '文档', labelEn: 'Docs' },
    { key: 'engineering', labelZh: '研发', labelEn: 'Dev' },
    { key: 'product', labelZh: '产品', labelEn: 'Product' },
    { key: 'workflow', labelZh: '工作流', labelEn: 'Workflows' },
];

function categoryIcon(cat: PromptSuggestionCategory): keyof typeof Ionicons.glyphMap {
    switch (cat) {
        case 'docs':
            return 'document-text-outline';
        case 'engineering':
            return 'code-slash-outline';
        case 'product':
            return 'layers-outline';
        case 'workflow':
            return 'flash-outline';
        default:
            return 'bulb-outline';
    }
}

/**
 * Right-aligned contextual single circular button next to Send:
 * - Empty composer: calm lightbulb (Prompt Suggestions)
 * - Non-empty composer: elastic morph to luminous sparkles (Optimize Current Prompt)
 * Opens a clean editorial minimalist popover with borderless tabs,
 * scrollable category pills, spacious hairline-divided template rows, and a
 * distraction-free single-canvas prompt optimizer.
 */
export const ComposerPromptAssistant = React.memo(function ComposerPromptAssistant({
    hasText,
    getDraftText,
    onApplyPrompt,
    buttonStyle,
    engine,
}: {
    hasText: boolean;
    getDraftText: () => string;
    onApplyPrompt: (prompt: string) => void;
    buttonStyle?: any;
    engine?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width, height } = useWindowDimensions();
    const zh = isChineseLanguage(getCurrentLanguage());
    const { data: marketplaceData } = useMarketplaceStore(true);

    const [open, setOpen] = React.useState(false);
    const presence = usePopoverPresence(open, 155);
    const viewport = useVisualViewportBounds(presence.mounted);
    const triggerMorph = useMorphButtonTransition(hasText ? 'sparkles' : 'bulb', 195);
    const [activeTab, setActiveTab] = React.useState<AssistantTab>('suggest');
    const anchorRef = React.useRef<View>(null);
    const [anchorRect, setAnchorRect] = React.useState<{ x: number; y: number; width: number; height: number } | null>(null);

    // Suggestions state
    const [suggestionsLoading, setSuggestionsLoading] = React.useState(false);
    const [suggestions, setSuggestions] = React.useState<PromptSuggestionItem[]>(FALLBACK_SUGGESTIONS);
    const [category, setCategory] = React.useState<CategoryFilter>('all');

    // Optimizer state
    const [draftInput, setDraftInput] = React.useState('');
    const [mode, setMode] = React.useState<PromptOptimizeMode>('structured');
    const [optimizing, setOptimizing] = React.useState(false);
    const [optimizeError, setOptimizeError] = React.useState<string | null>(null);
    const [result, setResult] = React.useState<PromptOptimizeResult | null>(null);
    const [editedOptimized, setEditedOptimized] = React.useState('');
    const [showNotes, setShowNotes] = React.useState(false);
    const [tabSwitchDir, setTabSwitchDir] = React.useState<'left' | 'right' | null>(null);
    const [tabMotionReady, setTabMotionReady] = React.useState(false);
    const [undoSnapshot, setUndoSnapshot] = React.useState<string | null>(null);
    const reqSeqRef = React.useRef(0);

    const enabledMcpNames = React.useMemo(
        () => (marketplaceData?.items ?? [])
            .filter((i) => i.kind === 'mcp' && i.enabled)
            .map((i) => i.mcp?.serverName ?? i.id),
        [marketplaceData],
    );

    const loadSuggestions = React.useCallback(async () => {
        setSuggestionsLoading(true);
        try {
            const res = await fetchPromptSuggestions();
            if (Array.isArray(res.suggestions) && res.suggestions.length > 0) {
                setSuggestions(res.suggestions);
            }
        } catch {
            // Keep instant fallback templates quietly.
        } finally {
            setSuggestionsLoading(false);
        }
    }, []);

    const runOptimize = React.useCallback(async (textToOptimize: string, nextMode: PromptOptimizeMode) => {
        const clean = textToOptimize.trim();
        if (!clean) {
            setResult(null);
            setEditedOptimized('');
            setOptimizeError(null);
            return;
        }
        const seq = ++reqSeqRef.current;
        setOptimizing(true);
        setOptimizeError(null);
        setShowNotes(false);
        try {
            const res = await optimizePromptApi({
                text: clean,
                mode: nextMode,
                language: zh ? 'zh' : 'en',
                enabledMcps: enabledMcpNames,
                ...(engine ? { engine } : {}),
            });
            if (reqSeqRef.current !== seq) return;
            setResult(res);
            setEditedOptimized(res.optimized);
        } catch (err) {
            if (reqSeqRef.current !== seq) return;
            setOptimizeError(err instanceof Error ? err.message : (zh ? '润色失败，请重试' : 'Failed to polish prompt'));
        } finally {
            if (reqSeqRef.current === seq) {
                setOptimizing(false);
            }
        }
    }, [enabledMcpNames, engine, zh]);

    const measureComposerAnchor = React.useCallback((onDone?: () => void) => {
        const el = anchorRef.current as any;
        if (!el) {
            onDone?.();
            return;
        }
        const composerEl = typeof el.closest === 'function'
            ? el.closest('[data-yulor-focus-within="composer"]')
            : null;
        const targetEl = composerEl ?? el;
        if (typeof targetEl.getBoundingClientRect === 'function') {
            const r = targetEl.getBoundingClientRect();
            if (r.width > 0 || r.height > 0) {
                setAnchorRect({ x: r.left, y: r.top, width: r.width, height: r.height });
            }
            onDone?.();
        } else if (typeof el.measureInWindow === 'function') {
            el.measureInWindow((x: number, y: number, w: number, h: number) => {
                if (w > 0 || h > 0) {
                    setAnchorRect({ x, y, width: w, height: h });
                }
                onDone?.();
            });
        } else {
            onDone?.();
        }
    }, []);

    const handleTriggerPress = () => {
        if (open) {
            setOpen(false);
            return;
        }
        const liveDraft = getDraftText().trim();
        const initialTab: AssistantTab = liveDraft.length > 0 ? 'optimize' : 'suggest';
        setTabSwitchDir(null);
        setActiveTab(initialTab);
        setDraftInput(liveDraft);
        setOptimizeError(null);
        setShowNotes(false);

        void loadSuggestions();
        if (liveDraft.length > 0) {
            void runOptimize(liveDraft, mode);
        } else {
            setResult(null);
            setEditedOptimized('');
        }

        if (Platform.OS === 'web') {
            measureComposerAnchor(() => setOpen(true));
        } else {
            setAnchorRect(null);
            setOpen(true);
        }
    };

    const handleSwitchTab = (nextTab: AssistantTab) => {
        if (nextTab !== activeTab) {
            setTabSwitchDir(nextTab === 'optimize' ? 'right' : 'left');
        }
        setActiveTab(nextTab);
        if (nextTab === 'suggest') {
            void loadSuggestions();
        } else {
            const current = draftInput.trim() || getDraftText().trim();
            if (current && current !== draftInput) {
                setDraftInput(current);
            }
            if (current && (!result || result.original !== current)) {
                void runOptimize(current, mode);
            }
        }
    };

    const handleSelectMode = (nextMode: PromptOptimizeMode) => {
        setMode(nextMode);
        if (draftInput.trim()) {
            void runOptimize(draftInput, nextMode);
        }
    };

    const handleApplyOptimized = () => {
        const finalPrompt = editedOptimized.trim();
        if (!finalPrompt) return;
        setUndoSnapshot(getDraftText());
        onApplyPrompt(finalPrompt);
        setOpen(false);
    };

    const handleUndoLastApply = () => {
        if (undoSnapshot === null) return;
        onApplyPrompt(undoSnapshot);
        setUndoSnapshot(null);
        setOpen(false);
    };

    React.useEffect(() => {
        if (!open || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                setOpen(false);
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [open]);

    React.useEffect(() => {
        if (!presence.mounted || Platform.OS !== 'web') {
            setTabMotionReady(false);
            return;
        }
        measureComposerAnchor();
        if (typeof requestAnimationFrame !== 'function') {
            setTabMotionReady(true);
            return;
        }
        const id = requestAnimationFrame(() => setTabMotionReady(true));
        return () => cancelAnimationFrame(id);
    }, [presence.mounted, viewport, measureComposerAnchor]);

    const visibleSuggestions = React.useMemo(() => {
        if (category === 'all') return suggestions;
        return suggestions.filter((s) => s.category === category);
    }, [suggestions, category]);

    const isCompactViewport = viewport.width < 640;
    const preferredPopoverWidth = isCompactViewport && anchorRect
        ? Math.min(400, Math.max(240, anchorRect.width))
        : 420;
    const popoverBox = computeAnchoredPopoverBox(anchorRect, viewport, {
        preferredWidth: preferredPopoverWidth,
        preferredMaxHeight: isCompactViewport ? 470 : 520,
        align: 'right',
        preferredDirection: 'up',
        margin: 12,
        gap: 8,
        fallbackBottom: 84,
    });
    const popoverOrigin = popoverBox.direction === 'down' ? 'top-right' : 'bottom-right';
    const subtleSurface = theme.dark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(15, 23, 42, 0.045)';
    const hairlineColor = theme.dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.065)';
    const notesCount = (result?.improvements.length ?? 0) + (result?.tips.length ?? 0);
    const activeTabIdx = activeTab === 'suggest' ? 0 : 1;
    const activeModeIdx = Math.max(0, OPTIMIZE_MODES.findIndex((m) => m.mode === mode));
    const pillSurface = theme.dark ? 'rgba(255, 255, 255, 0.14)' : '#FFFFFF';
    const pillShadow = theme.dark ? '0 1px 2px rgba(0, 0, 0, 0.35)' : '0 1px 3px rgba(15, 23, 42, 0.08)';

    const renderUnifiedPanel = () => (
        <View
            testID="composer-prompt-assistant-popover"
            {...(Platform.OS === 'web'
                ? popoverMotionDataSet(presence.phase, popoverOrigin, popoverBox.direction)
                : {})}
            style={{
                ...(Platform.OS === 'web'
                    ? {
                        position: 'absolute' as const,
                        left: popoverBox.left,
                        ...(popoverBox.top !== undefined ? { top: popoverBox.top } : { bottom: popoverBox.bottom }),
                        width: popoverBox.width,
                        maxHeight: popoverBox.maxHeight,
                    }
                    : {
                        width: Math.min(400, width - 24),
                        maxHeight: Math.min(540, height - 96),
                    }),
                borderRadius: 22,
                overflow: 'hidden',
                backgroundColor: theme.colors.surface,
                ...lmcSurfaceBorder(theme),
                ...lmcElevation(theme, 3),
            }}
        >
            {/* Minimal Editorial Header: Sliding Segmented Pill + Quiet Close */}
            <View
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    paddingHorizontal: 14,
                    paddingTop: 12,
                    paddingBottom: 10,
                    flexShrink: 0,
                }}
            >
                <View
                    testID="prompt-assistant-tabs"
                    style={{
                        position: 'relative',
                        flexDirection: 'row',
                        padding: 3,
                        borderRadius: 999,
                        backgroundColor: subtleSurface,
                        gap: 2,
                        width: 214,
                    }}
                >
                    {Platform.OS === 'web' && (
                        <div
                            aria-hidden="true"
                            data-testid="prompt-assistant-tabs-indicator"
                            style={{
                                position: 'absolute',
                                left: 3,
                                top: 3,
                                bottom: 3,
                                pointerEvents: 'none',
                                width: 'calc((100% - 8px) / 2)',
                                borderRadius: 999,
                                backgroundColor: pillSurface,
                                boxShadow: pillShadow,
                                transform: `translateX(calc(${activeTabIdx * 100}% + ${activeTabIdx * 2}px))`,
                                transition: tabMotionReady
                                    ? 'transform 210ms cubic-bezier(.22, 1, .36, 1)'
                                    : 'none',
                                willChange: 'transform',
                            }}
                        />
                    )}
                    {([
                        {
                            key: 'suggest' as const,
                            label: zh ? '灵感模板' : 'Templates',
                            icon: 'bulb-outline' as const,
                        },
                        {
                            key: 'optimize' as const,
                            label: zh ? '润色当前' : 'Polish',
                            icon: 'sparkles' as const,
                        },
                    ]).map((tab) => {
                        const active = activeTab === tab.key;
                        return (
                            <Pressable
                                key={tab.key}
                                interaction="none"
                                testID={`prompt-assistant-tab-${tab.key}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                onPress={() => handleSwitchTab(tab.key)}
                                style={{
                                    flex: 1,
                                    minWidth: 0,
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 5,
                                    height: 30,
                                    borderRadius: 999,
                                    zIndex: 1,
                                    backgroundColor: Platform.OS === 'web'
                                        ? 'transparent'
                                        : active ? pillSurface : 'transparent',
                                    ...(Platform.OS !== 'web' && active && !theme.dark ? lmcElevation(theme, 1) : {}),
                                }}
                            >
                                <Ionicons
                                    name={tab.icon}
                                    size={13.5}
                                    color={active ? colors.brandInk : theme.colors.textSecondary}
                                />
                                <Text
                                    numberOfLines={1}
                                    style={{
                                        fontSize: 12.5,
                                        color: active ? theme.colors.text : theme.colors.textSecondary,
                                        ...Typography.default(active ? 'semiBold' : 'regular'),
                                    }}
                                >
                                    {tab.label}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>

                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close"
                    onPress={() => setOpen(false)}
                    style={({ pressed }) => ({
                        width: 28,
                        height: 28,
                        borderRadius: 14,
                        backgroundColor: pressed ? colors.rowSelected : subtleSurface,
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                    })}
                >
                    <Ionicons name="close" size={15} color={theme.colors.textSecondary} />
                </Pressable>
            </View>

            <View
                key={`prompt-assistant-pane-${activeTab}`}
                {...(Platform.OS === 'web' && tabSwitchDir
                    ? ({ dataSet: { yulorTabPanel: 'true', dir: tabSwitchDir } } as any)
                    : {})}
                style={{ flexShrink: 1, minHeight: 0 }}
            >
            {activeTab === 'suggest' ? (
                <>
                    {/* Single-line Borderless Category Rail (flexShrink: 0 so pills never clip) */}
                    <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        style={{ flexGrow: 0, flexShrink: 0 }}
                        contentContainerStyle={{
                            paddingHorizontal: 14,
                            paddingTop: 2,
                            paddingBottom: 10,
                            gap: 6,
                            alignItems: 'center',
                        }}
                    >
                        {CATEGORY_TABS.map((tab) => {
                            const active = category === tab.key;
                            return (
                                <Pressable
                                    key={tab.key}
                                    interaction="none"
                                    testID={`prompt-suggest-cat-${tab.key}`}
                                    onPress={() => setCategory(tab.key)}
                                    style={{
                                        height: 28,
                                        paddingHorizontal: 11,
                                        borderRadius: 999,
                                        flexShrink: 0,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        backgroundColor: active ? `${colors.brandInk}1D` : subtleSurface,
                                        ...(Platform.OS === 'web'
                                            ? ({ transition: 'background-color 160ms ease, color 160ms ease' } as any)
                                            : {}),
                                    }}
                                >
                                    <Text
                                        style={{
                                            fontSize: 12,
                                            lineHeight: 16,
                                            color: active ? colors.brandInk : theme.colors.textSecondary,
                                            ...Typography.default(active ? 'semiBold' : 'regular'),
                                        }}
                                    >
                                        {zh ? tab.labelZh : tab.labelEn}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </ScrollView>

                    <View style={{ height: 1, flexShrink: 0, backgroundColor: hairlineColor }} />

                    {/* Spacious Hairline-Divided Editorial Rows */}
                    <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ paddingVertical: 6, paddingHorizontal: 8 }}>
                        {suggestionsLoading && suggestions.length === 0 ? (
                            <View style={{ paddingVertical: 28, alignItems: 'center' }}>
                                <ActivityIndicator size="small" color={colors.brandInk} />
                            </View>
                        ) : visibleSuggestions.length === 0 ? (
                            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary, textAlign: 'center', paddingVertical: 24 }}>
                                {zh ? '该分类暂无模板，切到其他分类看看' : 'No templates in this category'}
                            </Text>
                        ) : (
                            visibleSuggestions.map((item, idx) => (
                                <React.Fragment key={item.id}>
                                    {idx > 0 && (
                                        <View style={{ height: 1, marginLeft: 52, marginRight: 10, backgroundColor: hairlineColor }} />
                                    )}
                                    <Pressable
                                        testID={`prompt-suggest-item-${item.id}`}
                                        onPress={() => {
                                            onApplyPrompt(zh ? item.prompt : item.promptEn);
                                            setOpen(false);
                                        }}
                                        style={({ pressed }) => ({
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 11,
                                            paddingHorizontal: 8,
                                            paddingVertical: 10,
                                            borderRadius: 12,
                                            backgroundColor: pressed ? colors.rowSelected : 'transparent',
                                        })}
                                    >
                                        <View
                                            style={{
                                                width: 32,
                                                height: 32,
                                                borderRadius: 10,
                                                backgroundColor: subtleSurface,
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                flexShrink: 0,
                                            }}
                                        >
                                            <Ionicons name={categoryIcon(item.category)} size={16} color={colors.brandInk} />
                                        </View>
                                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                            <Text
                                                numberOfLines={1}
                                                style={{
                                                    fontSize: 13.5,
                                                    lineHeight: 18,
                                                    color: theme.colors.text,
                                                    ...Typography.default('semiBold'),
                                                }}
                                            >
                                                {zh ? item.title : item.titleEn}
                                            </Text>
                                            <Text
                                                numberOfLines={1}
                                                style={{
                                                    fontSize: 12,
                                                    lineHeight: 16,
                                                    color: theme.colors.textSecondary,
                                                    ...Typography.default(),
                                                }}
                                            >
                                                {zh ? item.tip : item.tipEn}
                                            </Text>
                                        </View>
                                        <Ionicons name="chevron-forward" size={14} color={colors.tertiary} />
                                    </Pressable>
                                </React.Fragment>
                            ))
                        )}
                    </ScrollView>
                </>
            ) : (
                <>
                    {/* Compact 3-Segment Tone Bar with Smooth Sliding Indicator */}
                    <View style={{ paddingHorizontal: 14, paddingBottom: 10, flexShrink: 0 }}>
                        <View
                            style={{
                                position: 'relative',
                                flexDirection: 'row',
                                padding: 3,
                                borderRadius: 11,
                                backgroundColor: subtleSurface,
                                gap: 2,
                            }}
                        >
                            {Platform.OS === 'web' && (
                                <div
                                    aria-hidden="true"
                                    data-testid="prompt-optimizer-mode-indicator"
                                    style={{
                                        position: 'absolute',
                                        left: 3,
                                        top: 3,
                                        bottom: 3,
                                        pointerEvents: 'none',
                                        width: 'calc((100% - 10px) / 3)',
                                        borderRadius: 8,
                                        backgroundColor: pillSurface,
                                        boxShadow: pillShadow,
                                        transform: `translateX(calc(${activeModeIdx * 100}% + ${activeModeIdx * 2}px))`,
                                        transition: tabMotionReady
                                            ? 'transform 200ms cubic-bezier(.22, 1, .36, 1)'
                                            : 'none',
                                        willChange: 'transform',
                                    }}
                                />
                            )}
                            {OPTIMIZE_MODES.map((m) => {
                                const active = mode === m.mode;
                                return (
                                    <Pressable
                                        key={m.mode}
                                        interaction="none"
                                        testID={`prompt-optimizer-mode-${m.mode}`}
                                        onPress={() => handleSelectMode(m.mode)}
                                        style={{
                                            flex: 1,
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            height: 28,
                                            borderRadius: 8,
                                            zIndex: 1,
                                            backgroundColor: Platform.OS === 'web'
                                                ? 'transparent'
                                                : active ? pillSurface : 'transparent',
                                            ...(Platform.OS !== 'web' && active && !theme.dark ? lmcElevation(theme, 1) : {}),
                                        }}
                                    >
                                        <Text
                                            numberOfLines={1}
                                            style={{
                                                fontSize: 12,
                                                color: active ? theme.colors.text : theme.colors.textSecondary,
                                                ...Typography.default(active ? 'semiBold' : 'regular'),
                                            }}
                                        >
                                            {zh ? m.labelZh : m.labelEn}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                    </View>

                    <View style={{ height: 1, flexShrink: 0, backgroundColor: hairlineColor }} />

                    {/* Single Calm Editorial Canvas (Zero Nested Boxes) */}
                    <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ padding: 14, gap: 10 }}>
                        {!draftInput.trim() && !result ? (
                            <View style={{ gap: 10 }}>
                                <TextInput
                                    testID="prompt-optimizer-draft-input"
                                    value={draftInput}
                                    onChangeText={setDraftInput}
                                    multiline
                                    numberOfLines={3}
                                    placeholder={zh ? '输入你想让 AI 做的事，自动帮你润色成清晰指令…' : 'Describe what you want in plain words…'}
                                    placeholderTextColor={theme.colors.textSecondary}
                                    style={{
                                        minHeight: 74,
                                        paddingHorizontal: 12,
                                        paddingVertical: 10,
                                        borderRadius: 14,
                                        backgroundColor: subtleSurface,
                                        color: theme.colors.text,
                                        fontSize: 13.5,
                                        lineHeight: 20,
                                        textAlignVertical: 'top',
                                        ...Typography.default(),
                                        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
                                    }}
                                />
                                <View style={{ gap: 4 }}>
                                    <Text style={{ fontSize: 11.5, color: colors.tertiary, paddingHorizontal: 2 }}>
                                        {zh ? '试试一键体验' : 'Try an example'}
                                    </Text>
                                    {(zh ? QUICK_EXAMPLES_ZH : QUICK_EXAMPLES_EN).map((example) => (
                                        <Pressable
                                            key={example}
                                            onPress={() => {
                                                setDraftInput(example);
                                                void runOptimize(example, mode);
                                            }}
                                            style={({ pressed }) => ({
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 8,
                                                paddingHorizontal: 10,
                                                paddingVertical: 7.5,
                                                borderRadius: 10,
                                                backgroundColor: pressed ? colors.rowSelected : 'transparent',
                                            })}
                                        >
                                            <Ionicons name="sparkles-outline" size={13.5} color={colors.brandInk} />
                                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12.5, color: theme.colors.text }}>
                                                {example}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>
                            </View>
                        ) : optimizing && !editedOptimized ? (
                            <View style={{ paddingVertical: 26, alignItems: 'center', gap: 10 }}>
                                <ActivityIndicator size="small" color={colors.brandInk} />
                                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                    {zh ? '正在为你润色指令…' : 'Polishing your prompt…'}
                                </Text>
                            </View>
                        ) : (
                            <View style={{ gap: 8 }}>
                                {optimizeError ? (
                                    <Text style={{ fontSize: 12, color: theme.colors.textDestructive }}>{optimizeError}</Text>
                                ) : null}
                                <TextInput
                                    testID="prompt-optimizer-result-input"
                                    value={editedOptimized || draftInput}
                                    onChangeText={(next) => {
                                        if (result) {
                                            setEditedOptimized(next);
                                        } else {
                                            setDraftInput(next);
                                        }
                                    }}
                                    multiline
                                    numberOfLines={6}
                                    style={{
                                        minHeight: 132,
                                        paddingHorizontal: 12,
                                        paddingVertical: 10,
                                        borderRadius: 14,
                                        backgroundColor: subtleSurface,
                                        color: theme.colors.text,
                                        fontSize: 13.5,
                                        lineHeight: 20.5,
                                        textAlignVertical: 'top',
                                        ...Typography.default(),
                                        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
                                    }}
                                />
                                {notesCount > 0 && (
                                    <View style={{ gap: 6 }}>
                                        <Pressable
                                            accessibilityRole="button"
                                            onPress={() => setShowNotes((v) => !v)}
                                            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 2, paddingVertical: 2 }}
                                        >
                                            <SmoothChevron expanded={showNotes} mode="forward-down" size={13} color={colors.tertiary} />
                                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                                {zh ? `查看润色要点 (${notesCount})` : `View polish notes (${notesCount})`}
                                            </Text>
                                        </Pressable>
                                        <SmoothCollapsible expanded={showNotes}>
                                            <View style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, backgroundColor: subtleSurface, gap: 4 }}>
                                                {result?.improvements.map((imp, idx) => (
                                                    <Text key={`imp-${idx}`} style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                                                        · {imp}
                                                    </Text>
                                                ))}
                                                {result?.tips.map((tip, idx) => (
                                                    <Text key={`tip-${idx}`} style={{ fontSize: 12, lineHeight: 17, color: colors.tertiary }}>
                                                        · {tip}
                                                    </Text>
                                                ))}
                                            </View>
                                        </SmoothCollapsible>
                                    </View>
                                )}
                            </View>
                        )}
                    </ScrollView>

                    {/* Clean Minimal Footer */}
                    <View
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            paddingHorizontal: 14,
                            paddingVertical: 10,
                            borderTopWidth: 1,
                            borderTopColor: hairlineColor,
                            flexShrink: 0,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            {undoSnapshot !== null && (
                                <Pressable
                                    testID="prompt-optimizer-undo-button"
                                    onPress={handleUndoLastApply}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        paddingHorizontal: 10,
                                        height: 32,
                                        borderRadius: 999,
                                        backgroundColor: pressed ? colors.rowSelected : subtleSurface,
                                    })}
                                >
                                    <Ionicons name="arrow-undo-outline" size={14} color={theme.colors.textSecondary} />
                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                        {zh ? '撤回' : 'Undo'}
                                    </Text>
                                </Pressable>
                            )}
                            <Pressable
                                testID="prompt-optimizer-run-button"
                                disabled={optimizing || !draftInput.trim()}
                                onPress={() => void runOptimize(draftInput, mode)}
                                accessibilityRole="button"
                                accessibilityLabel={zh ? '重新润色' : 'Re-polish'}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    paddingHorizontal: 10,
                                    height: 32,
                                    borderRadius: 999,
                                    backgroundColor: pressed ? colors.rowSelected : subtleSurface,
                                    opacity: optimizing || !draftInput.trim() ? 0.42 : 1,
                                })}
                            >
                                {optimizing
                                    ? <ActivityIndicator size="small" color={colors.brandInk} />
                                    : <Ionicons name="refresh-outline" size={14} color={theme.colors.textSecondary} />}
                                <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                    {zh ? '重写' : 'Rewrite'}
                                </Text>
                            </Pressable>
                        </View>

                        <Pressable
                            testID="prompt-optimizer-apply-button"
                            disabled={!editedOptimized.trim()}
                            onPress={handleApplyOptimized}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 5,
                                paddingHorizontal: 15,
                                height: 32,
                                borderRadius: 999,
                                backgroundColor: theme.dark ? '#F5F5F5' : '#111111',
                                opacity: !editedOptimized.trim() ? 0.35 : pressed ? 0.8 : 1,
                            })}
                        >
                            <Ionicons name="checkmark" size={14.5} color={theme.dark ? '#111111' : '#FFFFFF'} />
                            <Text style={{ fontSize: 12.5, color: theme.dark ? '#111111' : '#FFFFFF', ...Typography.default('semiBold') }}>
                                {zh ? '填入输入框' : 'Use Prompt'}
                            </Text>
                        </Pressable>
                    </View>
                </>
            )}
            </View>
        </View>
    );

    const renderOverlay = () => {
        if (!presence.mounted) return null;
        if (Platform.OS === 'web') {
            const reactDom = require('react-dom') as typeof import('react-dom');
            if (typeof document === 'undefined') return null;
            return reactDom.createPortal(
                <View
                    pointerEvents={presence.phase === 'closing' ? 'none' : 'auto'}
                    style={{ position: 'fixed' as any, top: 0, left: 0, right: 0, bottom: 0, zIndex: 9600 }}
                >
                    <View
                        {...popoverBackdropDataSet(presence.phase)}
                        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                    >
                        <Pressable
                            interaction="none"
                            onPress={() => setOpen(false)}
                            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                        />
                    </View>
                    {renderUnifiedPanel()}
                </View>,
                document.body,
            );
        }
        return (
            <RNModal visible={presence.mounted} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
                <View
                    style={{
                        flex: 1,
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 16,
                        backgroundColor: 'rgba(15,23,42,0.48)',
                    }}
                >
                    <Pressable
                        interaction="none"
                        onPress={() => setOpen(false)}
                        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                    />
                    {renderUnifiedPanel()}
                </View>
            </RNModal>
        );
    };

    const tooltip = hasText
        ? (zh ? '润色提示词（点开也可浏览灵感模板）' : 'Polish prompt (or browse templates)')
        : (zh ? '灵感模板（输入内容后自动切换为润色）' : 'Prompt templates (switches to polish once typing)');

    return (
        <>
            <View ref={anchorRef} collapsable={false} style={{ flexShrink: 0 }}>
                <Pressable
                    testID="composer-prompt-assistant-button"
                    accessibilityRole="button"
                    accessibilityLabel={hasText ? (zh ? '润色提示词' : 'Polish Prompt') : (zh ? '灵感模板' : 'Prompt Templates')}
                    {...(Platform.OS === 'web'
                        ? ({
                            title: tooltip,
                            dataSet: {
                                yulorMorphBtn: 'true',
                                ...(triggerMorph.popParity ? { morphPop: triggerMorph.popParity } : {}),
                            },
                        } as any)
                        : {})}
                    onPress={handleTriggerPress}
                    hitSlop={{ top: 5, bottom: 10, left: 4, right: 4 }}
                    style={(p) => [
                        buttonStyle,
                        {
                            opacity: p.pressed ? 0.7 : 1,
                            position: 'relative',
                            ...(hasText || open
                                ? {
                                    borderColor: `${colors.brandInk}66`,
                                    backgroundColor: `${colors.brandInk}1A`,
                                }
                                : {}),
                        },
                    ]}
                >
                    {Platform.OS === 'web' && triggerMorph.exitingKey && (
                        <View
                            pointerEvents="none"
                            {...({ dataSet: { yulorGlyphOut: 'true' } } as any)}
                            style={{ position: 'absolute', alignItems: 'center', justifyContent: 'center' }}
                        >
                            <Ionicons
                                name={triggerMorph.exitingKey === 'sparkles' ? 'sparkles' : 'bulb-outline'}
                                size={triggerMorph.exitingKey === 'sparkles' ? 15 : 16}
                                color={triggerMorph.exitingKey === 'sparkles' ? colors.brandInk : theme.colors.text}
                            />
                        </View>
                    )}
                    <View
                        {...(Platform.OS === 'web' && triggerMorph.enteringKey
                            ? ({ dataSet: { yulorGlyphIn: triggerMorph.enteringKey } } as any)
                            : {})}
                        style={{ alignItems: 'center', justifyContent: 'center' }}
                    >
                        <Ionicons
                            name={hasText ? 'sparkles' : 'bulb-outline'}
                            size={hasText ? 15 : 16}
                            color={hasText || open ? colors.brandInk : theme.colors.text}
                        />
                    </View>
                </Pressable>
            </View>
            {renderOverlay()}
        </>
    );
});
