import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';

const mocks = vi.hoisted(() => ({ start: vi.fn(), complete: vi.fn(), status: vi.fn(), disconnect: vi.fn(), confirm: vi.fn(), alert: vi.fn() }));
vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web' }, AppState: { addEventListener: () => ({ remove() {} }) }, Linking: { openURL: vi.fn() } }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { divider: '#eee', textSecondary: '#666' } } }) }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/components/ui/tokens', () => ({ uiFont: { caption: {} }, uiSpace: { sm: 8 }, uiTones: () => ({ success: {}, warning: {}, danger: {}, neutral: {} }) }));
vi.mock('@/modal', () => ({ Modal: { confirm: mocks.confirm, alert: mocks.alert } }));
vi.mock('@/sync/apiMarketplace', () => ({
    startMarketplaceItemOAuth: mocks.start,
    completeMarketplaceItemOAuth: mocks.complete,
    fetchMarketplaceItemOAuthStatus: mocks.status,
    disconnectMarketplaceItemOAuth: mocks.disconnect,
}));
vi.mock('./MarketplaceEditOverlay', () => ({ DialogButton: 'DialogButton', FieldInput: 'FieldInput', Notice: 'Notice' }));

import { McpOAuthSection, useMcpOAuth, type McpOAuthController } from './McpOAuth';

const h = React.createElement as any;
const item = (patch: object = {}) => ({
    id: 'mcp-a', kind: 'mcp', scope: 'personal', name: 'A', nameEn: 'A', audienceMatched: true, lockReason: null,
    mcp: { serverName: 'a', transport: 'http', fields: [] },
    oauthStatus: { supported: true, mode: 'oauth2', status: 'disconnected', connected: false, hasRefreshToken: false },
    ...patch,
}) as unknown as MarketplaceItemView;

