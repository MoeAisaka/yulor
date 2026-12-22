/**
 * One-click OAuth 2.0 for remote MCPs: the popup round trip and the block that shows where it stands.
 * The server exchanges the code and keeps the tokens; the app only opens a page and hears back.
 */
import * as React from 'react';
import { AppState, Linking, Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { uiFont, uiSpace, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
    completeMarketplaceItemOAuth,
    disconnectMarketplaceItemOAuth,
    fetchMarketplaceItemOAuthStatus,
    startMarketplaceItemOAuth,
    type MarketplaceItemView,
} from '@/sync/apiMarketplace';
import { DialogButton, FieldInput, Notice } from './MarketplaceEditOverlay';
import { canAuthorize, describeOAuth, splitScopes } from './marketplaceOAuth';

export interface OAuthClientInput { clientId?: string; clientSecret?: string; scopes?: string[] }

export interface McpOAuthController {
    busyId: string | null;
    errors: Readonly<Record<string, string>>;
    /** The browser refused to open the window; the person opens it from a second press. */
    blocked: { itemId: string; url: string } | null;
    /** The authorization server wants a client registered by hand. */
    needsClient: string | null;
    /** The provider only allows loopback redirects; the person pastes the redirected URL back here. */
    manualCallback: { itemId: string; url: string; redirectUri: string } | null;
    connect: (itemId: string, input?: OAuthClientInput) => Promise<void>;
    openBlocked: () => void;
    completeManual: (itemId: string, callbackUrl: string) => Promise<void>;
    reopenManual: () => void;
    cancelManual: () => void;
    disconnect: (itemId: string, name: string) => Promise<void>;
}

const POPUP_NAME = 'yulor_mcp_oauth';
const POPUP_FEATURES = 'popup=yes,width=560,height=720';

const isWeb = () => Platform.OS === 'web' && typeof window !== 'undefined';

function safeAuthorizeUrl(value: string): string | null {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
        return null;
    }
}

