// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openMarketplaceMock = vi.hoisted(() => vi.fn());

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ScrollView: ({ children }: any) => React.createElement('div', null, children),
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, testID, disabled, accessibilityLabel }: any) =>
        React.createElement('button', { type: 'button', 'data-testid': testID, disabled, 'aria-label': accessibilityLabel, onClick: onPress }, children),
}));

vi.mock('./YulorIcon', () => ({
    YulorIcon: () => null,
}));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: true,
            colors: {
                text: '#fff',
                textSecondary: '#aaa',
                surface: '#111',
                divider: '#222',
                radio: { active: '#3b82f6' },
            },
        },
    }),
}));

vi.mock('@/components/StyledText', () => ({
    Text: ({ children }: any) => React.createElement('span', null, children),
}));

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    t: (key: string) => (key === 'lmc.settings.marketplace' ? '能力市场' : key),
}));

vi.mock('./lmcColors', () => ({
    lmcColors: () => ({ brand: '#3b82f6', brandInk: '#3b82f6', subtle: '#222', rowSelected: '#333', tertiary: '#666' }),
}));

vi.mock('./SmoothCollapsible', () => ({
    SmoothChevron: () => null,
    SmoothCollapsible: ({ children, expanded }: any) => (expanded ? React.createElement('div', null, children) : null),
}));

vi.mock('./elevation', () => ({
    lmcElevation: () => ({}),
    lmcSurfaceBorder: () => ({}),
}));

vi.mock('./MarketplaceDialog', () => ({
    openMarketplace: openMarketplaceMock,
}));

vi.mock('@/sync/apiMarketplace', () => ({
    refreshMarketplaceStore: vi.fn(),
    useMarketplaceStore: () => ({ data: { items: [] } }),
}));

vi.mock('./PopoverPresence', () => ({
    computeAnchoredPopoverBox: () => ({ top: 100, left: 100, width: 320, maxHeight: 380, direction: 'up' }),
    popoverBackdropDataSet: () => ({}),
    popoverMotionDataSet: () => ({}),
    usePopoverPresence: (open: boolean) => ({ mounted: open, phase: open ? 'open' : 'closed' }),
    useVisualViewportBounds: () => ({ width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 }),
}));

import { ComposerPlusSheet } from './ComposerPlusSheet';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    openMarketplaceMock.mockClear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('ComposerPlusSheet marketplace routing', () => {
    it('routes the Marketplace row directly to standalone openMarketplace() matching the sidebar account menu', async () => {
        await act(async () => {
            root.render(React.createElement(ComposerPlusSheet, {
                onPickFiles: vi.fn(),
                onInsertWorkflowCommand: vi.fn(),
            }));
        });

        const trigger = document.querySelector('[data-testid="composer-plus-button"]') as HTMLButtonElement | null;
        expect(trigger).not.toBeNull();
        await act(async () => {
            trigger!.click();
        });

        const marketplaceRow = document.querySelector('[data-testid="composer-plus-action-marketplace"]') as HTMLButtonElement | null;
        expect(marketplaceRow).not.toBeNull();
        await act(async () => {
            marketplaceRow!.click();
        });
        expect(openMarketplaceMock).toHaveBeenCalledTimes(1);
    });

    it('offers to bring the digital staff bar back only while it is hidden', async () => {
        const render = (props = {}) => act(async () => { root.render(React.createElement(ComposerPlusSheet, { onPickFiles: vi.fn(), ...props })); });
        const row = () => document.querySelector('[data-testid="composer-plus-action-specialist-bar"]') as HTMLButtonElement | null;
        const open = () => act(async () => { (document.querySelector('[data-testid="composer-plus-button"]') as HTMLButtonElement).click(); });
        const onShowSpecialistBar = vi.fn();
        await render();
        await open();
        expect(row()).toBeNull();
        await render({ onShowSpecialistBar });
        await act(async () => { row()!.click(); });
        expect(onShowSpecialistBar).toHaveBeenCalledTimes(1);
    });
});
