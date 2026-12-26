// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const motion = vi.hoisted(() => ({ value: 'full' }));
vi.mock('react-native', async () => {
    const R = await import('react');
    const el = (tag: string) => R.forwardRef(({ children, dataSet, testID, style, pointerEvents, onPress, ...rest }: any, ref: any) => R.createElement(tag, {
        ref, 'data-testid': testID, onClick: onPress, ...Object.fromEntries(Object.entries(dataSet ?? {}).map(([key, value]) => [`data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, value])),
    }, children));
    // Like React Native Web: a portal of its own that keeps the focus inside, then hands it back.
    const Modal = ({ visible, children }: any) => {
        const [holder] = R.useState(() => Object.assign(document.createElement('div'), { className: 'layer' }));
        R.useLayoutEffect(() => { document.body.appendChild(holder); return () => { holder.remove(); }; }, [holder]);
        R.useEffect(() => {
            const before = document.activeElement as HTMLElement | null;
            const trap = () => { if ([...document.querySelectorAll('.layer')].at(-1) === holder && !holder.contains(document.activeElement) && !holder.hasAttribute('inert')) holder.querySelector('button')?.focus(); };
            document.addEventListener('focus', trap, true);
            return () => { document.removeEventListener('focus', trap, true); before?.focus(); };
        }, [holder]);
        return visible ? createPortal(children, holder) : null;
    };
    class Value { interpolate() { return 0; } }
    return {
        Platform: { OS: 'web', select: (map: any) => map.web ?? map.default }, Alert: { alert: () => {} },
        View: el('div'), KeyboardAvoidingView: el('div'), TouchableWithoutFeedback: ({ children }: any) => children, Modal,
        Animated: { Value, View: el('div'), timing: () => ({ start: () => {}, stop: () => {} }) },
        StyleSheet: { absoluteFillObject: {}, create: (styles: any) => styles },
    };
});
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => motion.value }));
vi.mock('@/sync/personalization', () => ({ motionDuration: (_: string, ms: number) => ms }));
vi.mock('@/components/AnimatedOverlay', () => ({ AnimatedBlurBackdrop: () => null }));
vi.mock('@/components/textLayoutContext', async () => {
    const R = await import('react');
    return { CompactControlTextContext: R.createContext(false), InteractiveControlTextContext: R.createContext(false), ModalSelectableTextContext: R.createContext(false) };
});
vi.mock('@/components/CommandPalette/CommandPaletteModal', () => ({ CommandPaletteModal: () => null }));
vi.mock('@/components/CommandPalette', () => ({ CommandPalette: () => null }));
vi.mock('./components/WebAlertModal', () => ({ WebAlertModal: () => null }));
vi.mock('./components/WebPromptModal', () => ({ WebPromptModal: () => null }));
vi.mock('@/components/ImagePreviewModal', () => ({ ImagePreviewLayer: () => null, closeImagePreview: () => {}, isImagePreviewOpen: () => false }));

import { Modal } from './ModalManager';
import { ModalProvider } from './ModalProvider';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
const Dialog = ({ name, onClose }: { name: string; onClose?: () => void }) => {
    React.useEffect(() => { document.querySelector<HTMLElement>(`[data-testid="${name}"]`)?.focus(); }, [name]);
    return React.createElement('button', { 'data-testid': name, onClick: onClose }, name);
};
const show = (name: string, extra: object = {}) => { let id = ''; act(() => { id = Modal.show({ component: Dialog, props: { name }, ...extra }); }); return id; };
const open = () => ['a', 'b', 'c'].filter((name) => document.querySelector(`[data-testid="${name}"]`));
const states = () => [...document.querySelectorAll('[data-yulor-modal-panel]')].map((node) => node.getAttribute('data-state'));
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
    vi.useFakeTimers();
    motion.value = 'full';
    delete document.documentElement.dataset.lmcMotion;
    Modal.resetForTest();
    host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = '<input id="composer"><button id="opener">open</button><div id="app"></div>';
    root = createRoot(host.querySelector('#app')!);
    act(() => root.render(React.createElement(ModalProvider, null, null)));
    host.querySelector<HTMLElement>('#opener')!.focus();
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('dialogs leave with motion by default', () => {
    it('stays for its way out, then goes', async () => {
        const id = show('a');
        act(() => Modal.hide(id));
        expect([open(), states()]).toEqual([['a'], ['closing']]);
        // Asking again neither cuts it short nor starts it over.
        await wait(100);
        act(() => Modal.hide(id));
        await wait(40);
        expect(open()).toEqual([]);
    });

    it('goes at once when it opts out, and when motion is off', () => {
        const plain = show('a', { animateExit: false });
        act(() => Modal.hide(plain));
        expect(open()).toEqual([]);
        motion.value = 'off';
        document.documentElement.dataset.lmcMotion = 'off';
        const still = show('b', { animateExit: true });
        act(() => Modal.hide(still));
        expect(open()).toEqual([]);
    });

    it('never swallows or stacks a dialog that opens right after one closes', async () => {
        const first = show('a');
        act(() => { Modal.hide(first); Modal.show({ component: Dialog, props: { name: 'b' } }); });
        expect([open(), states()]).toEqual([['b'], ['open']]);
        // The same again halfway through the way out, and the old timer must not take the new one along.
        const second = show('c');
        act(() => Modal.hide(second));
        await wait(60);
        const third = show('a');
        expect(open()).toEqual(['a', 'b']);
        await wait(500);
        expect([open(), states()]).toEqual([['a', 'b'], ['open', 'open']]);
        act(() => { for (let i = 0; i < 5; i += 1) { Modal.hide(third); Modal.show({ component: Dialog, props: { name: 'c' } }); } });
        await wait(500);
        expect(states().every((state) => state === 'open')).toBe(true);
    });

    it('lets a dialog and the picker above it leave together, and takes a covered one at once', async () => {
        const parent = show('a');
        const child = show('b');
        act(() => { Modal.hide(child); Modal.hide(parent); });
        expect(states()).toEqual(['closing', 'closing']);
        await wait(140);
        expect(open()).toEqual([]);
        const under = show('a');
        show('b');
        act(() => Modal.hide(under));
        expect([open(), states()]).toEqual([['b'], ['open']]);
    });

    it('gives the keyboard back as the way out starts and leaves a newer focus alone', async () => {
        const id = show('a');
        expect((document.activeElement as HTMLElement).dataset.testid).toBe('a');
        act(() => Modal.hide(id));
        expect(document.activeElement?.id).toBe('opener');
        host.querySelector<HTMLElement>('#composer')!.focus();
        expect(document.activeElement?.id).toBe('composer');
        await wait(140);
        await wait(10);
        expect(open()).toEqual([]);
        expect(document.activeElement?.id).toBe('composer');
    });
});
