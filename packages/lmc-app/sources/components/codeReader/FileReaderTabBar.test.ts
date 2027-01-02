// @vitest-environment jsdom
import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeAll, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { dark: false, colors: { text: '#111', textSecondary: '#666', divider: '#ddd', surface: '#fff', groupped: { background: '#f5f5f5' } } };
const host = (name: string) => (props: any) => React.createElement(name, props, typeof props.children === 'function' ? props.children({}) : props.children);
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (o: any) => o.web }, View: 'View', ScrollView: 'ScrollView', Text: 'Text' }));
vi.mock('react-native-unistyles', () => ({ StyleSheet: { hairlineWidth: 1, create: (s: any) => (typeof s === 'function' ? s(theme, {}) : s) }, useUnistyles: () => ({ theme }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: host('Pressable') }));
vi.mock('@/components/StyledText', () => ({ Text: host('Text') }));
vi.mock('@/components/FileIcon', () => ({ FileIcon: 'FileIcon' }));
vi.mock('@/components/ui/SlidingThumb', () => ({ SlidingThumb: 'SlidingThumb', useSlidingThumb: () => ({ state: { box: null, armed: false }, active: false, segmentProps: () => ({}) }) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

const LONG = '第三季度产品研发协作流程与验收标准说明文档最终确认版本附录完整内容汇总.md';
const flat = (style: any): any => Object.assign({}, ...[style].flat(9).filter(Boolean));
let render: (tabs: string[]) => any;
let Label: any;
beforeAll(async () => {
    const { FileReaderTabBar } = await import('./FileReaderTabBar');
    Label = (await import('@/components/ui/StableTabLabel')).StableTabLabel;
    const noop = () => {};
    render = (tabs) => {
        let tree: any;
        act(() => { tree = create(React.createElement(FileReaderTabBar, { tabs, activePath: tabs[0], dirtyPaths: { [tabs[0]]: true }, canBack: false, canForward: false, onBack: noop, onForward: noop, onSelectTab: noop, onCloseTab: noop })); });
        return tree.root;
    };
});

describe('a file tab', () => {
    it('keeps the icon, the unsaved dot and the close button whole and lets only the name give way', () => {
        const tab = render([`docs/${LONG}`]).find((n: any) => n.type === 'Pressable' && n.props.testID === `file-reader-tab-docs/${LONG}`);
        const box = flat(typeof tab.props.style === 'function' ? tab.props.style({}) : tab.props.style);
        expect(box).toMatchObject({ overflow: 'hidden', maxWidth: 248 });
        const close = tab.find((n: any) => n.type === 'Pressable' && n !== tab);
        expect(flat(typeof close.props.style === 'function' ? close.props.style({}) : close.props.style).flexShrink).toBe(0);
        expect(flat(tab.find((n: any) => n.type === 'FileIcon').parent.props.style).flexShrink).toBe(0);
        const name = tab.findAll((n: any) => n.type === 'Text').find((n: any) => n.props.children === LONG && n.props.ellipsizeMode === 'tail');
        expect(name.props.numberOfLines).toBe(1);
        expect(flat(name.props.style).maxWidth).toBe('100%');
        expect(tab.props.accessibilityLabel).toBe(LONG);
    });

    it('gives the label one width for both weights, and only shrinks it on request', () => {
        const label = (truncate?: boolean) => {
            let tree: any;
            act(() => { tree = create(React.createElement(Label, { label: 'a.ts', active: true, truncate })); });
            return tree.root;
        };
        const plain = label(), cut = label(true);
        const wrap = (root: any) => flat(root.findAll((n: any) => n.type === 'View')[0].props.style);
        expect(wrap(plain).flexShrink).toBe(0);
        expect(wrap(cut)).toMatchObject({ flexShrink: 1, minWidth: 0, maxWidth: '100%' });
        // The visible label and a hidden copy in each weight, so switching tabs never changes the width.
        for (const root of [plain, cut]) expect(root.findAll((n: any) => n.type === 'Text' && n.props.children === 'a.ts').length).toBeGreaterThanOrEqual(2);
        for (const copy of cut.findAll((n: any) => n.type === 'Text')) expect(flat(copy.props.style).maxWidth).toBe('100%');
    });
});
