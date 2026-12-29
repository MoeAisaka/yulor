// @vitest-environment jsdom
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { input: { text: '#000', placeholder: '#777' } } } }) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({ fontFamily: 'sans-serif' }) } }));
import { MultiTextInput, type MultiTextInputHandle } from './MultiTextInput.web';

describe('web composer Enter and IME', () => {
    let root: Root;
    let container: HTMLDivElement;
    let input: HTMLTextAreaElement;
    const onKeyPress = vi.fn(() => true);
    const key = (extra: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...extra });
        act(() => input.dispatchEvent(event)); return event;
    };
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); onKeyPress.mockClear();
        container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
        act(() => root.render(createElement(MultiTextInput, { defaultValue: '中文草稿', onKeyPress })));
        input = container.querySelector('textarea')!; input.focus();
    });
    afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
    it('forwards plain Enter and the Shift modifier without losing focus', () => {
        expect(key().defaultPrevented).toBe(true); key({ shiftKey: true });
        const enter = { key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false };
        expect(onKeyPress.mock.calls).toEqual([[enter], [{ ...enter, shiftKey: true }]]);
        expect(document.activeElement).toBe(input);
    });
    it('does not send while composition is active even if a key event omits isComposing', () => {
        act(() => input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
        key(); expect(onKeyPress).not.toHaveBeenCalled();
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
        try {
            act(() => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' })));
            // The Enter that confirms the candidate arrives right after, no longer marked as composing.
            now.mockReturnValue(1_000_079);
            expect(key().defaultPrevented).toBe(true); expect(onKeyPress).not.toHaveBeenCalled();
            now.mockReturnValue(1_000_080);
            key(); expect(onKeyPress).toHaveBeenCalledTimes(1);
        } finally { now.mockRestore(); }
    });
    it('forwards the modifiers and auto-repeat that shortcuts depend on', () => {
        key({ ctrlKey: true }); key({ metaKey: true }); key({ altKey: true }); key({ repeat: true });
        expect(onKeyPress.mock.calls.map(([event]: any) => [event.ctrlKey, event.metaKey, event.altKey, event.repeat]))
            .toEqual([[true, false, false, false], [false, true, false, false], [false, false, true, false], [false, false, false, true]]);
    });
    it('does not send native composing Enter or WebKit legacy keyCode 229', () => {
        key({ isComposing: true }); key({ keyCode: 229 }); expect(onKeyPress).not.toHaveBeenCalled();
    });
    it('programmatic insertion and clearing notify once even without a parent rerender', () => {
        const ref = createRef<MultiTextInputHandle>();
        const onChangeText = vi.fn();
        act(() => root.render(createElement(MultiTextInput, { ref, defaultValue: '中文草稿', onKeyPress, onChangeText })));
        act(() => ref.current!.setTextAndSelection('多行\n补全', { start: 5, end: 5 }));
        expect(input.value).toBe('多行\n补全');
        expect(input.selectionStart).toBe(5);
        expect(container.querySelector('.lmc-textarea-mirror')?.textContent).toBe('多行\n补全 ');
        act(() => ref.current!.setTextAndSelection('', { start: 0, end: 0 }));
        expect(input.value).toBe('');
        expect(container.querySelector('.lmc-textarea-mirror')?.textContent).toBe(' ');
        expect(onChangeText.mock.calls).toEqual([['多行\n补全'], ['']]);
        expect(document.activeElement).toBe(input);
    });
    it('keeps the CSS mirror in sync for controlled drafts and trailing blank lines', () => {
        act(() => root.render(createElement(MultiTextInput, { value: '第一行\n', placeholder: '输入消息' })));
        expect(container.querySelector('.lmc-textarea-mirror')?.textContent).toBe('第一行\n ');
        act(() => root.render(createElement(MultiTextInput, { value: '', placeholder: '输入消息' })));
        expect(container.querySelector('.lmc-textarea-mirror')?.textContent).toBe('输入消息 ');
    });
    it('touch activation focuses without asking the browser to scroll the document', () => {
        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        input.setSelectionRange(1, 3); input.blur();
        const focus = vi.spyOn(input, 'focus');
        const down = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true });
        act(() => input.dispatchEvent(down));
        expect(down.defaultPrevented).toBe(true);
        expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
        expect(document.activeElement).toBe(input);
        expect(input.value).toBe('中文草稿');
        expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
        focus.mockClear();
        const editing = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true });
        act(() => input.dispatchEvent(editing));
        expect(editing.defaultPrevented).toBe(false);
        expect(focus).not.toHaveBeenCalled();
        focus.mockRestore();
    });
    it('leaves mouse selection and secondary-button activation native', () => {
        vi.stubGlobal('matchMedia', () => ({ matches: false }));
        input.blur();
        const focus = vi.spyOn(input, 'focus');
        for (const button of [0, 2]) {
            const down = new MouseEvent('mousedown', { button, bubbles: true, cancelable: true });
            act(() => input.dispatchEvent(down));
            expect(down.defaultPrevented).toBe(false);
        }
        expect(focus).not.toHaveBeenCalled();
        focus.mockRestore();
    });
    it('imperative focus also preserves the document scroll position', () => {
        const ref = createRef<MultiTextInputHandle>();
        act(() => root.render(createElement(MultiTextInput, { ref, defaultValue: '中文草稿' })));
        input.blur();
        const focus = vi.spyOn(input, 'focus');
        act(() => ref.current!.focus());
        expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
        expect(document.activeElement).toBe(input);
        focus.mockRestore();
    });
});

