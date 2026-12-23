import React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ OS: 'web' }));

vi.mock('react-native', async () => {
    const ReactModule = await import('react');
    const host = (name: string) => (props: any) => ReactModule.createElement(name, props, props.children);
    return {
        Platform: { get OS() { return platform.OS; } },
        Alert: { alert: vi.fn() },
        View: host('View'),
    };
});

vi.mock('@/text', () => ({ t: (key: string) => key }));

vi.mock('./components/WebAlertModal', async () => {
    const ReactModule = await import('react');
    return {
        WebAlertModal: (props: any) => ReactModule.createElement('WebAlertModal', props),
    };
});

vi.mock('./components/WebPromptModal', async () => {
    const ReactModule = await import('react');
    return {
        WebPromptModal: (props: any) => ReactModule.createElement('WebPromptModal', props),
    };
});

vi.mock('./components/CustomModal', async () => {
    const ReactModule = await import('react');
    return {
        CustomModal: ({ config, stacked, onClose, onExitComplete }: any) => {
            const Comp = config.component;
            return ReactModule.createElement(
                'CustomModal',
                { id: config.id, exiting: Boolean(config.exiting), stacked: Boolean(stacked), onClose, onExitComplete },
                ReactModule.createElement(Comp, { ...config.props, onClose }),
            );
        },
    };
});

vi.mock('@/components/ImagePreviewModal', () => ({
    ImagePreviewLayer: () => null,
    closeImagePreview: vi.fn(),
    isImagePreviewOpen: () => false,
}));

import { Modal } from './ModalManager';
import { ModalProvider, useModal } from './ModalProvider';

describe('ModalProvider stacking behavior', () => {
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        platform.OS = 'web';
        Modal.resetForTest();
    });

    afterEach(() => {
        Modal.resetForTest();
        vi.unstubAllGlobals();
    });

    it('keeps lower custom modals mounted on web so nested modals preserve parent state and callbacks', () => {
        let mountCount = 0;
        let lastDraft: string | null = null;

        function ChildPicker({ onPick, onClose }: { onPick: (v: string) => void; onClose?: () => void }) {
            return React.createElement('ChildPicker', {
                onSelect: () => {
                    onPick('/Users/me/work/site');
                    onClose?.();
                },
            });
        }

        function ParentForm({ onClose }: { onClose?: () => void }) {
            const [picked, setPicked] = React.useState('');
            React.useEffect(() => { mountCount += 1; }, []);
            lastDraft = picked;
            return React.createElement('ParentForm', {
                picked,
                onOpenPicker: () => Modal.show({
                    component: ChildPicker,
                    props: { onPick: (v: string) => setPicked(v) },
                    animateExit: true,
                }),
                onClose,
            });
        }

        let renderer!: ReactTestRenderer;
        act(() => {
            renderer = create(React.createElement(ModalProvider, null, React.createElement('App')));
        });

        act(() => {
            Modal.show({ component: ParentForm, props: {}, animateExit: true });
        });
        expect(mountCount).toBe(1);

        const parentBefore = renderer.root.findByType('ParentForm');
        act(() => {
            parentBefore.props.onOpenPicker();
        });

        const modals = renderer.root.findAllByType('CustomModal');
        expect(modals).toHaveLength(2);
        expect(modals[0].props.stacked).toBe(false);
        expect(modals[1].props.stacked).toBe(true);

        const child = renderer.root.findByType('ChildPicker');
        act(() => {
            child.props.onSelect();
        });
        // Child is exiting; complete its exit animation to remove it.
        const exitingChild = renderer.root.findAllByType('CustomModal')[1];
        expect(exitingChild.props.exiting).toBe(true);
        act(() => {
            exitingChild.props.onExitComplete();
        });

        expect(renderer.root.findAllByType('CustomModal')).toHaveLength(1);
        expect(mountCount).toBe(1);
        expect(lastDraft).toBe('/Users/me/work/site');
        expect(renderer.root.findByType('ParentForm').props.picked).toBe('/Users/me/work/site');

        act(() => renderer.unmount());
    });

    it('prunes an exiting modal when a follow-up modal opens immediately after onClose', () => {
        const First = () => React.createElement('First');
        const Second = () => React.createElement('Second');

        let renderer!: ReactTestRenderer;
        act(() => {
            renderer = create(React.createElement(ModalProvider, null, React.createElement('App')));
        });

        let firstId = '';
        act(() => {
            firstId = Modal.show({ component: First, props: {}, animateExit: true });
        });
        act(() => {
            Modal.hide(firstId);
            Modal.show({ component: Second, props: {}, animateExit: true });
        });

        const modals = renderer.root.findAllByType('CustomModal');
        expect(modals).toHaveLength(1);
        expect(modals[0].props.stacked).toBe(false);
        expect(renderer.root.findAllByType('First')).toHaveLength(0);
        expect(renderer.root.findAllByType('Second')).toHaveLength(1);

        act(() => renderer.unmount());
    });

    it('dismissTopModal closes only the top modal and ignores Escape while top modal is exiting', () => {
        const First = () => React.createElement('First');
        const Second = () => React.createElement('Second');
        let dismiss!: () => boolean;
        function Probe() {
            const modal = useModal();
            dismiss = modal.dismissTopModal;
            return null;
        }

        let renderer!: ReactTestRenderer;
        act(() => {
            renderer = create(React.createElement(ModalProvider, null, React.createElement(Probe)));
        });

        act(() => {
            Modal.show({ component: First, props: {}, animateExit: true });
            Modal.show({ component: Second, props: {}, animateExit: true });
        });

        let handled = false;
        act(() => { handled = dismiss(); });
        expect(handled).toBe(true);
        expect(renderer.root.findAllByType('CustomModal')[1].props.exiting).toBe(true);
        expect(renderer.root.findAllByType('CustomModal')[0].props.exiting).toBe(false);

        // Second Escape while top modal is still exiting must not dismiss First.
        act(() => { handled = dismiss(); });
        expect(handled).toBe(true);
        expect(renderer.root.findAllByType('CustomModal')[0].props.exiting).toBe(false);

        act(() => renderer.unmount());
    });

    it('renders only the single top modal on native platforms where UIKit cannot stack two Modals', () => {
        platform.OS = 'ios';
        const First = () => React.createElement('First');
        const Second = () => React.createElement('Second');

        let renderer!: ReactTestRenderer;
        act(() => {
            renderer = create(React.createElement(ModalProvider, null, React.createElement('App')));
        });

        act(() => {
            Modal.show({ component: First, props: {} });
            Modal.show({ component: Second, props: {} });
        });

        const modals = renderer.root.findAllByType('CustomModal');
        expect(modals).toHaveLength(1);
        expect(renderer.root.findAllByType('Second')).toHaveLength(1);
        expect(renderer.root.findAllByType('First')).toHaveLength(0);

        act(() => renderer.unmount());
    });
});