describe('OAuth popup round trip', () => {
    const listeners = new Set<(event: any) => void>();
    const popup = () => ({ closed: false, close: vi.fn(), location: { href: '' } });
    let win: any;
    const handlers = { onConnected: vi.fn(), onDisconnected: vi.fn(), onNeedsAttention: vi.fn() };
    let controller: McpOAuthController;
    const mounted: any[] = [];
    const render = async (value = item(), probeStatus?: string) => {
        let tree: any;
        const Harness = () => {
            controller = useMcpOAuth({ zh: true, ...handlers });
            return h(McpOAuthSection, { item: value, probeStatus, oauth: controller, zh: true });
        };
        await act(async () => { tree = create(h(Harness)); });
        mounted.push(tree);
        return tree;
    };
    const get = (tree: any, id: string) => tree.root.findAll((node: any) => node.props.testID === id && typeof node.type === 'string')[0];
    const press = async (tree: any, id: string) => act(async () => { await get(tree, id).props.onPress(); });
    const post = async (origin: string, data: unknown) => act(async () => { for (const listener of listeners) listener({ origin, data }); });
    const done = (ok = true, extra: object = {}) => ({ type: 'yulor_mcp_oauth_complete', ok, itemId: 'mcp-a', ...extra });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        listeners.clear();
        for (const mock of [...Object.values(mocks), ...Object.values(handlers)]) mock.mockReset();
        win = {
            location: { origin: 'https://team.example.com' },
            open: vi.fn(),
            addEventListener: (_: string, listener: any) => listeners.add(listener),
            removeEventListener: (_: string, listener: any) => listeners.delete(listener),
        };
        vi.stubGlobal('window', win);
        mocks.start.mockResolvedValue({ itemId: 'mcp-a', authorizeUrl: 'https://auth.example.com/authorize?state=x' });
    });
    afterEach(async () => {
        await act(async () => { mounted.splice(0).forEach((tree) => tree.unmount()); });
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('opens the window before asking the server, then points it at the provider', async () => {
        const window = popup();
        const order: string[] = [];
        win.open.mockImplementation(() => { order.push('open'); return window; });
        mocks.start.mockImplementation(async () => { order.push('start'); return { authorizeUrl: 'https://auth.example.com/a' }; });
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        expect(order).toEqual(['open', 'start']);
        expect(window.location.href).toBe('https://auth.example.com/a');
        expect(get(tree, 'marketplace-oauth-connect').props.busy).toBe(true);
    });

    it('believes only its own origin and the expected message', async () => {
        win.open.mockReturnValue(popup());
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        await post('https://evil.example.com', done());
        await post('https://team.example.com', { type: 'other', ok: true, itemId: 'mcp-a' });
        await post('https://team.example.com', null);
        expect(handlers.onConnected).not.toHaveBeenCalled();
        await post('https://team.example.com', done());
        expect(handlers.onConnected.mock.calls).toEqual([['mcp-a']]);
        expect(get(tree, 'marketplace-oauth-connect').props.busy).toBe(false);
    });

    it('says why a refused authorization failed', async () => {
        win.open.mockReturnValue(popup());
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        await post('https://team.example.com', done(false, { errorCode: 'access_denied' }));
        expect(get(tree, 'marketplace-oauth-error').props.text).toContain('access_denied');
        expect(handlers.onConnected).not.toHaveBeenCalled();
    });

    it('stops listening when it goes away', async () => {
        const tree = await render();
        expect(listeners.size).toBe(1);
        await act(async () => tree.unmount());
        mounted.splice(0);
        expect(listeners.size).toBe(0);
    });

    it('asks the server when the window closes without a word', async () => {
        const window = popup();
        win.open.mockReturnValue(window);
        mocks.status.mockResolvedValue({ oauthStatus: { connected: true } });
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        window.closed = true;
        await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
        expect(mocks.status).toHaveBeenCalledWith('mcp-a');
        expect(handlers.onConnected).toHaveBeenCalledWith('mcp-a');
    });

    it('offers a second press when the browser blocks the window', async () => {
        win.open.mockReturnValue(null);
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        expect(handlers.onNeedsAttention).toHaveBeenCalledWith('mcp-a');
        const window = popup();
        win.open.mockReturnValue(window);
        await press(tree, 'marketplace-oauth-open');
        expect(win.open.mock.calls.at(-1)?.[0]).toBe('https://auth.example.com/authorize?state=x');
        // Without noopener, so the callback page can reach this window.
        expect(win.open.mock.calls.at(-1)?.[2]).not.toContain('noopener');
    });

    it('refuses an authorization address that is not a web page', async () => {
        const window = popup();
        win.open.mockReturnValue(window);
        mocks.start.mockResolvedValue({ authorizeUrl: 'javascript:alert(1)' });
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        expect(window.location.href).toBe('');
        expect(window.close).toHaveBeenCalled();
        expect(get(tree, 'marketplace-oauth-error')).toBeDefined();
    });

    it('collects a client when the provider cannot register one, and drops nothing on the way', async () => {
        const window = popup();
        win.open.mockReturnValue(window);
        mocks.start.mockRejectedValueOnce(Object.assign(new Error('no dcr'), { status: 400, code: 'oauth_client_id_required' }));
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        expect(window.close).toHaveBeenCalled();
        const field = (id: string) => get(tree, id);
        expect(field('marketplace-oauth-client-submit').props.disabled).toBe(true);
        await act(async () => { field('marketplace-oauth-client-id').props.onChangeText(' app-1 '); });
        await act(async () => { field('marketplace-oauth-client-secret').props.onChangeText('s3cret'); });
        await act(async () => { field('marketplace-oauth-client-scopes').props.onChangeText('read, write'); });
        await press(tree, 'marketplace-oauth-client-submit');
        expect(mocks.start).toHaveBeenLastCalledWith('mcp-a', { clientId: 'app-1', clientSecret: 's3cret', scopes: ['read', 'write'] });
    });

    it('explains an older server', async () => {
        win.open.mockReturnValue(popup());
        mocks.start.mockRejectedValue(Object.assign(new Error('Request failed'), { status: 404 }));
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        expect(get(tree, 'marketplace-oauth-error').props.text).toContain('不支持');
    });

    it('disconnects only after confirmation', async () => {
        const connected = item({ oauthStatus: { supported: true, mode: 'auto', status: 'connected', connected: true, hasRefreshToken: true } });
        mocks.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
        const tree = await render(connected);
        await press(tree, 'marketplace-oauth-disconnect');
        expect(mocks.disconnect).not.toHaveBeenCalled();
        await press(tree, 'marketplace-oauth-disconnect');
        expect(mocks.disconnect).toHaveBeenCalledWith('mcp-a');
        expect(handlers.onDisconnected).toHaveBeenCalledWith('mcp-a');
    });

    it('still disconnects when the confirmation took the dialog off screen', async () => {
        const connected = item({ oauthStatus: { supported: true, mode: 'auto', status: 'connected', connected: true, hasRefreshToken: true } });
        let answer: (value: boolean) => void = () => {};
        mocks.confirm.mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve; }));
        mocks.disconnect.mockRejectedValue(new Error('offline'));
        const tree = await render(connected);
        await act(async () => { get(tree, 'marketplace-oauth-disconnect').props.onPress(); });
        await act(async () => { mounted.splice(0).forEach((each) => each.unmount()); });
        await act(async () => { answer(true); });
        expect(mocks.disconnect).toHaveBeenCalledWith('mcp-a');
        // With nowhere left to write the reason, it is still said.
        expect(mocks.alert).toHaveBeenCalledWith('断开授权失败', 'offline');
    });

    it('handles manual loopback fallback: opens provider page, submits pasted URL, and clears on success', async () => {
        const window = popup();
        win.open.mockReturnValue(window);
        mocks.start.mockResolvedValueOnce({
            itemId: 'mcp-a',
            authorizeUrl: 'https://auth.example.com/authorize?state=loop1',
            deliveryMode: 'manual_loopback',
            callbackHintRedirectUri: 'http://127.0.0.1:41939/yulor/oauth/callback',
        });
        mocks.complete.mockRejectedValueOnce(new Error('回调链接缺少 code')).mockResolvedValueOnce({
            ok: true,
            itemId: 'mcp-a',
            oauthStatus: { connected: true },
        });
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        expect(window.location.href).toBe('https://auth.example.com/authorize?state=loop1');
        expect(handlers.onNeedsAttention).toHaveBeenCalledWith('mcp-a');
        expect(get(tree, 'marketplace-oauth-manual-form')).toBeDefined();
        expect(get(tree, 'marketplace-oauth-connect').props.busy).toBe(false);
        expect(get(tree, 'marketplace-oauth-callback-submit').props.disabled).toBe(true);

        // Closing the loopback popup does not cancel the manual paste form or poll server status
        window.closed = true;
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(mocks.status).not.toHaveBeenCalled();
        expect(get(tree, 'marketplace-oauth-manual-form')).toBeDefined();

        // First submit fails -> shows error and keeps paste form open
        await act(async () => { get(tree, 'marketplace-oauth-callback-url').props.onChangeText(' http://127.0.0.1:41939/yulor/oauth/callback?state=loop1 '); });
        await press(tree, 'marketplace-oauth-callback-submit');
        expect(mocks.complete).toHaveBeenCalledWith('mcp-a', 'http://127.0.0.1:41939/yulor/oauth/callback?state=loop1');
        expect(get(tree, 'marketplace-oauth-error').props.text).toContain('缺少 code');
        expect(get(tree, 'marketplace-oauth-manual-form')).toBeDefined();

        // Second submit succeeds -> clears manual form and notifies onConnected
        await act(async () => { get(tree, 'marketplace-oauth-callback-url').props.onChangeText('http://127.0.0.1:41939/yulor/oauth/callback?code=ok&state=loop1'); });
        expect(get(tree, 'marketplace-oauth-callback-recognized')).toBeDefined();
        await press(tree, 'marketplace-oauth-callback-submit');
        expect(handlers.onConnected).toHaveBeenCalledWith('mcp-a');
        expect(get(tree, 'marketplace-oauth-manual-form')).toBeUndefined();
    });

    it('reads a loopback callback URL directly from the clipboard and completes authorization in one press', async () => {
        const readText = vi.fn()
            .mockResolvedValueOnce('not a callback link')
            .mockResolvedValueOnce('http://127.0.0.1:41939/yulor/oauth/callback?error=access_denied&error_description=User+cancelled')
            .mockResolvedValueOnce('http://127.0.0.1:41939/yulor/oauth/callback?code=clip123&state=loop3');
        vi.stubGlobal('navigator', { clipboard: { readText } });
        win.open.mockReturnValue(popup());
        mocks.start.mockResolvedValueOnce({
            itemId: 'mcp-a',
            authorizeUrl: 'https://auth.example.com/authorize?state=loop3',
            deliveryMode: 'manual_loopback',
            callbackHintRedirectUri: 'http://127.0.0.1:41939/yulor/oauth/callback',
        });
        mocks.complete.mockResolvedValueOnce({ ok: true, itemId: 'mcp-a', oauthStatus: { connected: true } });

        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        expect(get(tree, 'marketplace-oauth-manual-steps')).toBeDefined();

        // Non-matching clipboard shows a calm hint and does NOT overwrite the input box
        await press(tree, 'marketplace-oauth-callback-paste');
        expect(mocks.complete).not.toHaveBeenCalled();
        expect(get(tree, 'marketplace-oauth-callback-url').props.value).toBe('');
        expect(get(tree, 'marketplace-oauth-clipboard-hint')).toBeDefined();

        // Provider error callback surfaces the provider error instead of a generic format mismatch
        await press(tree, 'marketplace-oauth-callback-paste');
        expect(mocks.complete).not.toHaveBeenCalled();
        expect(get(tree, 'marketplace-oauth-clipboard-hint').props.text).toContain('access_denied');

        // Matching loopback URL with ?code= submits immediately
        await press(tree, 'marketplace-oauth-callback-paste');
        expect(mocks.complete).toHaveBeenCalledWith('mcp-a', 'http://127.0.0.1:41939/yulor/oauth/callback?code=clip123&state=loop3');
        expect(handlers.onConnected).toHaveBeenCalledWith('mcp-a');
    });

    it('lets the user reopen or cancel a manual loopback flow even when popup was blocked', async () => {
        win.open.mockReturnValueOnce(null).mockReturnValue(popup());
        mocks.start.mockResolvedValueOnce({
            itemId: 'mcp-a',
            authorizeUrl: 'https://auth.example.com/authorize?state=loop2',
            deliveryMode: 'manual_loopback',
            callbackHintRedirectUri: 'http://127.0.0.1:41939/yulor/oauth/callback',
        });
        const tree = await render();
        await press(tree, 'marketplace-oauth-connect');
        expect(get(tree, 'marketplace-oauth-open')).toBeDefined();
        expect(get(tree, 'marketplace-oauth-manual-form')).toBeDefined();
        await press(tree, 'marketplace-oauth-open');
        expect(get(tree, 'marketplace-oauth-open')).toBeUndefined();
        expect(get(tree, 'marketplace-oauth-manual-form')).toBeDefined();
        await press(tree, 'marketplace-oauth-callback-reopen');
        expect(win.open.mock.calls.at(-1)?.[0]).toBe('https://auth.example.com/authorize?state=loop2');
        await press(tree, 'marketplace-oauth-callback-cancel');
        expect(get(tree, 'marketplace-oauth-manual-form')).toBeUndefined();
    });

    it('draws nothing for a plain MCP, and no button where authorization is refused', async () => {
        const plain = await render(item({ oauthStatus: undefined }));
        expect(get(plain, 'marketplace-oauth-section')).toBeUndefined();
        const outside = await render(item({ audienceMatched: false }));
        expect(get(outside, 'marketplace-oauth-state')).toBeDefined();
        expect(get(outside, 'marketplace-oauth-connect')).toBeUndefined();
    });
});