describe('the predicted next message', () => {
    let root: Root;
    let container: HTMLDivElement;
    const accept = vi.fn();
    const $ = (selector: string) => container.querySelector<HTMLElement>(selector)!;
    const input = () => $('textarea') as unknown as HTMLTextAreaElement;
    const ghost = () => ($('.lmc-composer-ghost')?.hidden === false ? [$('.lmc-composer-ghost-typed').textContent, $('.lmc-composer-ghost-rest').textContent] : null);
    const show = (prediction: string | null, defaultValue = '') => act(() => root.render(createElement(MultiTextInput, { defaultValue, placeholder: 'Message', prediction, predictionLabel: 'Use it', onAcceptPrediction: accept })));
    const type = (text: string) => act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), text);
        input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); accept.mockClear();
        container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
    });
    afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

    it('takes the place of the placeholder, and gives it back', () => {
        show('Run the tests');
        expect([ghost(), input().placeholder]).toEqual([['', 'Run the tests'], '']);
        show(null);
        expect([ghost(), input().placeholder]).toEqual([null, 'Message']);
    });

    it('runs on from what is typed, and goes when the words turn away', () => {
        show('Run the tests');
        type('run');
        expect(ghost()).toEqual(['run', ' the tests']);
        type('running');
        expect(ghost()).toBeNull();
        type('');
        expect(ghost()).toEqual(['', 'Run the tests']);
    });

    it('starts from a saved draft that leads to it, and stays away from any other', () => {
        show('Run the tests', 'Run the');
        expect(ghost()).toEqual(['Run the', ' tests']);
        act(() => root.render(null));
        show('Run the tests', 'Stop');
        expect(ghost()).toBeNull();
    });

    it('is out of sight while an input method is composing', () => {
        show('继续补测试');
        act(() => { input().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
        expect(ghost()).toBeNull();
        type('ji');
        expect(ghost()).toBeNull();
        type('继续');
        act(() => { input().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '继续' })); });
        expect(ghost()).toEqual(['继续', '补测试']);
    });

    it('shows the Enter key badge while empty and switches to the continue badge once a prefix is typed', () => {
        act(() => root.render(createElement(MultiTextInput, {
            defaultValue: '',
            placeholder: 'Message',
            prediction: 'Run the tests',
            predictionLabel: '填入建议',
            predictionKeyLabel: '↵ 回车',
            onAcceptPrediction: accept,
        })));
        const keyBadge = $('.lmc-composer-ghost-key');
        expect(keyBadge.textContent).toBe('↵ 回车');
        type('Run');
        expect(ghost()).toEqual(['Run', ' the tests']);
        expect(keyBadge.textContent).toBe('→');
        type('');
        expect(ghost()).toEqual(['', 'Run the tests']);
        expect(keyBadge.textContent).toBe('↵ 回车');
    });

    it('is taken by a press on its chip, which keeps the caret in the field and is not a Tab stop', () => {
        show('Run the tests');
        const chip = $('[data-testid="composer-ghost-accept"]') as HTMLButtonElement;
        expect([chip.tabIndex, chip.getAttribute('aria-label')]).toEqual([-1, 'Use it Run the tests']);
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        act(() => { chip.dispatchEvent(down); chip.click(); });
        expect(down.defaultPrevented).toBe(true);
        expect(accept).toHaveBeenCalledTimes(1);
    });

    it('accepts on empty-box virtual-keyboard Space when acceptOnEmptySpace is enabled, and leaves non-empty or desktop Space alone', () => {
        const onChangeText = vi.fn();
        act(() => root.render(createElement(MultiTextInput, {
            defaultValue: '',
            placeholder: 'Message',
            prediction: '那奥特曼是你什么人',
            predictionLabel: '按空格键接受',
            onAcceptPrediction: accept,
            acceptOnEmptySpace: true,
            onChangeText,
        })));
        // Virtual keyboards (Android/iOS) often deliver a single space via input/onChange without keydown ' '
        type(' ');
        expect(accept).toHaveBeenCalledTimes(1);
        expect(onChangeText).not.toHaveBeenCalled();

        // Typing text first, then adding a space must NOT accept the prediction
        accept.mockClear();
        onChangeText.mockClear();
        act(() => root.render(createElement(MultiTextInput, {
            defaultValue: 'Run',
            placeholder: 'Message',
            prediction: 'Run the tests',
            predictionLabel: '按空格键接受',
            onAcceptPrediction: accept,
            acceptOnEmptySpace: true,
            onChangeText,
        })));
        type('Run ');
        expect(accept).not.toHaveBeenCalled();
        expect(onChangeText).toHaveBeenCalledWith('Run ');

        // Desktop (acceptOnEmptySpace=false) must NOT hijack empty-box Space
        accept.mockClear();
        onChangeText.mockClear();
        act(() => root.render(createElement(MultiTextInput, {
            defaultValue: '',
            placeholder: 'Message',
            prediction: 'Run the tests',
            predictionLabel: 'Tab',
            onAcceptPrediction: accept,
            acceptOnEmptySpace: false,
            onChangeText,
        })));
        type(' ');
        expect(accept).not.toHaveBeenCalled();
        expect(onChangeText).toHaveBeenCalledWith(' ');
    });
});
