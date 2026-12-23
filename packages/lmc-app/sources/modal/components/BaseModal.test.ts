import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ OS: 'android' }));
const preference = vi.hoisted(() => ({ motion: 'full' as 'full' | 'gentle' | 'off' }));

vi.mock('react-native', async () => {
    const ReactModule = await import('react');
    const host = (name: string) => (props: any) => ReactModule.createElement(name, props, props.children);
    class AnimatedValue {
        interpolate() {
            return 1;
        }
    }
    return {
        Animated: {
            Value: AnimatedValue,
            View: host('AnimatedView'),
            timing: () => ({ start: () => undefined, stop: () => undefined }),
        },
        KeyboardAvoidingView: host('KeyboardAvoidingView'),
        Modal: host('Modal'),
        Platform: { get OS() { return platform.OS; }, select: (values: any) => values[platform.OS] ?? values.default },
        StyleSheet: { absoluteFillObject: {}, create: (styles: unknown) => styles },
        TouchableWithoutFeedback: host('TouchableWithoutFeedback'),
        View: host('View'),
    };
});

vi.mock('@/components/AnimatedOverlay', async () => {
    const ReactModule = await import('react');
    return {
        AnimatedBlurBackdrop: (props: any) => ReactModule.createElement('AnimatedBlurBackdrop', props),
    };
});

// This test exercises request-close policy, not the persisted preference store.
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => preference.motion }));

import { effectiveMotion } from '@/sync/personalization';
import { BaseModal } from './BaseModal';

