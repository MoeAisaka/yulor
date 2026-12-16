import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({ View: 'View', TextInput: 'TextInput' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/ItemGroup', () => ({ ItemGroup: 'ItemGroup' }));
vi.mock('@/components/ItemList', () => ({ ItemList: 'ItemList' }));
vi.mock('@/components/Item', async () => {
    const R = await import('react');
    return { Item: (p: any) => R.createElement('Item', { title: p.title }, p.rightElement) };
});
vi.mock('@/components/lmc/settings/settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge',
    SettingsBanner: 'SettingsBanner',
    SettingsButton: 'SettingsButton',
    SettingsCard: 'SettingsCard',
    SettingsRowIcon: 'SettingsRowIcon',
    SettingsSegmentedControl: 'SettingsSegmentedControl',
    useSettingsTokens: () => ({
        borderStrong: '#999', inputBg: '#fff', radius: { control: 8 },
        theme: { colors: new Proxy({}, { get: () => '#888' }) },
    }),
}));
vi.mock('@/sync/adminSharingOverview', () => ({ invalidateAdminSharingOverview: vi.fn() }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', t: (k: string) => k }));

const api = vi.hoisted(() => ({
    oidcConfigGet: vi.fn(),
    oidcConfigPut: vi.fn(),
    oidcConfigTest: vi.fn(),
}));
vi.mock('@/sync/apiOidc', async () => {
    const copy = await import('@/utils/lmc/oidcCopy');
    return { ...api, currentOidcCopy: () => copy.getOidcCopy('en') };
});

import { OidcAdminPanel } from './OidcAdminPanel';

function config(over: Record<string, unknown> = {}) {
    return {
        enabled: false, enabledSource: 'default', active: false,
        displayName: 'SSO', displayNameSource: 'default',
        issuer: null, issuerSource: null, clientId: null, clientIdSource: null,
        clientSecret: { configured: false, source: null, updatedAt: null },
        scopes: 'openid', scopesSource: 'default',
        tokenAuthMethod: 'client_secret_post', tokenAuthMethodSource: 'default',
        authorizationEndpoint: null, authorizationEndpointSource: null,
        tokenEndpoint: null, tokenEndpointSource: null,
        jwksUri: null, jwksUriSource: null,
        userinfoEndpoint: null, userinfoEndpointSource: null,
        endSessionEndpoint: null, endSessionEndpointSource: null,
        postLogoutRedirectUri: null, postLogoutRedirectUriSource: null,
        usernameClaim: 'preferred_username', displayNameClaim: 'name',
        dingtalkUserIdClaim: null, dingtalkUnionIdClaim: null,
        allowPasswordLogin: true, autoProvisionPending: false, multiAccountEnabled: true, updatedAt: null,
        ...over,
    };
}
const view = (over: Record<string, unknown> = {}) => ({ config: config(over), callbackUrl: 'https://yulor.example.com/v1/lmc/auth/oidc/callback' });

const find = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
const one = (tree: any, testID: string) => {
    const hits = find(tree, testID);
    if (hits.length !== 1) throw new Error(`${testID}: ${hits.length} matches`);
    return hits[0];
};
const typeInto = (tree: any, testID: string, text: string) => act(async () => { one(tree, testID).props.onChangeText(text); });
const press = (tree: any, testID: string) => act(async () => { await one(tree, testID).props.onPress(); });

async function mount() {
    let tree: any;
    await act(async () => { tree = create(React.createElement(OidcAdminPanel)); });
    return tree;
}

beforeEach(() => {
    api.oidcConfigGet.mockReset().mockResolvedValue(view());
    api.oidcConfigPut.mockReset().mockImplementation(async () => view());
    api.oidcConfigTest.mockReset();
});

describe('OidcAdminPanel', () => {
    it('renders the connection form, the callback URL and the write-only secret field', async () => {
        const tree = await mount();
        expect(one(tree, 'oidc-admin-issuer').props.placeholder).toContain('https://');
        expect(one(tree, 'oidc-admin-clientId')).toBeTruthy();
        const secret = one(tree, 'oidc-admin-client-secret');
        expect(secret.props.secureTextEntry).toBe(true);
        expect(secret.props.value).toBe('');
        expect(find(tree, 'oidc-admin-test')).toHaveLength(1);
        const dump = JSON.stringify(tree.toJSON());
        expect(dump).toContain('https://yulor.example.com/v1/lmc/auth/oidc/callback');
        await act(async () => tree.unmount());
    });

    it('collapses advanced endpoint and claim fields until asked', async () => {
        const tree = await mount();
        expect(find(tree, 'oidc-admin-advanced')).toHaveLength(0);
        await press(tree, 'oidc-admin-advanced-toggle');
        expect(find(tree, 'oidc-admin-advanced')).toHaveLength(1);
        for (const id of ['tokenEndpoint', 'jwksUri', 'endSessionEndpoint', 'usernameClaim', 'dingtalkUserIdClaim', 'dingtalkUnionIdClaim']) {
            expect(find(tree, `oidc-admin-${id}`)).toHaveLength(1);
        }
        await act(async () => tree.unmount());
    });

    it('saves trimmed values, sends the secret only when typed, and clears it afterwards', async () => {
        const tree = await mount();
        await typeInto(tree, 'oidc-admin-issuer', ' https://idp.example.com/realms/main ');
        await typeInto(tree, 'oidc-admin-clientId', 'yulor');
        await typeInto(tree, 'oidc-admin-client-secret', 'a-long-client-secret');
        await press(tree, 'oidc-admin-save');
        expect(api.oidcConfigPut).toHaveBeenCalledTimes(1);
        const patch = api.oidcConfigPut.mock.calls[0][0];
        expect(patch).toMatchObject({ issuer: 'https://idp.example.com/realms/main', clientId: 'yulor', clientSecret: 'a-long-client-secret', tokenEndpoint: null });
        expect(one(tree, 'oidc-admin-client-secret').props.value).toBe('');

        await typeInto(tree, 'oidc-admin-clientId', 'yulor-2');
        await press(tree, 'oidc-admin-save');
        expect('clientSecret' in api.oidcConfigPut.mock.calls[1][0]).toBe(false);
        await act(async () => tree.unmount());
    });

    it('rejects an invalid URL locally, opens advanced settings and does not call the server', async () => {
        const tree = await mount();
        await typeInto(tree, 'oidc-admin-issuer', 'https://idp.example.com');
        await press(tree, 'oidc-admin-advanced-toggle');
        await typeInto(tree, 'oidc-admin-tokenEndpoint', 'ftp://idp.example.com/token');
        await press(tree, 'oidc-admin-advanced-toggle'); // collapse again
        await press(tree, 'oidc-admin-save');
        expect(api.oidcConfigPut).not.toHaveBeenCalled();
        expect(find(tree, 'oidc-admin-advanced')).toHaveLength(1);
        expect(JSON.stringify(tree.toJSON())).toContain('Token endpoint is not valid.');
        await act(async () => tree.unmount());
    });

    it('does not wipe unsaved form edits when a switch saves on its own', async () => {
        const tree = await mount();
        await typeInto(tree, 'oidc-admin-issuer', 'https://idp.example.com');
        await act(async () => { one(tree, 'oidc-admin-allow-password').props.onValueChange(false); });
        expect(api.oidcConfigPut).toHaveBeenCalledWith({ allowPasswordLogin: false });
        expect(one(tree, 'oidc-admin-issuer').props.value).toBe('https://idp.example.com');
        await act(async () => tree.unmount());
    });

    it('saves pending edits first, then shows the discovery result', async () => {
        api.oidcConfigTest.mockResolvedValue({
            ok: true, issuer: 'https://idp.example.com', authorizationEndpoint: 'https://idp.example.com/auth',
            tokenEndpoint: 'https://idp.example.com/token', jwksUri: 'https://idp.example.com/jwks',
            userinfoEndpoint: null, endSessionEndpoint: null, keyCount: 2,
        });
        const tree = await mount();
        await typeInto(tree, 'oidc-admin-issuer', 'https://idp.example.com');
        await press(tree, 'oidc-admin-test');
        expect(api.oidcConfigPut).toHaveBeenCalledTimes(1);
        expect(api.oidcConfigTest).toHaveBeenCalledTimes(1);
        expect(api.oidcConfigPut.mock.invocationCallOrder[0]).toBeLessThan(api.oidcConfigTest.mock.invocationCallOrder[0]);
        expect(find(tree, 'oidc-admin-test-result')).toHaveLength(1);
        expect(JSON.stringify(tree.toJSON())).toContain('2 signing keys found');
        await act(async () => tree.unmount());
    });

    it('tests the saved settings directly when nothing changed, and shows a failure inline', async () => {
        api.oidcConfigTest.mockRejectedValue(new Error('Discovery document unreachable'));
        const tree = await mount();
        await press(tree, 'oidc-admin-test');
        expect(api.oidcConfigPut).not.toHaveBeenCalled();
        expect(find(tree, 'oidc-admin-test-result')).toHaveLength(0);
        expect(JSON.stringify(tree.toJSON())).toContain('Discovery document unreachable');
        await act(async () => tree.unmount());
    });

    it('does not test when the pending edits fail to save', async () => {
        api.oidcConfigPut.mockRejectedValue(new Error('Some single sign-on settings are invalid.'));
        const tree = await mount();
        await typeInto(tree, 'oidc-admin-issuer', 'https://idp.example.com');
        await press(tree, 'oidc-admin-test');
        expect(api.oidcConfigTest).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
    });

    it('warns when multi-account mode is off', async () => {
        api.oidcConfigGet.mockResolvedValue(view({ multiAccountEnabled: false }));
        const tree = await mount();
        expect(JSON.stringify(tree.toJSON())).toContain('multi-account mode');
        await act(async () => tree.unmount());
    });
});
