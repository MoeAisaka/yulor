import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/lmc/settings/settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge',
    SettingsButton: 'SettingsButton',
    useSettingsTokens: () => ({ theme: { colors: new Proxy({}, { get: () => '#888' }) }, tones: { danger: { fg: '#d00' } } }),
}));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', getDateLocale: () => 'en-US', t: (k: string) => k }));
const confirm = vi.hoisted(() => vi.fn());
vi.mock('@/modal', () => ({ Modal: { confirm } }));
const api = vi.hoisted(() => ({ oidcAdminUnbind: vi.fn(), oidcBindings: vi.fn() }));
vi.mock('@/sync/apiOidc', async () => {
    const copy = await import('@/utils/lmc/oidcCopy');
    return { ...api, currentOidcCopy: () => copy.getOidcCopy('en') };
});

import { MemberOidcControls, useOidcBindings } from './MemberOidcControls';

const row = (accountId: string) => ({
    accountId, issuer: 'https://idp.example.com', subject: 'sub-1', preferredUsername: 'jdoe', displayName: 'J Doe',
    boundAt: '2026-01-01T00:00:00.000Z', boundById: accountId, lastLoginAt: null,
});
const find = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');

beforeEach(() => {
    confirm.mockReset().mockResolvedValue(true);
    api.oidcAdminUnbind.mockReset().mockResolvedValue({ accountId: 'a1', bound: false });
    api.oidcBindings.mockReset();
});

describe('MemberOidcControls', () => {
    it('shows a not-linked badge with no unlink action', async () => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(MemberOidcControls, { accountId: 'a1', binding: null, onChanged: vi.fn() })); });
        expect(JSON.stringify(tree.toJSON())).toContain('Not linked');
        expect(find(tree, 'member-oidc-unlink-a1')).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    it('shows the linked identity and unlinks only after confirmation', async () => {
        const onChanged = vi.fn();
        let tree: any;
        await act(async () => { tree = create(React.createElement(MemberOidcControls, { accountId: 'a1', binding: row('a1'), onChanged })); });
        expect(JSON.stringify(tree.toJSON())).toContain('Linked · jdoe');
        confirm.mockResolvedValueOnce(false);
        await act(async () => { await find(tree, 'member-oidc-unlink-a1')[0].props.onPress(); });
        expect(api.oidcAdminUnbind).not.toHaveBeenCalled();
        await act(async () => { await find(tree, 'member-oidc-unlink-a1')[0].props.onPress(); });
        expect(api.oidcAdminUnbind).toHaveBeenCalledWith('a1');
        expect(onChanged).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('surfaces a failed unlink and does not refresh', async () => {
        api.oidcAdminUnbind.mockRejectedValue(new Error('Only an administrator can unlink this account.'));
        const onChanged = vi.fn();
        let tree: any;
        await act(async () => { tree = create(React.createElement(MemberOidcControls, { accountId: 'a1', binding: row('a1'), onChanged })); });
        await act(async () => { await find(tree, 'member-oidc-unlink-a1')[0].props.onPress(); });
        expect(onChanged).not.toHaveBeenCalled();
        expect(JSON.stringify(tree.toJSON())).toContain('Only an administrator');
        await act(async () => tree.unmount());
    });
});

describe('useOidcBindings', () => {
    function Probe({ enabled, out }: { enabled: boolean; out: { rows: unknown } }) {
        out.rows = useOidcBindings(enabled).rows;
        return null;
    }

    it('stays unrequested while the feature is off and indexes rows by account when on', async () => {
        const out: { rows: unknown } = { rows: undefined };
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe, { enabled: false, out })); });
        expect(api.oidcBindings).not.toHaveBeenCalled();
        expect(out.rows).toBeNull();
        api.oidcBindings.mockResolvedValue({ bindings: [row('a1'), row('a2')] });
        await act(async () => { tree.update(React.createElement(Probe, { enabled: true, out })); });
        expect(Object.keys(out.rows as object)).toEqual(['a1', 'a2']);
        await act(async () => tree.unmount());
    });
});
