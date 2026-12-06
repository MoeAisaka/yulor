import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchSuggestionsMock, optimizePromptMock } = vi.hoisted(() => ({
    fetchSuggestionsMock: vi.fn(),
    optimizePromptMock: vi.fn(),
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    ActivityIndicator: 'ActivityIndicator',
    Modal: ({ visible, children }: any) => (visible ? React.createElement('RNModal', {}, children) : null),
    Platform: { OS: 'ios', select: (m: any) => m.ios ?? m.default },
    useWindowDimensions: () => ({ width: 1024, height: 800 }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Path: 'Path',
    Circle: 'Circle',
    Rect: 'Rect',
    Ellipse: 'Ellipse',
    Line: 'Line',
    Polyline: 'Polyline',
}));
vi.mock('./SmoothCollapsible', () => ({
    SmoothCollapsible: ({ children, expanded }: any) => React.createElement('SmoothCollapsible', { expanded }, children),
    SmoothChevron: (props: any) => React.createElement('SmoothChevron', props),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}), mono: () => ({}) },
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#fff',
                surfaceHigh: '#f8fafc',
                divider: '#e5e7eb',
                text: '#111827',
                textSecondary: '#6b7280',
                textLink: '#0060F0',
                status: { connected: '#16A34A', connecting: '#0060F0', disconnected: '#9ca3af' },
            },
        },
    }),
}));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));
vi.mock('@/sync/apiMarketplace', () => ({
    useMarketplaceStore: () => ({
        data: {
            items: [{ id: 'dingtalk-docs', kind: 'mcp', enabled: true, mcp: { serverName: 'dingtalk-docs' } }],
        },
    }),
    fetchPromptSuggestions: fetchSuggestionsMock,
    optimizePromptApi: optimizePromptMock,
}));

import { ComposerPromptAssistant } from './ComposerPromptAssistant';

