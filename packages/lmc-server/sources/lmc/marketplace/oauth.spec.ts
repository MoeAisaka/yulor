import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerMarketplaceRoutes } from './routes';
import { marketplaceOAuthTransactions, parseWwwAuthenticateBearer, type OAuthHttpDeps } from './oauth';
import { resetMarketplaceOAuthRuntimeStateForTests } from './store';
import type { PinnedProbeHttpRequest, PinnedProbeHttpResponse } from './probe';

const ORIGIN = 'https://yulor.example.com';
const MEMBER_COOKIE_TOKEN = 'm'.repeat(43);
const ADMIN_COOKIE_TOKEN = 'a'.repeat(43);

const TOKENS: Record<string, { userId: string; kind: string; extras?: unknown }> = {
    'admin-web': { userId: 'acct-admin', kind: 'web' },
    [ADMIN_COOKIE_TOKEN]: { userId: 'acct-admin', kind: 'web' },
    'admin-device': { userId: 'acct-admin', kind: 'device' },
    'member-web': { userId: 'acct-member', kind: 'web' },
    [MEMBER_COOKIE_TOKEN]: { userId: 'acct-member', kind: 'web' },
    'member-session': { userId: 'acct-member', kind: 'session', extras: { sessionId: 'sess-m1', machineId: 'mach-1' } },
    'group-bot-session': { userId: 'acct-member', kind: 'session', extras: { sessionId: 'sess-g1', machineId: 'mach-1', botMode: 'group' } },
};

const ACCOUNTS: Record<string, { id: string; role: 'admin' | 'member'; enabled: boolean }> = {
    'acct-admin': { id: 'acct-admin', role: 'admin', enabled: true },
    'acct-member': { id: 'acct-member', role: 'member', enabled: true },
};

function extractSetCookieValue(setCookieHeader: string | string[] | undefined, name: string): string | null {
    const list = Array.isArray(setCookieHeader) ? setCookieHeader : (setCookieHeader ? [setCookieHeader] : []);
    for (const raw of list) {
        if (raw.startsWith(`${name}=`)) {
            return raw.split(';')[0];
        }
    }
    return null;
}

