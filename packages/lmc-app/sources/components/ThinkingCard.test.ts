import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const theme = vi.hoisted(() => ({ colors: { textSecondary: 'secondary', processSurface: 'process', surfacePressed: 'pressed', divider: 'divider' } }));
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (o: any) => o.web ?? o.default }, View: 'View' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme }),
    StyleSheet: { hairlineWidth: 1, create: (input: any) => (typeof input === 'function' ? input(theme) : input) },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null), SmoothChevron: 'SmoothChevron' }));
vi.mock('@/components/ShimmerBand', () => ({ ShimmerBand: 'ShimmerBand' }));
const env = vi.hoisted(() => ({ language: 'en' }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => env.language, isChineseLanguage: (language: string) => language.startsWith('zh') }));

import { ThinkingCard } from './ThinkingCard';
import { PROCESS_CONTENT_INSET, PROCESS_SURFACE_FRAME } from './processSurface';
import { STATUS_FADE_MS, STATUS_HOLD_MS } from './ThinkingStatusLine';

const thought = (id: string, text: string) => ({ kind: 'agent-text', id, localId: null, createdAt: 1, text: `*${text}*`, isThinking: true }) as any;
const render = (...texts: string[]) => {
    let tree: any;
    act(() => { tree = create(React.createElement(ThinkingCard, { messages: texts.map((text, i) => thought(`t${i}`, text)) })); });
    return tree;
};
const host = (tree: any, testID: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === testID);
const flat = (style: any): Record<string, any> => Object.assign({}, ...[style].flat(9).filter(Boolean));
const text = (node: any) => [node.props.children].flat().join('');

describe('ThinkingCard', () => {
    it('leads with one grey outline bulb and counts merged thoughts', () => {
        const tree = render('First', 'Second', 'Third');
        const icons = tree.root.findAllByType('Ionicons');
        expect(icons.map((n: any) => [n.props.name, n.props.color])).toEqual([['bulb-outline', 'secondary']]);
        expect(tree.root.findAllByType('Text').map(text)).toEqual(['lmc.specialists.thoughtStream · 3', 'Third']);
        expect(tree.root.findByType('SmoothChevron').props.color).toBe('secondary');
        expect(render('Only').root.findAllByType('Text').map(text)[0]).toBe('lmc.specialists.thoughtStream');
    });

    it('starts the preview at the start of the thought, however long it is', () => {
        const body = 'Checking whether the worker restarts. Claiming the lease next. '.repeat(10).trim();
        const preview = host(render('Earlier', body), 'thinking-card-preview')[0];
        expect(text(preview)).toBe(body);
        expect(preview.props.numberOfLines).toBe(1);
    });

    it('changes only its background on hover, corner to corner', () => {
        const tree = render('Plan');
        const toggle = () => host(tree, 'thinking-card-toggle')[0];
        const at = (hovered: boolean) => flat(toggle().props.style({ pressed: false, hovered }));
        expect(toggle().props.interaction).toBe('none');
        expect(at(true)).toEqual({ ...at(false), backgroundColor: 'pressed' });
        expect(flat(host(tree, 'thinking-card')[0].props.style)).toMatchObject({ overflow: 'hidden', paddingHorizontal: 0 });
        expect(at(true).borderRadius).toBe(PROCESS_SURFACE_FRAME.borderRadius);
        expect(at(true)).not.toHaveProperty('borderBottomLeftRadius');
        act(() => toggle().props.onPress());
        expect(at(true)).toMatchObject({ borderBottomLeftRadius: 0, borderBottomRightRadius: 0 });
    });

    it('shares its frame with the process timeline', () => {
        const tree = render('Plan');
        expect(flat(host(tree, 'thinking-card')[0].props.style)).toMatchObject({
            marginHorizontal: PROCESS_SURFACE_FRAME.marginHorizontal, borderRadius: PROCESS_SURFACE_FRAME.borderRadius,
        });
        // The row fills the card, so its own inset carries the frame's padding as well.
        expect(flat(host(tree, 'thinking-card-toggle')[0].props.style({}))).toMatchObject({ paddingHorizontal: PROCESS_CONTENT_INSET });
        expect(readFileSync(resolve(__dirname, 'TurnTimeline.tsx'), 'utf8')).toContain('process: { ...PROCESS_SURFACE_FRAME,');
    });

    it('opens to every thought in order, and drops the preview', () => {
        const tree = render('First\nline', 'Second');
        act(() => host(tree, 'thinking-card-toggle')[0].props.onPress());
        expect(host(tree, 'thinking-card-segment').map((n: any) => text(n.findByType('Text')))).toEqual(['First\nline', 'Second']);
        expect(host(tree, 'thinking-card-preview')).toHaveLength(0);
        expect(host(tree, 'thinking-card-toggle')[0].props.accessibilityState).toEqual({ expanded: true });
    });

    it('draws nothing when there is nothing to read', () => {
        expect(render('', '  ').toJSON()).toBeNull();
    });
});