describe('ComposerPromptAssistant (Contextual Single-Button Unified Popover)', () => {
    beforeEach(() => {
        fetchSuggestionsMock.mockReset();
        optimizePromptMock.mockReset();
    });

    it('renders bulb-outline when composer is empty, lands on Suggestions tab, filters categories, and inserts prompt', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        fetchSuggestionsMock.mockResolvedValue({
            suggestions: [
                {
                    id: 'docs-dt',
                    category: 'docs',
                    title: '读取钉钉文档要点',
                    titleEn: 'Summarize DingTalk Doc',
                    tip: '自动提取重点规则和待办',
                    tipEn: 'Extract key rules',
                    prompt: '请读取这篇钉钉文档并整理重点。',
                    promptEn: 'Summarize this DingTalk doc.',
                },
                {
                    id: 'eng-sql',
                    category: 'engineering',
                    title: '安全写只读 SQL',
                    titleEn: 'Safe Read-Only SQL',
                    tip: '防止误改生产数据',
                    tipEn: 'Read-only safeguard',
                    prompt: '请帮我编写只读 SELECT SQL。',
                    promptEn: 'Draft read-only SELECT SQL.',
                },
            ],
        });

        const onApplyPrompt = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(
                React.createElement(ComposerPromptAssistant, {
                    hasText: false,
                    getDraftText: () => '',
                    onApplyPrompt,
                }),
            );
        });

        const trigger = tree.root.findByProps({ testID: 'composer-prompt-assistant-button' });
        expect(trigger.findAllByProps({ name: 'lightbulb' }).length).toBeGreaterThan(0);

        await act(async () => {
            trigger.props.onPress();
        });

        expect(fetchSuggestionsMock).toHaveBeenCalledTimes(1);
        expect(optimizePromptMock).not.toHaveBeenCalled();
        expect(tree.root.findAllByProps({ testID: 'prompt-suggest-item-docs-dt' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'prompt-suggest-item-eng-sql' })).toHaveLength(1);

        // Filter to docs only
        await act(async () => {
            tree.root.findByProps({ testID: 'prompt-suggest-cat-docs' }).props.onPress();
        });
        expect(tree.root.findAllByProps({ testID: 'prompt-suggest-item-docs-dt' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'prompt-suggest-item-eng-sql' })).toHaveLength(0);

        // Click suggestion to insert
        await act(async () => {
            tree.root.findByProps({ testID: 'prompt-suggest-item-docs-dt' }).props.onPress();
        });
        expect(onApplyPrompt).toHaveBeenCalledWith('请读取这篇钉钉文档并整理重点。');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('morphs to sparkles when composer has text, lands on Optimize tab, switches tabs & modes, applies and supports undo', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        fetchSuggestionsMock.mockResolvedValue({ suggestions: [] });
        optimizePromptMock
            .mockResolvedValueOnce({
                original: '帮我查一下接口为什么报错',
                optimized: '【任务目标】\n帮我查一下接口为什么报错\n\n【执行要求】\n1. 先排查根因再给最小修复方案。',
                mode: 'structured',
                source: 'builtin',
                improvements: ['补齐排障与验证步骤'],
                tips: ['可补充具体接口路径'],
            })
            .mockResolvedValueOnce({
                original: '帮我查一下接口为什么报错',
                optimized: '【我的目标】\n帮我查一下接口为什么报错\n\n【协作方式】\n1. 先提出 3 个澄清问题。',
                mode: 'clarify_first',
                source: 'builtin',
                improvements: ['加入先问后做护栏'],
                tips: ['适合需求还不清晰时'],
            });

        let currentDraft = '帮我查一下接口为什么报错';
        const onApplyPrompt = vi.fn((next: string) => {
            currentDraft = next;
        });

        let tree: any;
        await act(async () => {
            tree = create(
                React.createElement(ComposerPromptAssistant, {
                    hasText: true,
                    getDraftText: () => currentDraft,
                    onApplyPrompt,
                    engine: 'claude',
                }),
            );
        });

        const trigger = tree.root.findByProps({ testID: 'composer-prompt-assistant-button' });
        expect(trigger.findAllByProps({ name: 'sparkles' }).length).toBeGreaterThan(0);

        await act(async () => {
            trigger.props.onPress();
        });

        expect(optimizePromptMock).toHaveBeenCalledWith(expect.objectContaining({
            text: '帮我查一下接口为什么报错',
            mode: 'structured',
            language: 'zh',
            enabledMcps: ['dingtalk-docs'],
            engine: 'claude',
        }));

        // Can switch freely to Suggestions tab and back to Optimize tab in the same popover
        await act(async () => {
            tree.root.findByProps({ testID: 'prompt-assistant-tab-suggest' }).props.onPress();
        });
        expect(tree.root.findAllByProps({ testID: 'prompt-suggest-cat-all' })).toHaveLength(1);

        await act(async () => {
            tree.root.findByProps({ testID: 'prompt-assistant-tab-optimize' }).props.onPress();
        });

        // Switch mode to clarify_first
        await act(async () => {
            tree.root.findByProps({ testID: 'prompt-optimizer-mode-clarify_first' }).props.onPress();
        });
        expect(optimizePromptMock).toHaveBeenLastCalledWith(expect.objectContaining({
            mode: 'clarify_first',
        }));

        // Apply optimized text
        await act(async () => {
            tree.root.findByProps({ testID: 'prompt-optimizer-apply-button' }).props.onPress();
        });
        expect(onApplyPrompt).toHaveBeenCalledWith(expect.stringContaining('先提出 3 个澄清问题'));

        // Reopen and undo
        optimizePromptMock.mockResolvedValueOnce({
            original: currentDraft,
            optimized: currentDraft,
            mode: 'clarify_first',
            source: 'builtin',
            improvements: [],
            tips: [],
        });
        await act(async () => {
            tree.root.findByProps({ testID: 'composer-prompt-assistant-button' }).props.onPress();
        });
        await act(async () => {
            tree.root.findByProps({ testID: 'prompt-optimizer-undo-button' }).props.onPress();
        });
        expect(onApplyPrompt).toHaveBeenLastCalledWith('帮我查一下接口为什么报错');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
