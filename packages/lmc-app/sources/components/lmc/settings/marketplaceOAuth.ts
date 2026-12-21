/** What the marketplace says about an MCP's OAuth connection, and what the form saves. No React. */
import type { MarketplaceItemView, McpOAuthConfig, McpOAuthMode } from '@/sync/apiMarketplace';

export type OAuthState = 'connected' | 'needed' | 'reauthorize' | 'expired' | 'error' | 'moved';

export interface OAuthSummary {
    state: OAuthState;
    label: string;
    tone: 'ok' | 'warn' | 'danger' | 'neutral';
    /** A first authorization, or another one over an existing grant. */
    action: 'connect' | 'reconnect';
    canDisconnect: boolean;
}

/**
 * Null for everything that has nothing to say about OAuth: non-remote items, and remote MCPs that
 * neither declare it, hold a grant, nor were just refused for lack of one.
 */
export function describeOAuth(item: MarketplaceItemView, probeStatus: string | undefined, zh: boolean): OAuthSummary | null {
    const transport = item.mcp?.transport;
    if (item.kind !== 'mcp' || item.scope === 'local' || (transport !== 'http' && transport !== 'sse')) return null;
    const status = item.oauthStatus;
    const connected = status?.connected === true;
    const mode = status?.mode ?? item.mcp?.oauth?.mode;
    const refused = probeStatus === 'oauth_required';
    const broken = status?.status === 'expired' || status?.status === 'error' || status?.urlMismatch === true;
    if (!refused && !connected && !broken && mode !== 'oauth2') return null;

    const state: OAuthState = status?.urlMismatch ? 'moved'
        : refused ? (connected ? 'reauthorize' : 'needed')
            : status?.status === 'expired' ? 'expired'
                : status?.status === 'error' ? 'error'
                    : connected ? 'connected' : 'needed';
    const words: Record<OAuthState, [string, string, OAuthSummary['tone']]> = {
        connected: ['OAuth 已连接', 'OAuth connected', 'ok'],
        needed: ['OAuth 待授权', 'OAuth needed', 'warn'],
        reauthorize: ['OAuth 需重新授权', 'OAuth re-auth needed', 'warn'],
        expired: ['OAuth 已过期', 'OAuth expired', 'warn'],
        error: ['OAuth 授权异常', 'OAuth error', 'danger'],
        moved: ['地址已变更 · 需重新授权', 'Address changed · re-auth', 'warn'],
    };
    const [zhLabel, enLabel, tone] = words[state];
    const hasGrant = connected || broken;
    return { state, label: zh ? zhLabel : enLabel, tone, action: hasGrant ? 'reconnect' : 'connect', canDisconnect: hasGrant };
}

/** Outside the audience or waiting for an admin grant, the server refuses authorization. */
export const canAuthorize = (item: MarketplaceItemView): boolean =>
    item.audienceMatched !== false && item.lockReason !== 'admin_grant_required';

export interface OAuthDraft {
    mode: McpOAuthMode;
    scopes: string;
    clientId: string;
    authorizationServer: string;
}

export const splitScopes = (raw: string): string[] => raw.split(/[\s,]+/).filter(Boolean);

export const createOAuthDraft = (stored?: McpOAuthConfig): OAuthDraft => ({
    mode: stored?.mode ?? 'auto',
    scopes: stored?.scopes?.join(' ') ?? '',
    clientId: stored?.clientId ?? '',
    authorizationServer: stored?.authorizationServer ?? '',
});

/**
 * Undefined for the default, so older servers, which refuse unknown fields, are never sent one
 * that the person did not choose. Turning OAuth off leaves the client settings out.
 */
export function buildOAuthConfig(draft: OAuthDraft): McpOAuthConfig | undefined {
    if (draft.mode === 'none') return { mode: 'none' };
    const scopes = splitScopes(draft.scopes);
    const clientId = draft.clientId.trim();
    const authorizationServer = draft.authorizationServer.trim();
    if (draft.mode === 'auto' && scopes.length === 0 && !clientId && !authorizationServer) return undefined;
    return { mode: draft.mode, ...(scopes.length ? { scopes } : {}), ...(clientId ? { clientId } : {}), ...(authorizationServer ? { authorizationServer } : {}) };
}
