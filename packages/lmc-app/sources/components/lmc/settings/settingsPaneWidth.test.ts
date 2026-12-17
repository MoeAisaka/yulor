import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View',
    Platform: { OS: 'web', select: (map: any) => map.web ?? map.default },
}));
vi.mock('react-native-unistyles', () => {
    const theme = { dark: false, colors: { surface: '#fff', divider: '#eee', text: '#111', textSecondary: '#666', groupped: { sectionTitle: '#666' } } };
    return {
        StyleSheet: { hairlineWidth: 1, create: (styles: any) => (typeof styles === 'function' ? styles(theme, {}) : styles) },
        useUnistyles: () => ({ theme }),
    };
});
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/layout', () => ({ layout: { maxWidth: 800 } }));

import { ItemGroup } from '@/components/ItemGroup';
import { DetailSummary } from '../DetailSummary';
import { FlatSettingsContext, PaneFillContext, PaneInsetContext, useDialogInset } from './flatSettings';

const flat = (style: any) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

function render(element: React.ReactElement, fill: boolean, inset = 20) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tree: any;
    act(() => {
        tree = create(
            React.createElement(FlatSettingsContext.Provider, { value: true },
                React.createElement(PaneFillContext.Provider, { value: fill },
                    React.createElement(PaneInsetContext.Provider, { value: inset }, element))),
        );
    });
    vi.unstubAllGlobals();
    return tree;
}

/** Everything drawn inside the settings window: its sections, and the pages they open in place. */
const SETTINGS_SURFACES = [
    'app/(app)/settings/general.tsx',
    'app/(app)/settings/appearance.tsx',
    'app/(app)/settings/conversation.tsx',
    'app/(app)/settings/agents.tsx',
    'app/(app)/settings/account.tsx',
    'app/(app)/machine/[id].tsx',
    'app/(app)/changelog.tsx',
    'components/lmc/settings/LmcSettingsDialog.tsx',
    'components/lmc/settings/AboutPane.tsx',
    'components/lmc/settings/AiPersonalizationPane.tsx',
    'components/lmc/settings/DevicesUpgradePane.tsx',
    'components/lmc/settings/MarketplacePane.tsx',
    'components/lmc/settings/ProfileSection.tsx',
    'components/lmc/settings/settingsPrimitives.tsx',
    'components/lmc/cluster/ClusterOverviewCard.tsx',
    'components/lmc/YulorTierCard.tsx',
    'components/lmc/DetailSummary.tsx',
    'components/lmc/MembersDialog.tsx',
    'components/lmc/MemberDetailView.tsx',
    'components/lmc/MemberGovernanceEditor.tsx',
    'components/lmc/LanSshGuideDialog.tsx',
    'components/lmc/ResourceSharingDialog.tsx',
    'components/lmc/OnboardingWorkbench.tsx',
    'components/lmc/dingtalk/DingtalkAdminPanel.tsx',
    'components/lmc/dingtalk/DingtalkBotSection.tsx',
    'components/lmc/oidc/OidcAdminPanel.tsx',
];

/** Wide enough to be a column rather than a chip, a field or a label. */
const COLUMN_WIDTH = 480;

/** Column-sized style caps that apply inside Settings; `fill ? '100%' : cap` is lifted there. */
function columnCaps(source: string): string[] {
    return [...source.matchAll(/maxWidth:\s*([^,}\n]+)/g)]
        .map((match) => match[1].trim())
        .filter((value) => !/^fill \? '100%' :/.test(value))
        .filter((value) => /layout\.\w*axWidth/.test(value) || Number(value) >= COLUMN_WIDTH);
}

const read = (file: string) => readFileSync(resolve(__dirname, '../../..', file), 'utf8');

