// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const typed = vi.hoisted(() => ({ change: null as null | ((text: string) => void) }));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ScrollView: ({ children }: any) => React.createElement('div', {}, children),
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
    TextInput: ({ onChangeText }: any) => {
        typed.change = onChangeText;
        return React.createElement('textarea');
    },
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => fn({ colors: {} }) },
    useUnistyles: () => ({ theme: { dark: false, colors: {} } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, testID, disabled }: any) => React.createElement(
        'button', { 'data-testid': testID, onClick: onPress, disabled }, children,
    ),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: ({ markdown }: any) => React.createElement('p', {}, markdown) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en' }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('./Toast', () => ({ showToast: () => {} }));

import { MarkdownReviewView, useMarkdownReviewStore } from './MarkdownReviewView';
import { useWorkspaceBus } from './workspaceBusStore';

const SOURCE = '# Goals\n\nShip it.';

describe('MarkdownReviewView', () => {
    let container: HTMLDivElement;
    let root: Root;
    const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const click = (id: string) => act(() => byTestId(id)!.click());
    const onAfterSend = vi.fn();
    const render = (source = SOURCE) => act(() => root.render(
        React.createElement(MarkdownReviewView, { sessionId: 's1', filePath: 'prd.md', source, onAfterSend }),
    ));

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        useMarkdownReviewStore.setState({ comments: {} });
        container = document.createElement('div');
        root = createRoot(container);
    });
    afterEach(() => act(() => root.unmount()));

    const addComment = (blockId: string, text: string) => {
        click(`markdown-review-add-${blockId}`);
        act(() => typed.change!(text));
        click('markdown-review-save');
    };

    it('comments on a block, then sends every pending comment into the composer', () => {
        render();
        expect(byTestId('markdown-review-send')).toBeNull();
        addComment('L3-3', 'Which release?');
        expect(container.textContent).toContain('Which release?');
        expect(byTestId('markdown-review-send')!.textContent).toBe('Send 1 comment to Agent');

        click('markdown-review-send');
        const { pendingInsert, pendingComposerFocus } = useWorkspaceBus.getState();
        expect(pendingInsert).toMatchObject({ sessionId: 's1' });
        expect(pendingInsert!.text).toContain('`prd.md`');
        expect(pendingInsert!.text).toContain('L3 · section "Goals"');
        expect(pendingInsert!.text).toContain('Comment: Which release?');
        expect(pendingComposerFocus).toMatchObject({ sessionId: 's1' });
        expect(byTestId('markdown-review-send')).toBeNull();
        expect(onAfterSend).toHaveBeenCalled();
    });

    it('edits and deletes a comment, and keeps one whose block changed', () => {
        render();
        addComment('L3-3', 'first');
        const id = useMarkdownReviewStore.getState().comments['s1:prd.md'][0].id;
        click(`markdown-review-edit-${id}`);
        act(() => typed.change!('second'));
        click('markdown-review-save');
        expect(useMarkdownReviewStore.getState().comments['s1:prd.md']).toMatchObject([{ id, body: 'second' }]);

        render('# Goals\n\nRewritten.');
        expect(byTestId('markdown-review-outdated')!.textContent).toContain('second');
        click(`markdown-review-delete-${id}`);
        expect(byTestId('markdown-review-send')).toBeNull();
    });
});