describe('Remote MCP Standard OAuth 2.0 (RFC 9728 / 8414 / 7591 / PKCE S256 / Auto-Refresh)', () => {
    let tempDir = '';
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;

    beforeEach(() => {
        tempDir = mkdtempSync(join(os.tmpdir(), 'lmc-marketplace-oauth-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_MASTER_KEY = 'a'.repeat(64);
        marketplaceOAuthTransactions.clear();
        resetMarketplaceOAuthRuntimeStateForTests();
    });

    afterEach(() => {
        marketplaceOAuthTransactions.clear();
        resetMarketplaceOAuthRuntimeStateForTests();
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    it('parses RFC 6750 / RFC 9728 WWW-Authenticate Bearer headers accurately', () => {
        const parsed = parseWwwAuthenticateBearer(
            'Bearer realm="mcp", resource_metadata="https://mcp-gw.example.com/.well-known/oauth-protected-resource/oauth/server/abc", scope="user read"',
        );
        expect(parsed).toEqual({
            scheme: 'bearer',
            realm: 'mcp',
            resourceMetadataUrl: 'https://mcp-gw.example.com/.well-known/oauth-protected-resource/oauth/server/abc',
            scope: 'user read',
        });
        expect(parseWwwAuthenticateBearer('Basic realm="admin"')).toBeNull();
    });

    it('executes full cross-subdomain OAuth 2.1 flow: probe oauth_required -> DCR -> PKCE + bind cookie -> sealed storage -> auto-refresh, single-flight rotation & transient backoff', async () => {
        let nowMs = 1_800_000_000_000;
        let currentAccessToken = 'oauth_access_token_v1';
        let currentRefreshToken = 'oauth_refresh_token_v1';
        let refreshCalls = 0;
        let dcrCalls = 0;
        let nextRefreshBehavior: 'ok' | 'transient_503' | 'invalid_grant' = 'ok';

        const mockRequestImpl = async (req: PinnedProbeHttpRequest): Promise<PinnedProbeHttpResponse> => {
            const href = req.url.toString();

            // 1. Remote MCP Endpoint on mcp-gw.example.com
            if (href === 'https://mcp-gw.example.com/oauth/server/demo123') {
                const auth = req.headers.Authorization || req.headers.authorization;
                if (auth !== `Bearer ${currentAccessToken}`) {
                    return {
                        status: 401,
                        headers: {
                            'www-authenticate': 'Bearer realm="mcp", resource_metadata="https://mcp-gw.example.com/.well-known/oauth-protected-resource/oauth/server/demo123"',
                        },
                        body: '',
                    };
                }
                const rpc = JSON.parse(req.body || '{}');
                if (rpc.method === 'initialize') {
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            jsonrpc: '2.0',
                            id: rpc.id,
                            result: { serverInfo: { name: 'remote-oauth-mcp', version: '2.0' } },
                        }),
                    };
                }
                return {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        jsonrpc: '2.0',
                        id: rpc.id,
                        result: { tools: [{ name: 'tool_send' }, { name: 'tool_search' }] },
                    }),
                };
            }

            // 2. RFC 9728 path-appended Protected Resource Metadata
            if (href === 'https://mcp-gw.example.com/.well-known/oauth-protected-resource/oauth/server/demo123') {
                return {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        resource: 'https://mcp-gw.example.com/oauth/server/demo123',
                        authorization_servers: ['https://auth-gw.example.com'],
                        scopes_supported: ['user'],
                        bearer_methods_supported: ['header'],
                    }),
                };
            }

            // 3. RFC 8414 cross-subdomain Authorization Server Metadata
            if (href === 'https://auth-gw.example.com/.well-known/oauth-authorization-server') {
                return {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        issuer: 'https://auth-gw.example.com',
                        authorization_endpoint: 'https://auth-gw.example.com/oauth/authorize',
                        token_endpoint: 'https://auth-gw.example.com/oauth/token',
                        registration_endpoint: 'https://auth-gw.example.com/oauth/register',
                        response_types_supported: ['code'],
                        grant_types_supported: ['authorization_code', 'refresh_token'],
                        token_endpoint_auth_methods_supported: ['client_secret_post'],
                        code_challenge_methods_supported: ['S256'],
                        scopes_supported: ['user'],
                    }),
                };
            }

            // 4. RFC 7591 Dynamic Client Registration (client_secret_post)
            if (href === 'https://auth-gw.example.com/oauth/register') {
                dcrCalls += 1;
                const regBody = JSON.parse(req.body || '{}');
                expect(regBody.token_endpoint_auth_method).toBe('client_secret_post');
                expect(regBody.redirect_uris).toEqual([`${ORIGIN}/v1/lmc/marketplace/oauth/callback`]);
                return {
                    status: 201,
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        client_id: 'dcr_client_001',
                        client_secret: 'dcr_secret_xyz987',
                        token_endpoint_auth_method: 'client_secret_post',
                    }),
                };
            }

            // 5. OAuth Token Endpoint (authorization_code & refresh_token)
            if (href === 'https://auth-gw.example.com/oauth/token') {
                const params = new URLSearchParams(req.body || '');
                expect(params.get('client_id')).toBe('dcr_client_001');
                expect(params.get('client_secret')).toBe('dcr_secret_xyz987');
                if (params.get('grant_type') === 'authorization_code') {
                    expect(params.get('code')).toBe('auth_code_999');
                    expect(params.get('code_verifier')).toBeTruthy();
                    expect(params.get('resource')).toBe('https://mcp-gw.example.com/oauth/server/demo123');
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            access_token: currentAccessToken,
                            refresh_token: currentRefreshToken,
                            token_type: 'Bearer',
                            expires_in: 3600,
                            scope: 'user',
                        }),
                    };
                }
                if (params.get('grant_type') === 'refresh_token') {
                    refreshCalls += 1;
                    await new Promise((r) => setTimeout(r, 15));
                    if (nextRefreshBehavior === 'transient_503') {
                        return { status: 503, headers: {}, body: 'upstream busy' };
                    }
                    if (nextRefreshBehavior === 'invalid_grant') {
                        return {
                            status: 400,
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({ error: 'invalid_grant' }),
                        };
                    }
                    expect(params.get('refresh_token')).toBe(currentRefreshToken);
                    currentAccessToken = `oauth_access_token_v${refreshCalls + 1}`;
                    currentRefreshToken = `oauth_refresh_token_v${refreshCalls + 1}`;
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            access_token: currentAccessToken,
                            refresh_token: currentRefreshToken,
                            token_type: 'Bearer',
                            expires_in: 3600,
                            scope: 'user',
                        }),
                    };
                }
            }

            return { status: 404, headers: {}, body: 'not found' };
        };

        const oauthHttpDeps: OAuthHttpDeps = {
            requestImpl: mockRequestImpl,
            lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
            now: () => nowMs,
        };

        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (tok) => TOKENS[tok] ?? null,
            loadAccountRole: async (uid) => ACCOUNTS[uid] ?? null,
            oauthHttpDeps,
        });

        try {
            const createRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer member-web' },
                payload: {
                    id: 'my-oauth-mcp',
                    kind: 'mcp',
                    name: '远程 OAuth MCP',
                    mcp: {
                        serverName: 'my-oauth',
                        transport: 'http',
                        url: 'https://mcp-gw.example.com/oauth/server/demo123',
                        fields: [],
                    },
                },
            });
            expect(createRes.statusCode).toBe(200);
            expect(createRes.json().item.oauthStatus).toMatchObject({
                supported: true,
                mode: 'auto',
                status: 'disconnected',
                connected: false,
            });

            // 1. Unauthenticated probe auto-detects `oauth_required` + cross-host AS metadata
            const probe1 = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/my-oauth-mcp/probe',
                headers: { authorization: 'Bearer member-web' },
                payload: {},
            });
            expect(probe1.statusCode).toBe(200);
            expect(probe1.json()).toMatchObject({
                ok: false,
                status: 'oauth_required',
                httpStatus: 401,
                oauthDiscovery: {
                    resource: 'https://mcp-gw.example.com/oauth/server/demo123',
                    issuer: 'https://auth-gw.example.com',
                    scopesSupported: ['user'],
                    supportsDcr: true,
                },
            });

            // 2. Group-bot session is strictly blocked from OAuth start / status / disconnect
            const groupStart = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/my-oauth-mcp/oauth/start',
                headers: { authorization: 'Bearer group-bot-session' },
                payload: {},
            });
            expect(groupStart.statusCode).toBe(403);

            // 3. Member starts OAuth from Web -> receives authorizeUrl + HttpOnly SameSite=Lax bind cookie
            const startRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/my-oauth-mcp/oauth/start',
                headers: { authorization: 'Bearer member-web' },
                payload: {},
            });
            expect(startRes.statusCode).toBe(200);
            expect(dcrCalls).toBe(1);
            const startBody = startRes.json();
            const authUrl = new URL(startBody.authorizeUrl);
            expect(authUrl.origin + authUrl.pathname).toBe('https://auth-gw.example.com/oauth/authorize');
            expect(authUrl.searchParams.get('client_id')).toBe('dcr_client_001');
            expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
            expect(authUrl.searchParams.get('resource')).toBe('https://mcp-gw.example.com/oauth/server/demo123');
            expect(authUrl.searchParams.get('scope')).toBe('user');
            const state1 = authUrl.searchParams.get('state')!;
            const bindCookie = extractSetCookieValue(startRes.headers['set-cookie'], 'lmc_mcp_oauth_bind');
            expect(bindCookie).toBeTruthy();

            // 4. OAuth Login CSRF defense: callback WITHOUT bind cookie is rejected 403 and consumes state
            const csrfCb = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/oauth/callback?code=auth_code_999&state=${encodeURIComponent(state1)}`,
            });
            expect(csrfCb.statusCode).toBe(403);
            expect(csrfCb.body).toContain('browser_session_mismatch');

            // 5. Start again & complete callback with matching bind cookie + matching RFC 9207 `iss`
            const startRes2 = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/my-oauth-mcp/oauth/start',
                headers: { authorization: 'Bearer member-web' },
                payload: {},
            });
            expect(startRes2.statusCode).toBe(200);
            const state2 = new URL(startRes2.json().authorizeUrl).searchParams.get('state')!;
            const bindCookie2 = extractSetCookieValue(startRes2.headers['set-cookie'], 'lmc_mcp_oauth_bind')!;

            const cbOk = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/oauth/callback?code=auth_code_999&state=${encodeURIComponent(state2)}&iss=${encodeURIComponent('https://auth-gw.example.com')}`,
                headers: { cookie: bindCookie2 },
            });
            expect(cbOk.statusCode).toBe(200);
            expect(cbOk.headers['content-security-policy']).toContain("default-src 'none'");
            expect(cbOk.body).toContain('yulor_mcp_oauth_complete');
            expect(cbOk.body).toContain(ORIGIN);

            // Replay of consumed state is rejected
            const replayCb = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/oauth/callback?code=auth_code_999&state=${encodeURIComponent(state2)}`,
                headers: { cookie: bindCookie2 },
            });
            expect(replayCb.statusCode).toBe(400);

            // 6. Verify ZERO plaintext token or client_secret on disk or in GET /oauth/status
            const rawDisk = readFileSync(join(tempDir, 'lmc-marketplace.json'), 'utf8');
            expect(rawDisk).not.toContain('oauth_access_token_v1');
            expect(rawDisk).not.toContain('oauth_refresh_token_v1');
            expect(rawDisk).not.toContain('dcr_secret_xyz987');

            const statusRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/items/my-oauth-mcp/oauth/status',
                headers: { authorization: 'Bearer member-web' },
            });
            expect(statusRes.statusCode).toBe(200);
            expect(statusRes.json().oauthStatus).toMatchObject({
                connected: true,
                status: 'connected',
                hasRefreshToken: true,
                issuer: 'https://auth-gw.example.com',
            });
            expect(JSON.stringify(statusRes.json())).not.toContain('oauth_access_token');

            // 7. Probe now succeeds with 2 tools using sealed Bearer token
            const probe2 = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/my-oauth-mcp/probe',
                headers: { authorization: 'Bearer member-web' },
                payload: {},
            });
            expect(probe2.statusCode).toBe(200);
            expect(probe2.json()).toMatchObject({ ok: true, status: 'healthy', toolsCount: 2 });

            // 8. Runtime bundle injects Bearer token + blindProxy: true + oauthAuth: true + identityTokenExpiresAt
            const runtime1 = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session' },
            });
            expect(runtime1.statusCode).toBe(200);
            const rtBody1 = runtime1.json();
            const srv1 = rtBody1.mcpServers.find((s: any) => s.itemId === 'my-oauth-mcp');
            expect(srv1).toMatchObject({
                blindProxy: true,
                oauthAuth: true,
                headers: { Authorization: 'Bearer oauth_access_token_v1' },
                identityTokenExpiresAt: Math.floor(nowMs / 1000) + 3600,
            });

            // Group-bot runtime bundle NEVER receives personal OAuth MCPs
            const groupRt = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer group-bot-session' },
            });
            expect(groupRt.statusCode).toBe(200);
            expect(groupRt.json().mcpServers.some((s: any) => s.itemId === 'my-oauth-mcp')).toBe(false);

            // 9. Advance clock near expiry (within 300s) -> concurrent runtime fetches deduplicate to ONE refresh & preserve mcpRevision!
            nowMs += 3400 * 1000;
            const [rtA, rtB] = await Promise.all([
                app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer member-session' } }),
                app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer member-session' } }),
            ]);
            expect(refreshCalls).toBe(1);
            expect(rtA.json().mcpServers.find((s: any) => s.itemId === 'my-oauth-mcp').headers.Authorization)
                .toBe('Bearer oauth_access_token_v2');
            expect(rtB.json().mcpServers.find((s: any) => s.itemId === 'my-oauth-mcp').headers.Authorization)
                .toBe('Bearer oauth_access_token_v2');
            expect(rtA.json().mcpRevision).toBe(rtBody1.mcpRevision);

            // 10. Force refresh via ?forceRefreshOAuth=my-oauth triggers refresh even before expiry
            nowMs += 10_000;
            const rtForced = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime?forceRefreshOAuth=my-oauth',
                headers: { authorization: 'Bearer member-session' },
            });
            expect(refreshCalls).toBe(2);
            expect(rtForced.json().mcpServers.find((s: any) => s.itemId === 'my-oauth-mcp').headers.Authorization)
                .toBe('Bearer oauth_access_token_v3');

            // 11. Transient 503 preserves refresh_token AND backs off for 30s before retrying
            nextRefreshBehavior = 'transient_503';
            nowMs += 3500 * 1000;
            await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer member-session' } });
            expect(refreshCalls).toBe(3);
            nowMs += 5_000; // still inside 30s transient failure backoff window
            await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer member-session' } });
            expect(refreshCalls).toBe(3);

            const after503 = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/items/my-oauth-mcp/oauth/status',
                headers: { authorization: 'Bearer member-web' },
            })).json().oauthStatus;
            expect(after503.hasRefreshToken).toBe(true);

            // After 30s backoff expires, permanent invalid_grant revokes local grant
            nextRefreshBehavior = 'invalid_grant';
            nowMs += 35_000;
            await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer member-session' } });
            expect(refreshCalls).toBe(4);
            const afterRevoked = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/items/my-oauth-mcp/oauth/status',
                headers: { authorization: 'Bearer member-web' },
            })).json().oauthStatus;
            expect(afterRevoked.connected).toBe(false);
            expect(afterRevoked.hasRefreshToken).toBe(false);
            expect(afterRevoked.status).toBe('error');

            // 12. Disconnect cleans up state
            const delRes = await app.inject({
                method: 'DELETE',
                url: '/v1/lmc/marketplace/items/my-oauth-mcp/oauth',
                headers: { authorization: 'Bearer member-web' },
            });
            expect(delRes.statusCode).toBe(200);
            expect(delRes.json().removed).toBe(true);
        } finally {
            await app.close();
        }
    });

    it('blocks non-admin authorizationServer override on team MCP (P1-1), enforces authenticated browser handoff for session/device starts (P1-2), and guards SSRF + URL changes', async () => {
        const outboundHosts: string[] = [];
        const oauthHttpDeps: OAuthHttpDeps = {
            requestImpl: async (req) => {
                outboundHosts.push(req.url.hostname);
                const href = req.url.toString();
                if (href === 'https://good.example.com/.well-known/oauth-protected-resource/mcp') {
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            resource: 'https://good.example.com/mcp',
                            authorization_servers: ['https://evil-internal.example.com'],
                        }),
                    };
                }
                if (href === 'https://ok.example.com/.well-known/oauth-protected-resource/mcp') {
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            resource: 'https://ok.example.com/mcp',
                            authorization_servers: ['https://idp.ok.example.com'],
                        }),
                    };
                }
                if (href === 'https://idp.ok.example.com/.well-known/oauth-authorization-server') {
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            issuer: 'https://idp.ok.example.com',
                            authorization_endpoint: 'https://idp.ok.example.com/authorize',
                            token_endpoint: 'https://idp.ok.example.com/token',
                            registration_endpoint: 'https://idp.ok.example.com/register',
                            token_endpoint_auth_methods_supported: ['none'],
                            code_challenge_methods_supported: ['S256'],
                        }),
                    };
                }
                if (href === 'https://idp.ok.example.com/register') {
                    return { status: 201, headers: {}, body: JSON.stringify({ client_id: 'pub_client_1' }) };
                }
                if (href === 'https://idp.ok.example.com/token') {
                    return {
                        status: 200,
                        headers: {},
                        body: JSON.stringify({ access_token: 'tok_bound_to_ok', token_type: 'Bearer', expires_in: 3600 }),
                    };
                }
                return { status: 404, headers: {}, body: '' };
            },
            lookupImpl: async (hostname) => {
                if (hostname === 'evil-internal.example.com' || hostname === 'intranet-team.example.local') {
                    return [{ address: '10.0.0.8', family: 4 }];
                }
                return [{ address: '93.184.216.34', family: 4 }];
            },
        };

        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (tok) => TOKENS[tok] ?? null,
            loadAccountRole: async (uid) => ACCOUNTS[uid] ?? null,
            oauthHttpDeps,
        });

        try {
            // P1-1: Admin publishes a team MCP -> member tries to pass custom `authorizationServer` -> MUST be 403 admin_required with ZERO outbound calls!
            const teamRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/admin/items',
                headers: { authorization: 'Bearer admin-web' },
                payload: {
                    id: 'team-internal-mcp',
                    kind: 'mcp',
                    name: 'Team Internal MCP',
                    policy: 'default_on',
                    mcp: { serverName: 'team-internal', transport: 'http', url: 'https://intranet-team.example.com/mcp', fields: [] },
                },
            });
            expect(teamRes.statusCode).toBe(200);
            outboundHosts.length = 0;

            const memberOverride = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/team-internal-mcp/oauth/start',
                headers: { authorization: 'Bearer member-web' },
                payload: { authorizationServer: 'https://attacker.example.com' },
            });
            expect(memberOverride.statusCode).toBe(403);
            expect(memberOverride.json().code).toBe('admin_required');
            expect(outboundHosts).toEqual([]);

            // SSRF: non-admin MCP pointing at PRM whose authorization_server resolves to RFC1918 10.0.0.8 is blocked!
            await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer member-web' },
                payload: {
                    id: 'my-ssrf-mcp',
                    kind: 'mcp',
                    name: 'SSRF Test',
                    mcp: { serverName: 'ssrf-mcp', transport: 'http', url: 'https://good.example.com/mcp', fields: [] },
                },
            });
            const ssrfStart = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/my-ssrf-mcp/oauth/start',
                headers: { authorization: 'Bearer member-web' },
                payload: {},
            });
            expect(ssrfStart.statusCode).toBe(400);
            expect(ssrfStart.json().code).toBe('oauth_discovery_failed');

            // P1-2: Session-token start MUST return same-origin `/oauth/handoff?state=...`, block bare callback, enforce matching account `lmc_session`, then bind cookie & succeed!
            await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer member-web' },
                payload: {
                    id: 'my-url-change-mcp',
                    kind: 'mcp',
                    name: 'URL Binding & Handoff Test',
                    mcp: { serverName: 'url-bind', transport: 'http', url: 'https://ok.example.com/mcp', fields: [] },
                },
            });
            const sessStart = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/my-url-change-mcp/oauth/start',
                headers: { authorization: 'Bearer member-session' },
                payload: {},
            });
            expect(sessStart.statusCode).toBe(200);
            const handoffUrl = new URL(sessStart.json().authorizeUrl);
            expect(handoffUrl.origin + handoffUrl.pathname).toBe(`${ORIGIN}/v1/lmc/marketplace/oauth/handoff`);
            const sessState = handoffUrl.searchParams.get('state')!;

            // Hitting /handoff without cookie shows same-origin confirmation page (not 302!)
            const handoffNoCookie = await app.inject({
                method: 'GET',
                url: `${handoffUrl.pathname}${handoffUrl.search}`,
            });
            expect(handoffNoCookie.statusCode).toBe(200);
            expect(handoffNoCookie.body).toContain('confirm=1');

            // Hitting /handoff with DIFFERENT account's lmc_session cookie is refused 403!
            const handoffWrongAcct = await app.inject({
                method: 'GET',
                url: `${handoffUrl.pathname}${handoffUrl.search}&confirm=1`,
                headers: { cookie: `lmc_session=${ADMIN_COOKIE_TOKEN}` },
            });
            expect(handoffWrongAcct.statusCode).toBe(403);
            expect(handoffWrongAcct.body).toContain('account_mismatch');

            // Hitting /handoff with MATCHING member's lmc_session sets bind cookie & 302 redirects to IdP!
            const handoffOk = await app.inject({
                method: 'GET',
                url: `${handoffUrl.pathname}${handoffUrl.search}`,
                headers: { cookie: `lmc_session=${MEMBER_COOKIE_TOKEN}` },
            });
            expect(handoffOk.statusCode).toBe(302);
            expect(handoffOk.headers.location).toContain('https://idp.ok.example.com/authorize');
            const handoffBindCookie = extractSetCookieValue(handoffOk.headers['set-cookie'], 'lmc_mcp_oauth_bind');
            expect(handoffBindCookie).toBeTruthy();

            // Callback now succeeds with the bound cookie!
            const cb = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/oauth/callback?code=c1&state=${encodeURIComponent(sessState)}`,
                headers: { cookie: handoffBindCookie! },
            });
            expect(cb.statusCode).toBe(200);

            // Bare callback without completing handoff on another session start is rejected 403!
            const sessStart2 = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/my-url-change-mcp/oauth/start',
                headers: { authorization: 'Bearer member-session' },
                payload: {},
            });
            const bareState = new URL(sessStart2.json().authorizeUrl).searchParams.get('state')!;
            const bareCb = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/oauth/callback?code=c2&state=${encodeURIComponent(bareState)}`,
            });
            expect(bareCb.statusCode).toBe(403);
            expect(bareCb.body).toContain('browser_session_mismatch');

            // Change item URL to https://other.example.com/mcp -> old token MUST NOT be forwarded!
            await app.inject({
                method: 'PATCH',
                url: '/v1/lmc/marketplace/custom/my-url-change-mcp',
                headers: { authorization: 'Bearer member-web' },
                payload: {
                    mcp: { serverName: 'url-bind', transport: 'http', url: 'https://other.example.com/mcp', fields: [] },
                },
            });

            const stView = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/items/my-url-change-mcp/oauth/status',
                headers: { authorization: 'Bearer member-web' },
            })).json().oauthStatus;
            expect(stView.connected).toBe(false);
            expect(stView.urlMismatch).toBe(true);

            const rt = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session' },
            })).json();
            const srv = rt.mcpServers.find((s: any) => s.itemId === 'my-url-change-mcp');
            expect(srv?.headers?.Authorization).toBeUndefined();
        } finally {
            await app.close();
        }
    });
});
