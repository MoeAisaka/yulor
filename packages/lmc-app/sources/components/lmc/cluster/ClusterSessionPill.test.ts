import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: new Proxy({}, { get: () => '#888' }) } }),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('@/utils/lmc/v290Copy', () => ({
    getV290Copy: () => ({ session: { node: (n: string) => `Running on ${n}`, rebalancedFrom: (f: string) => `moved from ${f}`, rebalanced: 'moved' } }),
}));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({ machineDisplayName: (m: { name: string }) => m.name }));
vi.mock('@/sync/storage', () => ({
    useAllMachines: () => [{ id: 'node-a', name: 'Node A' }, { id: 'node-b', name: 'Node B' }],
    useSharedMachines: () => [],
}));
const account = vi.hoisted(() => ({ current: { loaded: true, accountId: 'acc' as string | null, isAdmin: false, isCoAdmin: false } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => account.current }));

import { TopNoticeReportContext } from '@/components/lmc/topNoticeReport';
import { ClusterSessionPill } from './ClusterSessionPill';
import { canViewFullTechnicalDetails, canViewOperationalDetails } from '@/utils/lmc/technicalViewer';

const metadata = {
    clusterManaged: true,
    machineId: 'node-a',
    host: 'node-a',
    clusterRebalancedAt: Date.now() - 1000,
    clusterRebalancedFrom: 'node-b',
} as any;

async function mount(role: { isAdmin?: boolean; isCoAdmin?: boolean; accountId?: string | null; loaded?: boolean }) {
    account.current = { loaded: role.loaded ?? true, accountId: role.accountId === undefined ? 'acc' : role.accountId, isAdmin: !!role.isAdmin, isCoAdmin: !!role.isCoAdmin };
    const reports: boolean[] = [];
    let tree: any;
    await act(async () => {
        tree = create(React.createElement(
            TopNoticeReportContext.Provider,
            { value: (visible: boolean) => { reports.push(visible); } },
            React.createElement(ClusterSessionPill, { metadata }),
        ));
    });
    const pills = tree.root.findAll((n: any) => n.props?.testID === 'session-cluster-pill');
    const text = pills.length ? pills[0].findAllByType('Text').map((n: any) => n.children.join('')).join(' | ') : '';
    await act(async () => tree.unmount());
    return { visible: pills.length > 0, text, reports };
}

describe('ClusterSessionPill visibility by role', () => {
    it.each([
        ['admin', { isAdmin: true }],
        ['co_admin', { isCoAdmin: true }],
        ['single-account owner', { accountId: null }],
    ])('shows the node and move note to %s', async (_name, role) => {
        const r = await mount(role);
        expect(r.visible).toBe(true);
        expect(r.text).toBe('Running on Node A | moved from Node B');
        expect(r.reports[0]).toBe(true);
    });

    it.each([
        ['member', {}],
        ['member while the account is still loading', { loaded: false, isAdmin: false }],
    ])('renders nothing for a %s and reports no top notice', async (_name, role) => {
        const r = await mount(role);
        expect(r.visible).toBe(false);
        expect(r.text).toBe('');
        expect(r.reports.every(v => v === false)).toBe(true);
    });
});

describe('technical viewer roles', () => {
    const base = { loaded: true, accountId: 'acc', isAdmin: false, isCoAdmin: false };
    it('gives full session metadata to admins and single-account owners only', () => {
        expect(canViewFullTechnicalDetails({ ...base, isAdmin: true })).toBe(true);
        expect(canViewFullTechnicalDetails({ ...base, accountId: null })).toBe(true);
        expect(canViewFullTechnicalDetails({ ...base, isCoAdmin: true })).toBe(false);
        expect(canViewFullTechnicalDetails(base)).toBe(false);
        expect(canViewFullTechnicalDetails({ ...base, loaded: false, isAdmin: true })).toBe(false);
    });
    it('gives operational detail to admins and co-admins', () => {
        expect(canViewOperationalDetails({ ...base, isCoAdmin: true })).toBe(true);
        expect(canViewOperationalDetails({ ...base, isAdmin: true })).toBe(true);
        expect(canViewOperationalDetails(base)).toBe(false);
    });
});
