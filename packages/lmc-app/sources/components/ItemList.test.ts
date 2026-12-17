import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Platform: { OS: 'web', select: (map: any) => map.web ?? map.default },
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: () => ({ container: { flex: 1 }, contentContainer: { paddingTop: 0 } }) },
    useUnistyles: () => ({ theme: { colors: { surface: '#fff', groupped: { background: '#eee' } } } }),
}));

vi.mock('./layout', () => ({ layout: { maxWidth: 800 } }));

import { ItemList } from './ItemList';
import { PaneFillContext } from './lmc/settings/flatSettings';

const flat = (style: any) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
const scroller = (fill: boolean, containerStyle?: any) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tree: any;
    act(() => { tree = create(React.createElement(PaneFillContext.Provider, { value: fill }, React.createElement(ItemList, { containerStyle, children: 'rows' }))); });
    const { style, contentContainerStyle } = tree.root.findByType('ScrollView').props;
    act(() => tree.unmount());
    vi.unstubAllGlobals();
    return { list: flat(style), content: flat(contentContainerStyle) };
};

describe('ItemList', () => {
    it('fills the settings pane, with the scrollbar lane open at its edge', () => {
        const { list, content } = scroller(true);
        expect(list).toMatchObject({ flex: 1, scrollbarGutter: 'stable' });
        expect(list.maxWidth).toBeUndefined();
        expect(content).toMatchObject({ paddingBottom: 16 });
        expect(content.maxWidth).toBeUndefined();
        expect(content.alignSelf).toBeUndefined();
    });

    it('bounds the rows on a standalone web route while the scrollbar stays at the window edge', () => {
        const { list, content } = scroller(false);
        expect(list).toMatchObject({ flex: 1, scrollbarGutter: 'stable' });
        expect(list.maxWidth).toBeUndefined();
        expect(content).toMatchObject({ width: '100%', maxWidth: 800, alignSelf: 'center', paddingBottom: 16 });
        expect(scroller(false, { paddingTop: 44, maxWidth: 600 }).content).toMatchObject({ paddingTop: 44, maxWidth: 600 });
    });
});