describe('the folded status', () => {
    beforeEach(() => { vi.useFakeTimers(); env.language = 'zh-Hans'; });
    afterEach(() => { vi.useRealTimers(); env.language = 'en'; });
    const element = (texts: string[], active: boolean) => React.createElement(ThinkingCard, { messages: texts.map((body, i) => thought(`t${i}`, body)), active });
    const start = (texts: string[], active = true) => {
        let tree: any;
        act(() => { tree = create(element(texts, active)); });
        return {
            tree,
            update: (next: string[], stillActive = true) => act(() => tree.update(element(next, stillActive))),
            wait: (ms: number) => act(() => { vi.advanceTimersByTime(ms); }),
            line: () => text(host(tree, 'thinking-card-preview')[0]),
            leaving: () => host(tree, 'thinking-card-leaving').map((n: any) => text(n.findByType('Text'))),
            shimmer: () => tree.root.findAllByType('ShimmerBand').map((n: any) => n.props.text),
        };
    };

    it('stays folded and speaks Chinese as English thoughts arrive', () => {
        const card = start(['Let me read the file.']);
        expect(card.line()).toBe('正在查阅相关内容');
        card.update(['Let me read the file.', 'Why does it fail?']);
        card.wait(STATUS_HOLD_MS);
        expect(card.line()).toBe('正在分析问题原因');
        expect(host(card.tree, 'thinking-card-toggle')[0].props.accessibilityState).toEqual({ expanded: false });
        expect(JSON.stringify(card.tree.toJSON())).not.toMatch(/Let me|Why does/);
        act(() => host(card.tree, 'thinking-card-toggle')[0].props.onPress());
        expect(host(card.tree, 'thinking-card-segment').map((n: any) => text(n.findByType('Text')))).toEqual(['Let me read the file.', 'Why does it fail?']);
        expect(card.shimmer()).toEqual([]);
    });

    it('holds a line long enough to read, then crosses over once', () => {
        const card = start(['Let me read the file.']);
        card.update(['Let me read the file.', 'Why does it fail?']);
        card.wait(STATUS_HOLD_MS - 1);
        expect([card.line(), card.leaving()]).toEqual(['正在查阅相关内容', []]);
        card.wait(1);
        expect([card.line(), card.leaving()]).toEqual(['正在分析问题原因', ['正在查阅相关内容']]);
        card.wait(STATUS_FADE_MS);
        expect(card.leaving()).toEqual([]);
    });

    it('lets a line still being written grow without fading', () => {
        const card = start(['先看一下配置']);
        card.update(['先看一下配置文件的加载顺序']);
        expect([card.line(), card.leaving()]).toEqual(['先看一下配置文件的加载顺序', []]);
    });

    it('gleams only while the turn runs, and settles at once', () => {
        const card = start(['Let me read the file.']);
        expect(card.shimmer()).toEqual(['正在查阅相关内容']);
        card.update(['Let me read the file.'], false);
        expect([card.line(), card.shimmer()]).toEqual(['已看过相关内容', []]);
        expect(start(['Let me read the file.'], false).shimmer()).toEqual([]);
    });

    it('fades by opacity alone, in a row of fixed height, and not at all without motion', () => {
        const source = readFileSync(resolve(__dirname, 'ThinkingStatusLine.tsx'), 'utf8');
        const css = source.slice(source.indexOf('@keyframes'), source.indexOf('document.head'));
        expect(css).not.toMatch(/transform|translate|height|margin|top/);
        expect(css).toContain('html[data-lmc-motion="off"] [data-lmc-thinking-line]{animation:none}');
        expect(css).toContain('@media(prefers-reduced-motion:reduce){[data-lmc-thinking-line]{animation:none!important}}');
        // Hidden at rest, so with the animation off the old line does not linger over the new one.
        expect(css).toContain('[data-lmc-thinking-line="out"]{opacity:0;');
        const { tree } = start(['Plan']);
        const box = tree.root.findAll((n: any) => n.type === 'View' && flat(n.props.style).height === 20 && flat(n.props.style).flex === 1);
        expect(box.map((n: any) => host({ root: n }, 'thinking-card-preview').length)).toEqual([1]);
    });
});
