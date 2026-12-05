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
        tip: '刚接手代码库或目录时，让 AI 先只读浏览再汇报，不瞎改文件。',
        tipEn: 'Ask AI to map the project structure read-only before changing anything.',
        prompt: '请先只读浏览当前工作目录的结构、核心模块、启动方式和最近改动，用通俗清晰的要点给我做一份 5 分钟上手导览（暂时不要修改任何文件）。',
        promptEn: 'Please read-only inspect this workspace structure, core modules, run commands, and recent changes, then give me a concise 5-minute onboarding guide.',
    },
    {
        id: 'fallback-clarify',
        category: 'quickstart',
        title: '需求还模糊？让 AI 先帮我梳理',
        titleEn: 'Clarify Vague Idea First',
        tip: '说不清楚需求时，让 AI 先提 3 个关键问题，避免答非所问。',
        tipEn: 'Have AI ask 3 focused questions before proposing a plan.',
        prompt: '我想实现一个想法：【在这里用大白话写下你想做什么】。\n请你先不要急着动手，先帮我梳理目标，并列出最关键的 3 个待确认问题；等我回答后再给我分步执行方案。',
        promptEn: 'I want to accomplish: [describe your idea]. Before acting, summarize your understanding and ask the 3 most important clarifying questions.',
    },
    {
        id: 'fallback-meeting',
        category: 'docs',
        title: '整理会议纪要与行动项',
        titleEn: 'Turn Notes Into Action Plan',
        tip: '贴入凌乱笔记或聊天记录，自动提炼结论、责任人和截止时间。',
        tipEn: 'Extract decisions, owners, and due dates from raw notes.',
        prompt: '下面是一段原始讨论记录/会议笔记，请你帮我提炼成结构化纪要：\n1. 核心结论（分点列出）\n2. 待办行动项（表格：事项 / 负责人 / 预期时间 / 依赖项）\n3. 尚未拍板的遗留问题\n\n原始内容：\n【粘贴笔记或聊天记录】',
        promptEn: 'Please organize these raw notes into: 1) Key Decisions, 2) Action Items table, 3) Open Questions.\n\nRaw notes:\n[paste notes]',
    },
    {
        id: 'fallback-bug',
        category: 'engineering',
        title: '精准排查报错与定位根因',
        titleEn: 'Debug Error & Find Root Cause',
        tip: '要求先定位根因位置、给最小修复方案，再修改并跑验证测试。',
        tipEn: 'Locate root cause first, propose a minimal fix, then test.',
        prompt: '我遇到了一个异常问题，现象如下：\n- 触发步骤：【简述怎么复现】\n- 报错信息：【粘贴日志或截图说明】\n\n请你先排查并说明根因位置（精确到文件和行号），给出最小安全修复方案，确认后再修改代码并跑验证测试。',
        promptEn: 'I hit an error:\n- Repro steps: [steps]\n- Error/logs: [logs]\n\nPlease locate the exact root cause first, propose a minimal fix, then verify with a test.',
    },
];

const QUICK_EXAMPLES_ZH = [
    '帮我看看为什么这个接口报错了',
    '把这段会议记录整理成行动项清单',
    '帮我查一下本月订单趋势的 SQL',
];

const QUICK_EXAMPLES_EN = [
    'Help me figure out why this API is throwing an error',
    'Turn these rough meeting notes into an action plan',
    'Write a safe read-only SQL query for monthly orders',
];

const OPTIMIZE_MODES: Array<{
    mode: PromptOptimizeMode;
    labelZh: string;
    labelEn: string;
    descZh: string;
    descEn: string;
}> = [
    {
        mode: 'structured',
        labelZh: '结构清晰',
        labelEn: 'Structured',
        descZh: '目标 + 约束 + 格式',
        descEn: 'Goal + rules + format',
    },
    {
        mode: 'concise',
        labelZh: '精炼直给',
        labelEn: 'Concise',
        descZh: '去冗余，直奔结果',
        descEn: 'Trim filler, direct',
    },
    {
        mode: 'clarify_first',
        labelZh: '先问后做',
        labelEn: 'Clarify First',
        descZh: '先提 3 个关键问题',
        descEn: 'Ask 3 questions first',
    },
];

