// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayItem } from '@/hooks/useGroupedMessages';
import type { Message } from '@/sync/typesMessage';
import {
    ChatPromptNavigation,
    collectChatPrompts,
    isNavigableChatPromptMessage,
} from './ChatPromptNavigation';

vi.mock('react-native', () => {
    const ReactLib = require('react');
    const View = ReactLib.forwardRef(({ children, testID, ...rest }: any, ref: any) =>
        ReactLib.createElement('div', { ref, 'data-testid': testID, ...rest }, children),
    );
    const Text = ({ children, ...rest }: any) => ReactLib.createElement('span', rest, children);
    const Pressable = ReactLib.forwardRef(({ children, onPress, disabled, testID, accessibilityLabel, ...rest }: any, ref: any) =>
        ReactLib.createElement(
            'button',
            {
                ref,
                type: 'button',
                disabled,
                'data-testid': testID,
                'aria-label': accessibilityLabel,
                onClick: () => { if (!disabled) onPress?.(); },
                ...rest,
            },
            typeof children === 'function' ? children({ pressed: false }) : children,
        ),
    );
    const FlatList = ({ data = [], renderItem, keyExtractor }: any) =>
        ReactLib.createElement(
            'div',
            { 'data-testid': 'mock-flatlist' },
            data.map((item: any, index: number) =>
                ReactLib.createElement(
                    ReactLib.Fragment,
                    { key: keyExtractor ? keyExtractor(item, index) : String(index) },
                    renderItem({ item, index }),
                ),
            ),
        );
    return {
        Platform: { OS: 'web', select: (m: any) => m.web ?? m.default },
        View,
        Text,
        Pressable,
        TouchableOpacity: Pressable,
        FlatList,
    };
});

vi.mock('@expo/vector-icons', () => ({
    Octicons: () => null,
}));

vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        create: (factory: any) => factory({
            dark: true,
            colors: {
                text: '#fff',
                textSecondary: '#aaa',
                textLink: '#4ea1ff',
                surface: '#222',
                surfaceHighest: '#333',
                divider: '#444',
            },
        }),
    },
    useUnistyles: () => ({
        theme: {
            dark: true,
            colors: {
                text: '#fff',
                textSecondary: '#aaa',
                textLink: '#4ea1ff',
                surface: '#222',
                surfaceHighest: '#333',
                divider: '#444',
            },
        },
    }),
}));

vi.mock('@/text', () => ({
    getDateLocale: () => 'zh-CN',
    t: (key: string) => key,
}));

describe('ChatPromptNavigation', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('collects only navigable user prompts and excludes system deliveries / agent messages', () => {
        const userReal: Message = {
            kind: 'user-text',
            id: 'u1',
            localId: 'loc-1',
            createdAt: 1700000000000,
            text: '137重启了',
            meta: undefined,
        };
        const userMail: Message = {
            kind: 'user-text',
            id: 'u2',
            localId: null,
            createdAt: 1700000001000,
            text: '[agent mail from foo]\nThis is another agent writing to you, not your user.\nhello',
            meta: undefined,
        };
        const agentMsg: Message = {
            kind: 'agent-text',
            id: 'a1',
            localId: null,
            createdAt: 1700000002000,
            text: 'reply',
            meta: undefined,
        };

        expect(isNavigableChatPromptMessage(userReal, null, 'agy')).toBe(true);
        expect(isNavigableChatPromptMessage(userMail, null, 'agy')).toBe(false);
        expect(isNavigableChatPromptMessage(agentMsg, null, 'agy')).toBe(false);

        const items: DisplayItem[] = [
            { type: 'message', id: 'u1', message: userReal },
            { type: 'message', id: 'u2', message: userMail },
            { type: 'message', id: 'a1', message: agentMsg },
        ];
        const prompts = collectChatPrompts(items, null, 'agy');
        expect(prompts.map((p) => p.id)).toEqual(['u1']);
    });

    it('names an attachment-only prompt after its files', () => {
        const items = [{
            type: 'message', id: 'f1',
            message: { kind: 'user-text', id: 'f1', localId: 'f1', createdAt: 1, text: '' },
            attachedFiles: [{ tool: { input: { name: 'a.png' } } }, { tool: { input: { name: 'b.pdf' } } }],
        }] as unknown as DisplayItem[];
        expect(collectChatPrompts(items, null, 'agy').map((entry) => entry.summary)).toEqual(['a.png, b.pdf']);
    });

    it('keeps button disabled with loading label across multi-page scan and prevents duplicate clicks', async () => {
        let resolveLoad!: () => void;
        const onLoadOlder = vi.fn(() => new Promise<void>((resolve) => { resolveLoad = resolve; }));

        act(() => {
            root.render(
                React.createElement(ChatPromptNavigation, {
                    entries: [{ id: 'u1', summary: '137重启了', createdAt: 1700000000000, index: 0 }],
                    viewportHeight: 800,
                    selectedId: null,
                    hasMoreOlder: true,
                    isLoadingOlder: false,
                    jumpFailed: false,
                    onJump: vi.fn(),
                    onLoadOlder,
                }),
            );
        });

        const toggle = container.querySelector('[data-testid="chat-prompt-navigation-toggle"]') as HTMLButtonElement;
        expect(toggle).toBeTruthy();
        act(() => toggle.click());

        const loadBtn = container.querySelector('[data-testid="chat-prompt-navigation-load-older"]') as HTMLButtonElement;
        expect(loadBtn).toBeTruthy();
        expect(loadBtn.textContent).toContain('session.promptNavigation.loadOlder');
        expect(loadBtn.disabled).toBe(false);

        act(() => loadBtn.click());
        expect(onLoadOlder).toHaveBeenCalledTimes(1);
        expect(loadBtn.disabled).toBe(true);
        expect(loadBtn.textContent).toContain('common.loading');

        // Rapid second click while multi-page scan is running must not double-trigger
        act(() => loadBtn.click());
        expect(onLoadOlder).toHaveBeenCalledTimes(1);

        await act(async () => {
            resolveLoad();
            await Promise.resolve();
        });
        expect(loadBtn.disabled).toBe(false);
        expect(loadBtn.textContent).toContain('session.promptNavigation.loadOlder');
    });

    it('surfaces loadFailed message when onLoadOlder rejects', async () => {
        const onLoadOlder = vi.fn(async () => {
            throw new Error('network error');
        });

        act(() => {
            root.render(
                React.createElement(ChatPromptNavigation, {
                    entries: [{ id: 'u1', summary: '137重启了', createdAt: 1700000000000, index: 0 }],
                    viewportHeight: 800,
                    selectedId: null,
                    hasMoreOlder: true,
                    isLoadingOlder: false,
                    jumpFailed: false,
                    onJump: vi.fn(),
                    onLoadOlder,
                }),
            );
        });

        act(() => (container.querySelector('[data-testid="chat-prompt-navigation-toggle"]') as HTMLButtonElement).click());
        await act(async () => {
            (container.querySelector('[data-testid="chat-prompt-navigation-load-older"]') as HTMLButtonElement).click();
            await Promise.resolve();
        });

        expect(container.textContent).toContain('session.promptNavigation.loadFailed');
    });
});