export function useMcpOAuth({ zh, onConnected, onDisconnected, onNeedsAttention }: {
    zh: boolean;
    onConnected: (itemId: string) => Promise<void> | void;
    onDisconnected: (itemId: string) => Promise<void> | void;
    /** Something the person has to do or read, which only the details can show. */
    onNeedsAttention: (itemId: string) => void;
}): McpOAuthController {
    const [busyId, setBusyId] = React.useState<string | null>(null);
    const [errors, setErrors] = React.useState<Record<string, string>>({});
    const [blocked, setBlocked] = React.useState<{ itemId: string; url: string } | null>(null);
    const [needsClient, setNeedsClient] = React.useState<string | null>(null);
    const [manualCallback, setManualCallback] = React.useState<{ itemId: string; url: string; redirectUri: string } | null>(null);
    const handlers = React.useRef({ zh, onConnected, onDisconnected, onNeedsAttention });
    handlers.current = { zh, onConnected, onDisconnected, onNeedsAttention };
    const mounted = React.useRef(true);
    const busyRef = React.useRef<string | null>(null);
    const pending = React.useRef<{ itemId: string; timer?: ReturnType<typeof setInterval> } | null>(null);

    const stopWaiting = React.useCallback(() => {
        if (pending.current?.timer) clearInterval(pending.current.timer);
        pending.current = null;
        busyRef.current = null;
        if (mounted.current) setBusyId(null);
    }, []);
    const setError = React.useCallback((itemId: string, message: string | null) => {
        if (!mounted.current) return;
        setErrors((prev) => {
            const next = { ...prev };
            if (message) next[itemId] = message;
            else delete next[itemId];
            return next;
        });
    }, []);
    const succeeded = React.useCallback(async (itemId: string) => {
        setError(itemId, null);
        setBlocked(null);
        setNeedsClient(null);
        setManualCallback(null);
        await handlers.current.onConnected(itemId);
    }, [setError]);

    React.useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            if (pending.current?.timer) clearInterval(pending.current.timer);
            pending.current = null;
        };
    }, []);

    // The callback page posts to the window that opened it. Only our own origin is believed.
    React.useEffect(() => {
        if (!isWeb() || typeof window.addEventListener !== 'function') return;
        const onMessage = (event: MessageEvent) => {
            if (event.origin !== window.location.origin) return;
            const data = event.data as { type?: unknown; ok?: unknown; itemId?: unknown; errorCode?: unknown } | null;
            if (!data || data.type !== 'yulor_mcp_oauth_complete') return;
            const itemId = typeof data.itemId === 'string' ? data.itemId : pending.current?.itemId;
            if (!itemId) return;
            stopWaiting();
            if (data.ok === true) { void succeeded(itemId); return; }
            const code = typeof data.errorCode === 'string' ? data.errorCode : '';
            setError(itemId, `${handlers.current.zh ? '授权没有完成' : 'Authorization did not finish'}${code ? ` (${code})` : ''}`);
            handlers.current.onNeedsAttention(itemId);
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [setError, stopWaiting, succeeded]);

    /** A window closed without a message, or one cut loose by the provider: ask the server. */
    const checkAfterward = React.useCallback(async (itemId: string) => {
        stopWaiting();
        const answer = await fetchMarketplaceItemOAuthStatus(itemId).catch(() => null);
        if (mounted.current && answer?.oauthStatus?.connected) await succeeded(itemId);
    }, [stopWaiting, succeeded]);

    const watch = React.useCallback((itemId: string, popup: Window) => {
        pending.current = { itemId, timer: setInterval(() => { if (popup.closed) void checkAfterward(itemId); }, 1000) };
    }, [checkAfterward]);

    const connect = React.useCallback(async (itemId: string, input?: OAuthClientInput) => {
        if (busyRef.current) return;
        // Opened before the first await, while the press still counts as the person's.
        const popup = isWeb() ? window.open('', POPUP_NAME, POPUP_FEATURES) : null;
        const words = handlers.current.zh;
        busyRef.current = itemId;
        setBusyId(itemId);
        setError(itemId, null);
        setBlocked(null);
        setManualCallback(null);
        try {
            const res = await startMarketplaceItemOAuth(itemId, input ?? {});
            const url = safeAuthorizeUrl(res.authorizeUrl);
            if (!url) throw new Error(words ? '授权地址无效' : 'The authorization address is not valid');
            if (!mounted.current) { popup?.close(); return; }
            setNeedsClient(null);
            if (res.deliveryMode === 'manual_loopback') {
                const redirectUri = res.callbackHintRedirectUri || 'http://127.0.0.1:41939/yulor/oauth/callback';
                setManualCallback({ itemId, url, redirectUri });
                stopWaiting();
                if (!isWeb()) {
                    await Linking.openURL(url);
                } else if (popup && !popup.closed) {
                    popup.location.href = url;
                } else {
                    setBlocked({ itemId, url });
                }
                handlers.current.onNeedsAttention(itemId);
                return;
            }
            if (!isWeb()) {
                await Linking.openURL(url);
                stopWaiting();
                const subscription = AppState.addEventListener('change', (state) => {
                    if (state !== 'active') return;
                    subscription.remove();
                    void checkAfterward(itemId);
                });
            } else if (popup && !popup.closed) {
                popup.location.href = url;
                watch(itemId, popup);
            } else {
                stopWaiting();
                setBlocked({ itemId, url });
                handlers.current.onNeedsAttention(itemId);
            }
        } catch (err) {
            popup?.close();
            stopWaiting();
            const failure = err as { code?: string; status?: number; message?: string };
            if (failure.code === 'oauth_client_id_required') {
                if (mounted.current) setNeedsClient(itemId);
            } else {
                setError(itemId, failure.status === 404 && !failure.code
                    ? (words ? '当前服务端版本还不支持 OAuth 授权' : 'This server does not support OAuth yet')
                    : failure.message || (words ? '发起授权失败' : 'Could not start authorization'));
            }
            handlers.current.onNeedsAttention(itemId);
        }
    }, [checkAfterward, setError, stopWaiting, watch]);

    const openBlocked = React.useCallback(() => {
        if (!blocked || !isWeb()) return;
        // No noopener: the callback page has to reach this window.
        const popup = window.open(blocked.url, POPUP_NAME, POPUP_FEATURES);
        if (!popup) return;
        const isManual = manualCallback?.itemId === blocked.itemId;
        setBlocked(null);
        if (isManual) return;
        busyRef.current = blocked.itemId;
        setBusyId(blocked.itemId);
        watch(blocked.itemId, popup);
    }, [blocked, manualCallback, watch]);

    const completeManual = React.useCallback(async (itemId: string, callbackUrl: string) => {
        const clean = callbackUrl.trim();
        if (!clean || busyRef.current) return;
        const words = handlers.current.zh;
        busyRef.current = itemId;
        setBusyId(itemId);
        setError(itemId, null);
        try {
            await completeMarketplaceItemOAuth(itemId, clean);
            stopWaiting();
            await succeeded(itemId);
        } catch (err) {
            stopWaiting();
            const failure = err as { status?: number; code?: string; message?: string };
            setError(itemId, failure.status === 404 && !failure.code
                ? (words ? '当前服务端版本还不支持回环回调提交' : 'This server does not support manual callback completion yet')
                : failure.message || (words ? '提交回调链接失败，请核对后重试' : 'Could not finish authorization'));
        }
    }, [setError, stopWaiting, succeeded]);

    const reopenManual = React.useCallback(() => {
        if (!manualCallback) return;
        if (!isWeb()) {
            void Linking.openURL(manualCallback.url);
            return;
        }
        const popup = window.open(manualCallback.url, POPUP_NAME, POPUP_FEATURES);
        if (!popup) {
            setBlocked({ itemId: manualCallback.itemId, url: manualCallback.url });
        } else {
            setBlocked(null);
        }
    }, [manualCallback]);

    const cancelManual = React.useCallback(() => {
        if (manualCallback) {
            setError(manualCallback.itemId, null);
            if (blocked?.itemId === manualCallback.itemId) setBlocked(null);
        }
        setManualCallback(null);
    }, [blocked, manualCallback, setError]);

    const disconnect = React.useCallback(async (itemId: string, name: string) => {
        if (busyRef.current) return;
        const words = handlers.current.zh;
        const confirmed = await Modal.confirm(
            words ? '断开授权' : 'Disconnect',
            words ? `断开后，会话将无法再用你的账号访问「${name}」，需要时可以重新授权。` : `Sessions will no longer reach "${name}" with your account. You can authorize again later.`,
            { confirmText: words ? '断开' : 'Disconnect', cancelText: words ? '取消' : 'Cancel', destructive: true },
        );
        // The confirmation replaces the settings dialog on screen, so this component may already be
        // gone here. Confirmed is confirmed: carry it out all the same.
        if (!confirmed) return;
        busyRef.current = itemId;
        setBusyId(itemId);
        setError(itemId, null);
        try {
            await disconnectMarketplaceItemOAuth(itemId);
            await handlers.current.onDisconnected(itemId);
        } catch (err) {
            Modal.alert(words ? '断开授权失败' : 'Could not disconnect', err instanceof Error ? err.message : String(err));
        } finally {
            stopWaiting();
        }
    }, [setError, stopWaiting]);

    return { busyId, errors, blocked, needsClient, manualCallback, connect, openBlocked, completeManual, reopenManual, cancelManual, disconnect };
}

function ManualCallbackForm({ itemId, redirectUri, oauth, zh }: { itemId: string; redirectUri: string; oauth: McpOAuthController; zh: boolean }) {
    const [callbackUrl, setCallbackUrl] = React.useState('');
    const busy = oauth.busyId === itemId;
    const submit = () => {
        if (!callbackUrl.trim()) return;
        void oauth.completeManual(itemId, callbackUrl);
    };
    return (
        <View testID="marketplace-oauth-manual-form" style={{ gap: uiSpace.sm }}>
            <Notice
                text={zh
                    ? '该服务方仅允许回调至本机回环地址。请在弹出的授权页完成登录并同意；跳转到 127.0.0.1 显示「无法访问」属正常现象，直接复制该页面地址栏中的完整链接并粘贴到下方即可，后续将由服务端长期自动续签。'
                    : 'This provider only allows loopback redirects. Finish signing in on the opened page; seeing a connection error at 127.0.0.1 is expected. Copy the full URL from that address bar and paste it below. Tokens refresh automatically afterward.'}
            />
            <FieldInput
                testID="marketplace-oauth-callback-url"
                label={zh ? '跳转后的完整回调链接' : 'Redirected callback URL'}
                placeholder={`${redirectUri}?code=...&state=...`}
                value={callbackUrl}
                onChangeText={setCallbackUrl}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                onSubmitEditing={submit}
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <DialogButton
                    testID="marketplace-oauth-callback-submit"
                    label={zh ? '完成授权' : 'Complete authorization'}
                    primary
                    busy={busy}
                    disabled={!callbackUrl.trim() || oauth.busyId !== null}
                    onPress={submit}
                />
                <DialogButton
                    testID="marketplace-oauth-callback-reopen"
                    label={zh ? '重新打开授权页' : 'Reopen sign-in page'}
                    disabled={oauth.busyId !== null}
                    onPress={oauth.reopenManual}
                />
                <DialogButton
                    testID="marketplace-oauth-callback-cancel"
                    label={zh ? '取消' : 'Cancel'}
                    disabled={oauth.busyId !== null}
                    onPress={oauth.cancelManual}
                />
            </View>
        </View>
    );
}

function ClientForm({ itemId, oauth, zh }: { itemId: string; oauth: McpOAuthController; zh: boolean }) {
    const [clientId, setClientId] = React.useState('');
    const [clientSecret, setClientSecret] = React.useState('');
    const [scopes, setScopes] = React.useState('');
    const submit = () => {
        const list = splitScopes(scopes);
        void oauth.connect(itemId, {
            clientId: clientId.trim(),
            ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
            ...(list.length ? { scopes: list } : {}),
        });
    };
    const plain = { autoCapitalize: 'none', autoCorrect: false, autoComplete: 'off' } as const;
    return (
        <View testID="marketplace-oauth-client-form" style={{ gap: uiSpace.sm }}>
            <Notice text={zh ? '该授权服务器不支持自动注册，请填写预先注册的应用凭据。' : 'This authorization server has no automatic registration. Enter a registered client.'} />
            <FieldInput {...plain} testID="marketplace-oauth-client-id" label="Client ID" value={clientId} onChangeText={setClientId} />
            <FieldInput
                {...plain}
                testID="marketplace-oauth-client-secret"
                label={zh ? 'Client Secret（如有）' : 'Client Secret (if any)'}
                value={clientSecret}
                onChangeText={setClientSecret}
                // Not a password field on web: browsers would fill in the sign-in password.
                secureTextEntry={Platform.OS !== 'web'}
                style={Platform.OS === 'web' ? ({ WebkitTextSecurity: 'disc' } as object) : undefined}
            />
            <FieldInput {...plain} testID="marketplace-oauth-client-scopes" label={zh ? '授权范围（可选）' : 'Scopes (optional)'} value={scopes} onChangeText={setScopes} />
            <View style={{ flexDirection: 'row' }}>
                <DialogButton testID="marketplace-oauth-client-submit" label={zh ? '继续授权' : 'Continue'} primary busy={oauth.busyId === itemId} disabled={!clientId.trim()} onPress={submit} />
            </View>
        </View>
    );
}

/** The connection, what can be done with it, and whatever stopped the last attempt. */
export function McpOAuthSection({ item, probeStatus, oauth, zh }: {
    item: MarketplaceItemView;
    probeStatus: string | undefined;
    oauth: McpOAuthController;
    zh: boolean;
}) {
    const { theme } = useUnistyles();
    const summary = describeOAuth(item, probeStatus, zh);
    const error = oauth.errors[item.id];
    const needsClient = oauth.needsClient === item.id;
    const blocked = oauth.blocked?.itemId === item.id;
    const manual = oauth.manualCallback?.itemId === item.id ? oauth.manualCallback : null;
    if (!summary && !needsClient && !blocked && !manual && !error) return null;
    const tones = uiTones(theme);
    const tone = tones[summary?.tone === 'ok' ? 'success' : summary?.tone === 'danger' ? 'danger' : summary?.tone === 'warn' ? 'warning' : 'neutral'];
    const issuer = (() => {
        try { return item.oauthStatus?.issuer ? new URL(item.oauthStatus.issuer).host : null; } catch { return null; }
    })();
    const busy = oauth.busyId === item.id;
    const reconnect = summary?.action === 'reconnect';
    return (
        <View testID="marketplace-oauth-section" style={{ gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.divider }}>
            {summary ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <View testID="marketplace-oauth-state" style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: tone.bg }}>
                        <Text style={{ ...uiFont.caption, color: tone.fg, ...Typography.default('semiBold') }}>{summary.label}</Text>
                    </View>
                    {issuer ? <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{issuer}</Text> : null}
                </View>
            ) : null}
            {summary && canAuthorize(item) ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <DialogButton
                        testID="marketplace-oauth-connect"
                        icon="key-outline"
                        label={reconnect ? (zh ? '重新授权' : 'Authorize again') : (zh ? '去授权' : 'Authorize')}
                        primary={summary.state !== 'connected'}
                        busy={busy}
                        disabled={oauth.busyId !== null}
                        onPress={() => void oauth.connect(item.id)}
                    />
                    {summary.canDisconnect ? (
                        <DialogButton testID="marketplace-oauth-disconnect" label={zh ? '断开授权' : 'Disconnect'} danger disabled={oauth.busyId !== null} onPress={() => void oauth.disconnect(item.id, zh ? item.name : item.nameEn)} />
                    ) : null}
                </View>
            ) : null}
            {blocked ? (
                <>
                    <Notice tone="warning" text={zh ? '浏览器拦截了授权窗口，请点下面的按钮打开。' : 'The browser blocked the window. Open it with the button below.'} />
                    <View style={{ flexDirection: 'row' }}>
                        <DialogButton testID="marketplace-oauth-open" primary label={zh ? '打开授权页面' : 'Open authorization page'} onPress={oauth.openBlocked} />
                    </View>
                </>
            ) : null}
            {manual ? <ManualCallbackForm itemId={item.id} redirectUri={manual.redirectUri} oauth={oauth} zh={zh} /> : null}
            {needsClient ? <ClientForm itemId={item.id} oauth={oauth} zh={zh} /> : null}
            {error ? <Notice testID="marketplace-oauth-error" tone="danger" icon="alert-circle-outline" text={error} /> : null}
        </View>
    );
}
