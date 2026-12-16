import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    acknowledged: {} as Record<string, string>,
    applyLocalSettings: vi.fn(),
    dark: false,
}));
const theme = vi.hoisted(() => () => ({
    dark: mocks.dark,
    colors: { surface: mocks.dark ? '#1C1C1E' : '#FFFFFF', text: '#111827', textSecondary: '#5B6472', textLink: '#0060F0' },
}));

vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (o: any) => o.web ?? o.default }, View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => fn(theme()) },
    useUnistyles: () => ({ theme: theme() }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string, params?: any) => (params ? `${key}:${JSON.stringify(params)}` : key) }));
vi.mock('@/sync/storage', () => ({
    useLocalSetting: () => mocks.acknowledged,
    storage: { getState: () => ({ localSettings: { acknowledgedCliVersions: mocks.acknowledged }, applyLocalSettings: mocks.applyLocalSettings }) },
}));
vi.mock('@/utils/versionUtils', () => ({ MINIMUM_CLI_VERSION: '2.0.0', isVersionSupported: (v: string, min: string) => v >= min }));

import { CliOutdatedNotice, SessionTopBannerSlot, rankTopNotices, useCliOutdated, type SessionTopNotice } from './SessionTopBannerSlot';
import { useReportTopNotice } from './topNoticeReport';

const host = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string')[0];
const shown = (tree: any, key: string) => host(tree, `session-top-notice-${key}`)?.props.style.display !== 'none';

const unmounted = vi.fn();
function SelfHiding({ visible }: { visible: boolean }) {
    useReportTopNotice(visible);
    React.useEffect(() => unmounted, []);
    return visible ? React.createElement('View', { testID: 'self-hiding' }) : null;
}

const notices = (authVisible: boolean): SessionTopNotice[] => [
    { key: 'live-preview', visible: true, node: 'preview' },
    { key: 'engine-auth', node: React.createElement(SelfHiding, { visible: authVisible }) },
    { key: 'cli-outdated', visible: true, node: 'cli' },
    { key: 'worktree', visible: false, node: 'worktree' },
];
const slot = (authVisible: boolean) => React.createElement(SessionTopBannerSlot, { centered: true, notices: notices(authVisible) });

describe('SessionTopBannerSlot', () => {
    it('ranks by urgency, not by the order callers list them', () => {
        expect(rankTopNotices([{ key: 'cluster' }, { key: 'plan', visible: true }, { key: 'browser-handoff', visible: true }, { key: 'diagnostic' }], { cluster: true, diagnostic: true }))
            .toEqual(['diagnostic', 'browser-handoff', 'plan', 'cluster']);
    });

    it('shows one notice at a time and keeps the rest behind a counter', async () => {
        let tree: any;
        await act(async () => { tree = create(slot(false)); });
        expect(shown(tree, 'cli-outdated')).toBe(true);
        expect(shown(tree, 'live-preview')).toBe(false);
        expect(host(tree, 'session-top-notice-worktree')).toBeUndefined();

        // A self-hiding banner that gains content takes the slot without being remounted.
        await act(async () => { tree.update(slot(true)); });
        expect(shown(tree, 'engine-auth')).toBe(true);
        expect(shown(tree, 'cli-outdated')).toBe(false);
        expect(unmounted).not.toHaveBeenCalled();

        const more = () => host(tree, 'session-top-notice-more');
        expect(more().props.accessibilityLabel).toContain('"count":2');
        await act(async () => { more().props.onPress(); });
        expect(['engine-auth', 'cli-outdated', 'live-preview'].every((key) => shown(tree, key))).toBe(true);
        await act(async () => { more().props.onPress(); });
        expect(shown(tree, 'live-preview')).toBe(false);

        await act(async () => { tree.update(slot(false)); });
        expect(shown(tree, 'cli-outdated')).toBe(true);
        await act(async () => tree.unmount());
    });

    it('has no counter when only one notice is live', async () => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(SessionTopBannerSlot, { centered: false, notices: [{ key: 'plan', visible: true, node: 'plan' }] })); });
        expect(host(tree, 'session-top-notice-more')).toBeUndefined();
        await act(async () => tree.unmount());
    });
});

describe('outdated CLI notice', () => {
    it('uses the warning tone of each theme instead of a fixed light yellow', async () => {
        for (const [dark, ink] of [[false, '#B45309'], [true, '#FBBF24']] as const) {
            mocks.dark = dark;
            let tree: any;
            await act(async () => { tree = create(React.createElement(CliOutdatedNotice, { onDismiss: vi.fn() })); });
            expect(tree.root.findAll((n: any) => n.type === 'Ionicons').map((n: any) => n.props.color)).toEqual([ink, ink]);
            await act(async () => tree.unmount());
        }
        mocks.dark = false;
    });

    it('stays quiet once acknowledged for that machine and version', async () => {
        let result: any;
        const Probe = ({ metadata }: any) => { result = useCliOutdated(metadata); return null; };
        const render = async (metadata: any) => { await act(async () => { create(React.createElement(Probe, { metadata })); }); return result; };
        expect((await render({ machineId: 'm-1', version: '1.0.0' })).outdated).toBe(true);
        result.dismiss();
        expect(mocks.applyLocalSettings).toHaveBeenCalledWith({ acknowledgedCliVersions: { 'm-1': '1.0.0' } });
        mocks.acknowledged = { 'm-1': '1.0.0' };
        expect((await render({ machineId: 'm-1', version: '1.0.0' })).outdated).toBe(false);
        expect((await render({ machineId: 'm-1', version: '2.1.0' })).outdated).toBe(false);
        expect((await render(null)).outdated).toBe(false);
    });
});
