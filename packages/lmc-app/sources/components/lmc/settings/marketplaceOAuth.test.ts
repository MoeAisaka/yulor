import { describe, expect, it, vi } from 'vitest';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';

const { accountRequest } = vi.hoisted(() => ({ accountRequest: vi.fn(async (..._args: unknown[]) => ({})) }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));

import { completeMarketplaceItemOAuth, disconnectMarketplaceItemOAuth, fetchMarketplaceItemOAuthStatus, startMarketplaceItemOAuth } from '@/sync/apiMarketplace';
import { buildOAuthConfig, createOAuthDraft, describeOAuth } from './marketplaceOAuth';
import { buildEditPatch, createEditDraft, describeVersionChanges } from './marketplaceVersions';

const status = (patch: object) => ({ supported: true, mode: 'auto', status: 'disconnected', connected: false, hasRefreshToken: false, ...patch });
const item = (patch: object = {}) => ({ id: 'a', kind: 'mcp', scope: 'personal', name: 'A', nameEn: 'A', description: '', descriptionEn: '', fields: [], mcp: { serverName: 'a', transport: 'http', url: 'https://mcp.example.com', fields: [] }, ...patch }) as unknown as MarketplaceItemView;

describe('OAuth requests', () => {
    it('use the item routes, and keep cookies for the callback', async () => {
        const last = () => accountRequest.mock.calls.at(-1) as [string, any];
        await fetchMarketplaceItemOAuthStatus('a b');
        expect(last()[0]).toBe('/v1/lmc/marketplace/items/a%20b/oauth/status');
        await startMarketplaceItemOAuth('a', { clientId: 'c' });
        expect(last()[0]).toBe('/v1/lmc/marketplace/items/a/oauth/start');
        expect(last()[1]).toMatchObject({ method: 'POST', credentials: 'same-origin', body: JSON.stringify({ clientId: 'c' }) });
        await completeMarketplaceItemOAuth('a', ' http://127.0.0.1:41939/yulor/oauth/callback?code=1&state=2 ');
        expect(last()[0]).toBe('/v1/lmc/marketplace/items/a/oauth/complete');
        expect(last()[1]).toMatchObject({ method: 'POST', credentials: 'same-origin', body: JSON.stringify({ callbackUrl: 'http://127.0.0.1:41939/yulor/oauth/callback?code=1&state=2' }) });
        await disconnectMarketplaceItemOAuth('a');
        expect(last()).toEqual(['/v1/lmc/marketplace/items/a/oauth', { method: 'DELETE' }]);
    });
});

describe('what the badge says', () => {
    const say = (over: object, probe?: string) => describeOAuth(item(over), probe, true);

    it('is silent for plain, local, non-remote and turned-off MCPs', () => {
        expect(say({})).toBeNull();
        expect(say({ oauthStatus: status({}) })).toBeNull();
        expect(say({ oauthStatus: status({ mode: 'none' }) })).toBeNull();
        expect(say({ scope: 'local', oauthStatus: status({ connected: true, status: 'connected' }) })).toBeNull();
        expect(say({ kind: 'skill', oauthStatus: status({ connected: true }) })).toBeNull();
        expect(say({ mcp: { serverName: 'a', transport: 'stdio', fields: [] } }, 'oauth_required')).toBeNull();
    });

    it('covers each state', () => {
        const label = (over: object, probe?: string) => [say(over, probe)?.label, say(over, probe)?.action, say(over, probe)?.canDisconnect];
        expect(label({}, 'oauth_required')).toEqual(['OAuth 待授权', 'connect', false]);
        expect(label({ oauthStatus: status({ mode: 'oauth2' }) })).toEqual(['OAuth 待授权', 'connect', false]);
        expect(label({ oauthStatus: status({ status: 'connected', connected: true }) })).toEqual(['OAuth 已连接', 'reconnect', true]);
        expect(label({ oauthStatus: status({ status: 'connected', connected: true }) }, 'oauth_required')).toEqual(['OAuth 需重新授权', 'reconnect', true]);
        expect(label({ oauthStatus: status({ status: 'expired' }) })).toEqual(['OAuth 已过期', 'reconnect', true]);
        expect(label({ oauthStatus: status({ status: 'error' }) })).toEqual(['OAuth 授权异常', 'reconnect', true]);
        expect(label({ oauthStatus: status({ urlMismatch: true }) })).toEqual(['地址已变更 · 需重新授权', 'reconnect', true]);
        expect(describeOAuth(item(), 'oauth_required', false)?.label).toBe('OAuth needed');
    });
});

describe('what the form saves', () => {
    const draft = (patch: object = {}) => ({ ...createOAuthDraft(), ...patch });

    it('sends nothing for the default, so older servers keep working', () => {
        expect(buildOAuthConfig(draft())).toBeUndefined();
        expect(buildOAuthConfig(draft({ mode: 'none', clientId: 'left over' }))).toEqual({ mode: 'none' });
        expect(buildOAuthConfig(draft({ mode: 'oauth2' }))).toEqual({ mode: 'oauth2' });
        expect(buildOAuthConfig(draft({ scopes: ' read, write ', clientId: ' c ' }))).toEqual({ mode: 'auto', scopes: ['read', 'write'], clientId: 'c' });
    });

    it('edits without inventing changes', () => {
        for (const stored of [undefined, { mode: 'auto' }, { mode: 'oauth2', scopes: ['a'] }]) {
            const source = item({ mcp: { serverName: 'a', transport: 'http', url: 'https://mcp.example.com', fields: [], ...(stored ? { oauth: stored } : {}) } });
            expect(buildEditPatch(source, createEditDraft(source))).toEqual({});
        }
    });

    it('adds, changes and drops the settings, and never sends them for a local command', () => {
        const source = item();
        const edit = (from: MarketplaceItemView, oauth: object, more: object = {}) => buildEditPatch(from, { ...createEditDraft(from), oauth: { ...createEditDraft(from).oauth, ...oauth }, ...more }).mcp;
        expect(edit(source, { mode: 'oauth2' })?.oauth).toEqual({ mode: 'oauth2' });
        const declared = item({ mcp: { serverName: 'a', transport: 'http', url: 'https://mcp.example.com', fields: [], oauth: { mode: 'oauth2' } } });
        expect(edit(declared, { mode: 'auto' })).toBeDefined();
        expect(edit(declared, { mode: 'auto' })?.oauth).toBeUndefined();
        expect(edit(declared, {}, { transport: 'stdio', command: 'run' })?.oauth).toBeUndefined();
        const older = { name: 'A', description: '', category: 'custom' as const, mcp: { serverName: 'a', transport: 'http' as const, fields: [] } };
        expect(describeVersionChanges(older, { ...older, mcp: { ...older.mcp, oauth: { mode: 'oauth2' } } }, false)).toEqual(['OAuth']);
    });
});
