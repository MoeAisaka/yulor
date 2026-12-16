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

import { ItemList } from './ItemList';
import { FormColumnContext } from './lmc/settings/flatSettings';

const flat = (style: any) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
const scroller = (formColumn: boolean) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tree: any;
    act(() => { tree = create(React.createElement(FormColumnContext.Provider, { value: formColumn }, React.createElement(ItemList, null, 'rows'))); });
    const { style, contentContainerStyle } = tree.root.findByType('ScrollView').props;
    act(() => tree.unmount());
    vi.unstubAllGlobals();
    return { list: flat(style), content: flat(contentContainerStyle) };
};

describe('ItemList', () => {
    it('keeps the scrollbar lane open, and at the window edge while the rows sit in one column', () => {
        const wide = scroller(true);
        expect(wide.list).toMatchObject({ flex: 1, scrollbarGutter: 'stable' });
        expect(wide.list.maxWidth).toBeUndefined();
        expect(wide.content).toMatchObject({ width: '100%', maxWidth: 720, alignSelf: 'center', paddingBottom: 16 });
        expect(scroller(false).content.maxWidth).toBeUndefined();
    });
});
