// @vitest-environment jsdom
import { act, createElement, createRef, forwardRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captured = { props: null as any };

vi.mock('react-native', () => ({
    Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
    View: ({ children }: { children?: React.ReactNode }) => createElement('div', null, children),
    TextInput: forwardRef((props: any, _ref: any) => {
        captured.props = props;
        return createElement('input', { value: props.value ?? '', readOnly: true });
    }),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { colors: { input: { text: '#000', placeholder: '#777' } } } }),
}));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({ fontFamily: 'sans-serif' }) } }));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => createElement('span', null, children) }));

import { MultiTextInput, type MultiTextInputHandle } from './MultiTextInput';

describe('native MultiTextInput Space-to-accept event order', () => {
    let root: Root;
    let container: HTMLDivElement;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        captured.props = null;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });

    it('accepts via onChangeText without being overwritten when RN fires onKeyPress(" ") before onChangeText(" ")', () => {
        const ref = createRef<MultiTextInputHandle>();
        const onKeyPress = vi.fn(() => true);
        const onChangeText = vi.fn();
        const prediction = '那奥特曼是你什么人';
        const accept = vi.fn(() => {
            ref.current?.setTextAndSelection(prediction, { start: prediction.length, end: prediction.length });
        });

        act(() => root.render(createElement(MultiTextInput, {
            ref,
            defaultValue: '',
            prediction,
            acceptOnEmptySpace: true,
            onAcceptPrediction: accept,
            onKeyPress,
            onChangeText,
        })));

        // Simulate React Native's exact event order: onKeyPress(' ') fires first (preventDefault is a no-op
        // on native TextInput), immediately followed by onChangeText(' ').
        act(() => {
            captured.props.onKeyPress({ nativeEvent: { key: ' ' }, preventDefault: vi.fn() });
            captured.props.onChangeText(' ');
        });

        expect(onKeyPress).not.toHaveBeenCalled();
        expect(accept).toHaveBeenCalledTimes(1);
        expect(ref.current?.getText()).toBe(prediction);
        expect(captured.props.value).toBe(prediction);
        expect(onChangeText).toHaveBeenLastCalledWith(prediction);
    });

    it('allows normal spaces once the user has started typing', () => {
        const ref = createRef<MultiTextInputHandle>();
        const accept = vi.fn();
        act(() => root.render(createElement(MultiTextInput, {
            ref,
            defaultValue: 'hello',
            prediction: 'hello world',
            acceptOnEmptySpace: true,
            onAcceptPrediction: accept,
        })));

        act(() => {
            captured.props.onKeyPress({ nativeEvent: { key: ' ' }, preventDefault: vi.fn() });
            captured.props.onChangeText('hello ');
        });

        expect(accept).not.toHaveBeenCalled();
        expect(ref.current?.getText()).toBe('hello ');
    });
});
