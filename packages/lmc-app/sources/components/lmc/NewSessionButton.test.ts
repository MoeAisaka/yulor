import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('react-native', () => ({ Modal: 'Modal', View: 'View', Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1280, height: 800 }) }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: '#000', surface: '#fff' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('./elevation', () => ({ lmcPopoverSurface: () => ({}) }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/utils/lmc/openInNewTab', () => ({
    canOpenInNewTab: () => true,
    isNewTabGesture: (event: any) => Boolean(event.metaKey),
    NEW_SESSION_PATH: '/new',
    openInNewTab: mocks.open,
}));

import { NewSessionButton } from './NewSessionButton';

describe('NewSessionButton', () => {
    it('navigates on a plain press and opens a tab by modifier, middle click or the menu', () => {
        const onPress = vi.fn();
        let tree: any;
        act(() => { tree = create(React.createElement(NewSessionButton, { onPress, style: () => ({}), children: null })); });
        const button = () => tree.root.find((node: any) => node.type === 'Pressable' && node.props.accessibilityLabel === 'lmc.list.newSession');
        const wrapper = () => tree.root.find((node: any) => node.type === 'View' && node.props.testID === 'new-session-button');

        act(() => button().props.onPress({}));
        expect(onPress).toHaveBeenCalledTimes(1);
        expect(mocks.open).not.toHaveBeenCalled();

        act(() => button().props.onPress({ metaKey: true, preventDefault: vi.fn() }));
        act(() => wrapper().props.onAuxClick({ button: 1, preventDefault: vi.fn() }));
        act(() => wrapper().props.onContextMenu({ pageX: 10, pageY: 20, preventDefault: vi.fn() }));
        act(() => tree.root.findByProps({ testID: 'new-session-open-new-tab' }).props.onPress());
        expect(mocks.open.mock.calls).toEqual([['/new'], ['/new'], ['/new']]);
        expect(onPress).toHaveBeenCalledTimes(1);
        act(() => tree.unmount());
    });
});
