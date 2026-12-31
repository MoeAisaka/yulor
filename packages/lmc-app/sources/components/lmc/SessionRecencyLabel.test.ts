import * as React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error the package ships without types
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'View' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111111', textSecondary: '#555555' } } }) }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brand: '#0000FF', onBrand: '#FFFFFF', brandInk: '#0000FF', subtle: '#EEEEEE', rowSelected: '#DDDDDD', tertiary: '#777777', placeholder: '#777777' }) }));

import { DEFAULT_SHELL_SKIN_TOKENS, resolveShellSkin, shellSkinContrast } from '@/utils/lmc/shellSkin';
import { MainShellSkinContext } from './shellSkinContext';
import { SessionRecencyLabel } from './SessionRecencyLabel';

// Every checked pair passes here, and the quiet ink of the list is the very colour a selected row stands on.
const light = { ...DEFAULT_SHELL_SKIN_TOKENS.light, sidebarBg: '#FFFFFF', canvasBg: '#FFFFFF', canvasTextMuted: '#333333', sidebarActiveBg: '#333333', sidebarActiveText: '#FFFFFF' };
const skin = resolveShellSkin({ light, dark: DEFAULT_SHELL_SKIN_TOKENS.dark }, 'light')!;
const inks = (bucket: any, selected: boolean, worn: typeof skin | null = skin) => {
    let tree: any;
    act(() => { tree = create(React.createElement(MainShellSkinContext.Provider, { value: worn }, React.createElement(SessionRecencyLabel, { bucket, selected, trailingDot: true }))); });
    return ['word', 'dot'].map((part) => tree.root.findByProps({ testID: `session-row-recency-${part}` }).props.style.color);
};

it.each(['today', 'yesterday', 'twoDaysAgo'])('reads "%s" and its dot on a selected row, and on the list’s own ground otherwise', (bucket) => {
    expect(skin).not.toBeNull();
    for (const ink of inks(bucket, true)) expect(shellSkinContrast(ink, light.sidebarActiveBg)).toBeGreaterThanOrEqual(4.5);
    for (const ink of inks(bucket, false)) expect(shellSkinContrast(ink, light.sidebarBg)).toBeGreaterThanOrEqual(4.5);
});

it('keeps the stock colours without a skin', () => {
    expect(inks('today', true, null)).toEqual(['#0000FF', '#777777']);
    expect(inks('yesterday', true, null)).toEqual(['#555555', '#777777']);
});

it('is told by the row, in both places it stands, whether the row is selected', () => {
    const row = readFileSync(resolve(__dirname, 'DeviceEngineSessionList.tsx'), 'utf8');
    expect(row.match(/<SessionRecencyLabel /g)).toHaveLength(2);
    expect(row.match(/<SessionRecencyLabel bucket=\{recency\} selected=\{selected\}/g)).toHaveLength(2);
});