const CATEGORY_TABS: Array<{ key: CategoryFilter; labelZh: string; labelEn: string }> = [
    { key: 'all', labelZh: '全部', labelEn: 'All' },
    { key: 'quickstart', labelZh: '快速上手', labelEn: 'Start' },
    { key: 'docs', labelZh: '办公文档', labelEn: 'Docs' },
    { key: 'engineering', labelZh: '研发排障', labelEn: 'Dev' },
    { key: 'product', labelZh: '产品设计', labelEn: 'Product' },
    { key: 'workflow', labelZh: '工作流', labelEn: 'Workflows' },
];

/**
 * Right-aligned contextual single circular button next to Send:
 * - Empty composer: shows lightbulb (Prompt Suggestions)
 * - Non-empty composer: adapts to brand sparkles (Optimize Current Prompt)
 * Opening reveals one compact right-anchored popover with fixed equal-width
 * Suggestions / Optimize tabs so users can switch freely in one tap.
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
    const presence = usePopoverPresence(open, 145);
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
            setOptimizeError(err instanceof Error ? err.message : (zh ? '优化提示词失败，请重试' : 'Failed to optimize prompt'));
        } finally {
            if (reqSeqRef.current === seq) {
                setOptimizing(false);
            }
        }
    }, [enabledMcpNames, engine, zh]);

    const handleTriggerPress = () => {
        if (open) {
            setOpen(false);
            return;
        }
        const liveDraft = getDraftText().trim();
        const initialTab: AssistantTab = liveDraft.length > 0 ? 'optimize' : 'suggest';
        setActiveTab(initialTab);
        setDraftInput(liveDraft);
        setOptimizeError(null);

        void loadSuggestions();
        if (liveDraft.length > 0) {
            void runOptimize(liveDraft, mode);
        } else {
            setResult(null);
            setEditedOptimized('');
        }

        if (Platform.OS === 'web' && anchorRef.current && typeof (anchorRef.current as any).measureInWindow === 'function') {
            (anchorRef.current as any).measureInWindow((x: number, y: number, w: number, h: number) => {
                setAnchorRect({ x, y, width: w, height: h });
                setOpen(true);
            });
        } else {
            setAnchorRect(null);
            setOpen(true);
        }
    };

    const handleSwitchTab = (nextTab: AssistantTab) => {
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
        if (!presence.mounted || Platform.OS !== 'web') return;
        const el = anchorRef.current as any;
        if (!el) return;
        if (typeof el.getBoundingClientRect === 'function') {
            const r = el.getBoundingClientRect();
            if (r.width > 0 || r.height > 0) {
                setAnchorRect({ x: r.left, y: r.top, width: r.width, height: r.height });
            }
        } else if (typeof el.measureInWindow === 'function') {
            el.measureInWindow((x: number, y: number, w: number, h: number) => {
                if (w > 0 || h > 0) {
                    setAnchorRect({ x, y, width: w, height: h });
                }
            });
        }
    }, [presence.mounted, viewport]);

    const visibleSuggestions = React.useMemo(() => {
        if (category === 'all') return suggestions;
        return suggestions.filter((s) => s.category === category);
    }, [suggestions, category]);

    const popoverBox = computeAnchoredPopoverBox(anchorRect, viewport, {
        preferredWidth: 470,
        preferredMaxHeight: 580,
        align: 'right',
        preferredDirection: 'up',
        margin: 12,
        gap: 10,
        fallbackBottom: 84,
    });
    const popoverOrigin = popoverBox.direction === 'down' ? 'top-right' : 'bottom-right';

    const renderUnifiedPanel = () => (
        <View
            testID="composer-prompt-assistant-popover"
            {...popoverMotionDataSet(presence.phase, popoverOrigin, popoverBox.direction)}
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
                        width: Math.min(470, width - 24),
                        maxHeight: Math.min(600, height - 88),
                    }),
                borderRadius: 16,
                overflow: 'hidden',
                backgroundColor: theme.colors.surface,
                ...lmcSurfaceBorder(theme),
                ...lmcElevation(theme, 3),
            }}
        >
            {/* Unified Header: Fixed Equal-Width Dual Tab + Close */}
            <View
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.colors.divider,
                }}
            >
                <View
                    testID="prompt-assistant-tabs"
                    style={{
                        flex: 1,
                        flexDirection: 'row',
                        gap: 4,
                        padding: 3,
                        borderRadius: 11,
                        backgroundColor: theme.colors.surfaceHigh,
                    }}
                >
                    {([
                        { key: 'suggest' as const, icon: 'bulb-outline' as const, label: zh ? '提示词建议' : 'Suggestions' },
                        { key: 'optimize' as const, icon: 'sparkles-outline' as const, label: zh ? '优化提示词' : 'Optimize' },
                    ]).map((tab) => {
                        const active = activeTab === tab.key;
                        return (
                            <Pressable
                                key={tab.key}
                                interaction="none"
                                testID={`prompt-assistant-tab-${tab.key}`}
                                onPress={() => handleSwitchTab(tab.key)}
                                style={{
                                    flex: 1,
                                    minWidth: 0,
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 5,
                                    height: 32,
                                    borderRadius: 8,
                                    backgroundColor: active ? theme.colors.surface : 'transparent',
                                    ...(active ? lmcElevation(theme, 1) : {}),
                                }}
                            >
                                <Ionicons name={tab.icon} size={14} color={active ? colors.brandInk : theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={{ fontSize: 12.5, color: active ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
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
                    style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' }}
                >
                    <Ionicons name="close" size={17} color={theme.colors.textSecondary} />
                </Pressable>
            </View>

            {activeTab === 'suggest' ? (
                <>
                    {/* Category Filter Strip */}
                    <View
                        style={{
                            flexDirection: 'row',
                            flexWrap: 'wrap',
                            gap: 5,
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                            borderBottomWidth: 1,
                            borderBottomColor: theme.colors.divider,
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
                                        paddingHorizontal: 8.5,
                                        paddingVertical: 4,
                                        borderRadius: 999,
                                        backgroundColor: active ? `${colors.brandInk}1C` : 'transparent',
                                        borderWidth: 1,
                                        borderColor: active ? colors.brandInk : theme.colors.divider,
                                    }}
                                >
                                    <Text style={{ fontSize: 11.5, color: active ? colors.brandInk : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {zh ? tab.labelZh : tab.labelEn}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>

                    {/* Suggestion Templates */}
                    <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ padding: 12, gap: 8 }}>
                        {suggestionsLoading && suggestions.length === 0 ? (
                            <View style={{ paddingVertical: 20, alignItems: 'center' }}>
                                <ActivityIndicator size="small" color={colors.brandInk} />
                            </View>
                        ) : visibleSuggestions.length === 0 ? (
                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary, textAlign: 'center', paddingVertical: 16 }}>
                                {zh ? '该分类暂无模板，试试切换其他场景' : 'No templates in this category'}
                            </Text>
                        ) : (
                            visibleSuggestions.map((item) => (
                                <Pressable
                                    key={item.id}
                                    testID={`prompt-suggest-item-${item.id}`}
                                    onPress={() => {
                                        onApplyPrompt(zh ? item.prompt : item.promptEn);
                                        setOpen(false);
                                    }}
                                    style={({ pressed }) => ({
                                        paddingHorizontal: 11,
                                        paddingVertical: 9,
                                        borderRadius: 10,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                        backgroundColor: pressed
                                            ? colors.rowSelected
                                            : (theme.dark ? 'rgba(255,255,255,0.028)' : theme.colors.surfaceHigh),
                                        gap: 4,
                                    })}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                        <Text numberOfLines={1} style={{ fontSize: 13, color: theme.colors.text, flex: 1, minWidth: 0, ...Typography.default('semiBold') }}>
                                            {zh ? item.title : item.titleEn}
                                        </Text>
                                        <Ionicons name="arrow-forward-circle-outline" size={16} color={colors.brandInk} />
                                    </View>
                                    <Text numberOfLines={2} style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                        {zh ? item.tip : item.tipEn}
                                    </Text>
                                </Pressable>
                            ))
                        )}
                    </ScrollView>
                </>
            ) : (
                <>
                    <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ padding: 14, gap: 11 }} keyboardShouldPersistTaps="handled">
                        {/* Original rough draft */}
                        <View style={{ gap: 5 }}>
                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '你的原始想法' : 'Your Rough Draft'}
                            </Text>
                            <TextInput
                                testID="prompt-optimizer-draft-input"
                                value={draftInput}
                                onChangeText={setDraftInput}
                                multiline
                                numberOfLines={3}
                                placeholder={zh ? '用大白话写下你想让 AI 做什么，例如：帮我看看为什么这个接口报错了' : 'Describe what you want in plain words…'}
                                placeholderTextColor={colors.tertiary}
                                style={{
                                    minHeight: 62,
                                    paddingHorizontal: 10,
                                    paddingVertical: 8,
                                    borderRadius: 10,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.035)' : theme.colors.surfaceHigh,
                                    color: theme.colors.text,
                                    fontSize: 12.5,
                                    lineHeight: 18,
                                    textAlignVertical: 'top',
                                    ...Typography.default(),
                                    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
                                }}
                            />
                            {!draftInput.trim() ? (
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, paddingTop: 2 }}>
                                    {(zh ? QUICK_EXAMPLES_ZH : QUICK_EXAMPLES_EN).map((example) => (
                                        <Pressable
                                            key={example}
                                            onPress={() => {
                                                setDraftInput(example);
                                                void runOptimize(example, mode);
                                            }}
                                            style={{
                                                paddingHorizontal: 8,
                                                paddingVertical: 4,
                                                borderRadius: 8,
                                                borderWidth: 1,
                                                borderColor: theme.colors.divider,
                                                backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : theme.colors.surface,
                                            }}
                                        >
                                            <Text style={{ fontSize: 11, color: theme.colors.textSecondary }}>
                                                {zh ? `试试：${example}` : `Try: ${example}`}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>
                            ) : null}
                        </View>

                        {/* Fixed equal-width 3-mode style switcher */}
                        <View
                            style={{
                                flexDirection: 'row',
                                gap: 4,
                                padding: 3,
                                borderRadius: 11,
                                backgroundColor: theme.colors.surfaceHigh,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                            }}
                        >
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
                                            minWidth: 0,
                                            paddingVertical: 6,
                                            paddingHorizontal: 4,
                                            borderRadius: 8,
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            backgroundColor: active ? theme.colors.surface : 'transparent',
                                            ...(active ? lmcElevation(theme, 1) : {}),
                                        }}
                                    >
                                        <Text numberOfLines={1} style={{ fontSize: 12, color: active ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>
                                            {zh ? m.labelZh : m.labelEn}
                                        </Text>
                                        <Text numberOfLines={1} style={{ fontSize: 10, color: theme.colors.textSecondary, marginTop: 1 }}>
                                            {zh ? m.descZh : m.descEn}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </View>

                        {/* Run / Regenerate row */}
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                            <Pressable
                                testID="prompt-optimizer-run-button"
                                disabled={optimizing || !draftInput.trim()}
                                onPress={() => void runOptimize(draftInput, mode)}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: colors.brandInk,
                                    backgroundColor: `${colors.brandInk}18`,
                                    opacity: optimizing || !draftInput.trim() ? 0.5 : 1,
                                }}
                            >
                                {optimizing ? <ActivityIndicator size="small" color={colors.brandInk} /> : <Ionicons name="refresh-outline" size={13.5} color={colors.brandInk} />}
                                <Text style={{ fontSize: 11.5, color: colors.brandInk, ...Typography.default('semiBold') }}>
                                    {result ? (zh ? '重新优化' : 'Re-optimize') : (zh ? '生成优化版本' : 'Optimize')}
                                </Text>
                            </Pressable>
                        </View>

                        {optimizeError ? (
                            <Text style={{ fontSize: 12, color: theme.colors.textDestructive }}>{optimizeError}</Text>
                        ) : null}

                        {/* Optimized output */}
                        {result ? (
                            <View
                                style={{
                                    borderRadius: 11,
                                    borderWidth: 1,
                                    borderColor: `${colors.brandInk}48`,
                                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.025)' : 'rgba(37,99,235,0.025)',
                                    padding: 10,
                                    gap: 8,
                                }}
                            >
                                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                    <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {zh ? '优化结果（可微调）' : 'Optimized Prompt'}
                                    </Text>
                                    <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 6, backgroundColor: `${colors.brandInk}1C` }}>
                                        <Text style={{ fontSize: 10, color: colors.brandInk, ...Typography.default('semiBold') }}>
                                            {result.source === 'llm' ? (zh ? 'AI 深度改写' : 'AI Rewrite') : (zh ? '智能结构优化' : 'Structured Coach')}
                                        </Text>
                                    </View>
                                </View>

                                <TextInput
                                    testID="prompt-optimizer-result-input"
                                    value={editedOptimized}
                                    onChangeText={setEditedOptimized}
                                    multiline
                                    numberOfLines={6}
                                    style={{
                                        minHeight: 118,
                                        paddingHorizontal: 10,
                                        paddingVertical: 8,
                                        borderRadius: 9,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                        backgroundColor: theme.colors.surface,
                                        color: theme.colors.text,
                                        fontSize: 12.5,
                                        lineHeight: 18,
                                        textAlignVertical: 'top',
                                        ...Typography.default(),
                                        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
                                    }}
                                />

                                {result.improvements.length > 0 ? (
                                    <View style={{ gap: 3 }}>
                                        {result.improvements.map((imp, idx) => (
                                            <View key={idx} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 5 }}>
                                                <Ionicons name="checkmark-circle" size={13} color="#16A34A" style={{ marginTop: 1.5 }} />
                                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.text, flex: 1 }}>
                                                    {imp}
                                                </Text>
                                            </View>
                                        ))}
                                    </View>
                                ) : null}

                                {result.tips.length > 0 ? (
                                    <View
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'flex-start',
                                            gap: 5,
                                            paddingHorizontal: 8,
                                            paddingVertical: 6,
                                            borderRadius: 8,
                                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.04)',
                                        }}
                                    >
                                        <Ionicons name="bulb-outline" size={13} color={colors.brandInk} style={{ marginTop: 1 }} />
                                        <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, flex: 1 }}>
                                            {result.tips.join(' ')}
                                        </Text>
                                    </View>
                                ) : null}
                            </View>
                        ) : null}
                    </ScrollView>

                    {/* Optimizer Footer */}
                    <View
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            paddingHorizontal: 14,
                            paddingVertical: 10,
                            borderTopWidth: 1,
                            borderTopColor: theme.colors.divider,
                        }}
                    >
                        <View>
                            {undoSnapshot !== null ? (
                                <Pressable
                                    testID="prompt-optimizer-undo-button"
                                    onPress={handleUndoLastApply}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 }}
                                >
                                    <Ionicons name="arrow-undo-outline" size={13.5} color={theme.colors.textSecondary} />
                                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {zh ? '撤销替换' : 'Undo'}
                                    </Text>
                                </Pressable>
                            ) : null}
                        </View>
                        <Pressable
                            testID="prompt-optimizer-apply-button"
                            disabled={!editedOptimized.trim()}
                            onPress={handleApplyOptimized}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 5,
                                paddingHorizontal: 13,
                                paddingVertical: 7,
                                borderRadius: 9,
                                backgroundColor: colors.brand,
                                opacity: editedOptimized.trim() ? 1 : 0.45,
                            }}
                        >
                            <Ionicons name="checkmark" size={14.5} color="#FFFFFF" />
                            <Text style={{ fontSize: 12, color: '#FFFFFF', ...Typography.default('semiBold') }}>
                                {zh ? '采用并填入' : 'Apply'}
                            </Text>
                        </Pressable>
                    </View>
                </>
            )}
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
        ? (zh ? '优化提示词（点开也可切到提示词建议）' : 'Optimize prompt (or browse suggestions)')
        : (zh ? '提示词建议（输入内容后自动切换为优化提示词）' : 'Prompt suggestions (switches to optimizer once typing)');

    return (
        <>
            <View ref={anchorRef} collapsable={false} style={{ flexShrink: 0 }}>
                <Pressable
                    testID="composer-prompt-assistant-button"
                    accessibilityRole="button"
                    accessibilityLabel={hasText ? (zh ? '优化提示词' : 'Optimize Prompt') : (zh ? '提示词建议' : 'Prompt Suggestions')}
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