describe('settings pane width', () => {
    it('lets ItemGroup fill the pane, and caps it everywhere else', () => {
        const container = (fill: boolean, inset?: number) => {
            const tree = render(React.createElement(ItemGroup, { title: 'Group', children: 'row' }), fill, inset);
            const [, box, , content] = tree.root.findAllByType('View').map((n: any) => flat(n.props.style));
            act(() => tree.unmount());
            return { box, content };
        };
        // Has to be '100%': undefined would leave the stylesheet's 800px in force.
        expect(container(true).box).toMatchObject({ width: '100%', maxWidth: '100%', paddingHorizontal: 0 });
        expect(container(false).box).toMatchObject({ width: '100%', maxWidth: 800 });
        expect(container(true, 20).content).toMatchObject({ marginHorizontal: 20, borderRadius: 14 });
        expect(container(true, 16).content).toMatchObject({ marginHorizontal: 16, borderRadius: 14 });
    });

    it('gives the detail header the same edges as the cards under it', () => {
        const summary = (fill: boolean, inset: number) => {
            const tree = render(React.createElement(DetailSummary, { title: 'Host', icon: null, status: 'Online', statusColor: '#0a0' }), fill, inset);
            const style = flat(tree.root.findByProps({ testID: 'detail-summary' }).props.style);
            act(() => tree.unmount());
            return style;
        };
        expect(summary(true, 16)).toMatchObject({ maxWidth: '100%', paddingHorizontal: 16 });
        expect(summary(false, 16)).toMatchObject({ maxWidth: 800, paddingHorizontal: 20 });
    });

    it('insets an embedded dialog body with the pane, and a standalone one with its own title', () => {
        const Probe = () => React.createElement('Probe', { inset: useDialogInset() });
        const inset = (fill: boolean, pane: number) => {
            const tree = render(React.createElement(Probe), fill, pane);
            const value = tree.root.findByType('Probe').props.inset;
            act(() => tree.unmount());
            return value;
        };
        expect(inset(true, 20)).toBe(20);
        expect(inset(true, 16)).toBe(16);
        expect(inset(false, 16)).toBe(20);
    });

    it('recognises a column cap, so the scan below cannot pass by matching nothing', () => {
        expect(columnCaps("{ width: '100%', maxWidth: 720, alignSelf: 'center' }")).toEqual(['720']);
        expect(columnCaps('{ maxWidth: layout.maxWidth }')).toEqual(['layout.maxWidth']);
        expect(columnCaps("{ maxWidth: fill ? '100%' : 760, gap: 14 }")).toEqual([]);
        expect(columnCaps("{ maxWidth: 280 } { maxWidth: '100%' }")).toEqual([]);
    });

    it.each(SETTINGS_SURFACES)('%s sets no column width of its own', (file) => {
        const allowed: Record<string, string[]> = {
            // The setup guide's own modal, used only where there is no settings window to open it in.
            'components/lmc/settings/DevicesUpgradePane.tsx': ['820'],
            // Lifted at the call site with `fill && { maxWidth: '100%' }`, asserted below.
            'app/(app)/changelog.tsx': ['layout.maxWidth'],
        };
        expect(columnCaps(read(file))).toEqual(allowed[file] ?? []);
    });

    it('lifts the changelog cap inside Settings', () => {
        expect(read('app/(app)/changelog.tsx')).toContain("fill && { maxWidth: '100%', paddingHorizontal: inset }");
    });

    it('takes side margins from the shared inset in every embedded page', () => {
        for (const file of ['MembersDialog', 'MemberDetailView', 'LanSshGuideDialog', 'ResourceSharingDialog', 'AgyStorageMaintenanceDialog']) {
            const source = read(`components/lmc/${file}.tsx`);
            expect(source, file).toContain('useDialogInset()');
            const bodies = [...source.matchAll(/<ScrollView\b[^>]*?uiStableGutter[^>]*?contentContainerStyle=\{\{([^}]*)\}\}/g)].map((match) => match[1]);
            expect(bodies.length, file).toBeGreaterThan(0);
            for (const body of bodies) expect(body, file).toContain('paddingHorizontal: inset');
        }
        expect(read('components/lmc/cluster/ClusterOverviewCard.tsx')).toContain('marginHorizontal: inset');
        // Failure banners stand directly in the pane, so they line up with the cards they replace.
        expect(read('components/lmc/settings/AiPersonalizationPane.tsx')).toMatch(/testID="ai-personalization-error" style=\{\{ paddingHorizontal: inset,/);
        for (const file of ['dingtalk/DingtalkAdminPanel', 'oidc/OidcAdminPanel']) {
            expect(read(`components/lmc/${file}.tsx`), file).toMatch(/<View style=\{\{ paddingHorizontal: inset, paddingTop: 12 \}\}>\s*<SettingsBanner/);
        }
    });
});