beforeAll(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function renderModal(props: Record<string, unknown>): ReactTestRenderer {
    let renderer!: ReactTestRenderer;
    act(() => {
        renderer = create(React.createElement(
            BaseModal as any,
            { visible: true, ...props },
            React.createElement('Child'),
        ));
    });
    return renderer;
}

describe('BaseModal request-close policy', () => {
    it('keeps hardware request-close independent from backdrop policy', () => {
        const onClose = vi.fn();
        const renderer = renderModal({ onClose, closeOnBackdrop: false });

        act(() => renderer.root.findByType('Modal').props.onRequestClose());

        expect(onClose).toHaveBeenCalledOnce();
    });

    it('can explicitly suppress hardware request-close', () => {
        const onClose = vi.fn();
        const renderer = renderModal({ onClose, closeOnRequestClose: false });

        act(() => renderer.root.findByType('Modal').props.onRequestClose());

        expect(onClose).not.toHaveBeenCalled();
    });
});

describe('scrollable web modal presentation', () => {
    it.each([{ blurBackdrop: true }, { staticWebPresentation: true }])(
        'renders the fixed modal without an animated layer for %j',
        props => {
            platform.OS = 'web';
            const close = vi.fn();
            let renderer: ReactTestRenderer | undefined;
            try {
                renderer = renderModal({ onClose: close, ...props });
                const modal = renderer!.root.findByType('Modal');
                const container = modal.findByType('KeyboardAvoidingView');
                expect(modal.props.animationType).toBe('none');
                expect(container.props.dataSet).toMatchObject({ lmcStaticModal: 'true' });
                expect(modal.findAllByType('AnimatedView')).toHaveLength(0);
                const backdrop = modal.findByType('TouchableWithoutFeedback');
                expect(Object.assign({}, ...backdrop.findByType('View').props.style).backgroundColor).toBe('rgba(0, 0, 0, 0.08)');
                act(() => backdrop.props.onPress());
                expect(close).toHaveBeenCalledOnce();
            } finally {
                if (renderer) act(() => renderer!.unmount());
                platform.OS = 'android';
            }
        },
    );
});

it('restores the web workspace only after the last static modal closes', () => {
    const root = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
    vi.stubGlobal('document', { documentElement: root });
    platform.OS = 'web';
    let first: ReactTestRenderer | undefined;
    let second: ReactTestRenderer | undefined;
    try {
        first = renderModal({ staticWebPresentation: true });
        second = renderModal({ staticWebPresentation: true });
        expect(root.setAttribute).toHaveBeenCalledWith('data-lmc-static-modal-open', '');
        act(() => first!.unmount());
        first = undefined;
        expect(root.removeAttribute).not.toHaveBeenCalled();
        act(() => second!.unmount());
        second = undefined;
        expect(root.removeAttribute).toHaveBeenCalledExactlyOnceWith('data-lmc-static-modal-open');
    } finally {
        if (first) act(() => first!.unmount());
        if (second) act(() => second!.unmount());
        platform.OS = 'android';
        vi.unstubAllGlobals();
    }
});

describe('static web modal enter and exit', () => {
    beforeEach(() => {
        platform.OS = 'web';
        vi.useFakeTimers();
    });
    afterEach(() => {
        platform.OS = 'android';
        preference.motion = 'full';
        vi.useRealTimers();
    });

    const update = (renderer: ReactTestRenderer, props: Record<string, unknown>) => act(() => {
        renderer.update(React.createElement(BaseModal as any, { staticWebPresentation: true, ...props }, React.createElement('Child')));
    });
    const states = (renderer: ReactTestRenderer) => renderer.root
        .findAll((n: any) => n.type === 'View' && (n.props.dataSet?.yulorModalBackdrop || n.props.dataSet?.yulorModalPanel))
        .map((n: any) => `${n.props.dataSet.yulorModalPanel ? 'panel' : 'backdrop'}:${n.props.dataSet.state}`);

    it('opens through CSS attributes and holds the closing state for 135ms', () => {
        const onExitComplete = vi.fn();
        const renderer = renderModal({ staticWebPresentation: true, onExitComplete });
        expect(states(renderer)).toEqual(['backdrop:open', 'panel:open']);

        update(renderer, { visible: false, onExitComplete });
        expect(states(renderer)).toEqual(['backdrop:closing', 'panel:closing']);
        expect(renderer.root.findByType('Modal').props.visible).toBe(true);
        expect(renderer.root.findAllByType('AnimatedView')).toHaveLength(0);
        act(() => { vi.advanceTimersByTime(134); });
        expect(onExitComplete).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(1); });
        expect(onExitComplete).toHaveBeenCalledOnce();
        act(() => renderer.unmount());
    });

    it('leaves at once when motion is off, which is also what prefers-reduced-motion resolves to', () => {
        expect(effectiveMotion('full', true)).toBe('off');
        preference.motion = 'off';
        const onExitComplete = vi.fn();
        const renderer = renderModal({ staticWebPresentation: true, onExitComplete });
        update(renderer, { visible: false, onExitComplete });
        expect(onExitComplete).toHaveBeenCalledOnce();
        act(() => renderer.unmount());
        act(() => { vi.runAllTimers(); });
        expect(onExitComplete).toHaveBeenCalledOnce();
    });

    it('hides at once without onExitComplete', () => {
        const renderer = renderModal({ staticWebPresentation: true });
        update(renderer, { visible: false });
        expect(renderer.root.findByType('Modal').props.visible).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
        act(() => renderer.unmount());
    });

    it('never flashes a dialog that was covered mid-exit and mounts again already closed', () => {
        const onExitComplete = vi.fn();
        const renderer = renderModal({ staticWebPresentation: true, visible: false, onExitComplete });
        expect(renderer.root.findByType('Modal').props.visible).toBe(false);
        expect(onExitComplete).toHaveBeenCalledOnce();
        act(() => renderer.unmount());
    });

    it('dims the backdrop slightly stronger when stacked above another web modal', () => {
        const renderer = renderModal({ staticWebPresentation: true, stacked: true });
        const backdrop = renderer.root.findByType('TouchableWithoutFeedback').findByType('View');
        expect(Object.assign({}, ...backdrop.props.style).backgroundColor).toBe('rgba(0, 0, 0, 0.28)');
        act(() => renderer.unmount());
    });

    it('disables RNW Modal animationType on non-static web modals so activeModalStack switches immediately', () => {
        const renderer = renderModal({ staticWebPresentation: false, animationType: 'fade' });
        expect(renderer.root.findByType('Modal').props.animationType).toBe('none');
        act(() => renderer.unmount());
    });
});
