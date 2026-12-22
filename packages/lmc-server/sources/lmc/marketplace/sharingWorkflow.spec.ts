import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerMarketplaceRoutes } from './routes';
import { marketplaceStore } from './store';
import { invocationStore } from './invocations';
import { communityItemIdFor } from './communityShare';

describe('marketplace sharing workflow: parameterized templates, bound-PC community templates, and promote-to-team', () => {
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;
    let tempDir = '';

    const ORIGIN = 'https://yulor.example.test';
    const TOKENS: Record<string, { userId: string; kind: string; extras?: unknown }> = {
        'admin-web': { userId: 'acct_admin', kind: 'web' },
        'admin-device': { userId: 'acct_admin', kind: 'device' },
        'coadmin-web': { userId: 'acct_coadmin', kind: 'web' },
        'author-web': { userId: 'acct_author', kind: 'web' },
        'sub-web': { userId: 'acct_sub', kind: 'web' },
        'sub-session': { userId: 'acct_sub', kind: 'session', extras: { sessionId: 's-sub', machineId: 'm1' } },
        'sub-group': { userId: 'acct_sub', kind: 'session', extras: { sessionId: 's-group', machineId: 'm1', botMode: 'group' } },
    };
    const ACCOUNTS: Record<string, { id: string; role: 'admin' | 'co_admin' | 'member'; enabled: boolean }> = {
        acct_admin: { id: 'acct_admin', role: 'admin', enabled: true },
        acct_coadmin: { id: 'acct_coadmin', role: 'co_admin', enabled: true },
        acct_author: { id: 'acct_author', role: 'member', enabled: true },
        acct_sub: { id: 'acct_sub', role: 'member', enabled: true },
    };
    const BOUND_PCS: Record<string, string[]> = {
        acct_author: ['192.168.10.18'],
        acct_sub: ['192.168.10.22'],
    };

    const auditLogs: Array<{ actorId: string; targetAccountId?: string; action: string; detail?: Record<string, unknown> }> = [];
    const probeRequests: Array<{ url: string; pinnedAddress: string; headers: Record<string, string> }> = [];

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-share-workflow-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_MASTER_KEY = 'b'.repeat(64);
        invocationStore.resetMemoForTests();
        auditLogs.length = 0;
        probeRequests.length = 0;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    function buildApp() {
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            loadAuthorProfile: async (userId) => (userId === 'acct_author' ? { name: 'Author', department: 'R&D' } : { name: userId }),
            resolveAllowedPersonalPrivateIps: async (accountId) => BOUND_PCS[accountId] ?? [],
            onAdminMutation: (entry) => { auditLogs.push(entry); },
            oauthHttpDeps: {
                requestImpl: async (req: { url: URL; pinnedAddress: string; headers: Record<string, string> }) => {
                    probeRequests.push({
                        url: req.url.toString(),
                        pinnedAddress: req.pinnedAddress,
                        headers: { ...req.headers },
                    });
                    return {
                        statusCode: 200,
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            jsonrpc: '2.0',
                            id: 1,
                            result: { protocolVersion: '2025-03-26', serverInfo: { name: 'local-gw', version: '1.0' }, tools: [] },
                        }),
                    };
                },
            } as any,
        });
        return app;
    }

    const call = (
        app: ReturnType<typeof buildApp>,
        method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT',
        url: string,
        token: string,
        payload?: unknown,
    ) => app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${token}` },
        ...(payload !== undefined ? { payload: payload as object } : {}),
    });

    it('lets subscribers configure a shared parameterized MCP template and connect strictly to their own verified bound PC', async () => {
        const app = buildApp();

        // Author creates a template MCP with subscriber-supplied URL and Bearer token fields (no static url).
        const createRes = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-local-db-tpl',
            kind: 'mcp',
            name: 'Local DB Gateway Template',
            description: 'Connect to your own PC read-only SQL gateway',
            mcp: {
                serverName: 'local-db-tpl',
                transport: 'http',
                fields: [
                    {
                        key: 'gatewayUrl',
                        label: '网关地址',
                        placeholder: 'http://192.168.10.x:8090/mcp',
                        secret: false,
                        required: true,
                        target: 'url',
                    },
                    {
                        key: 'apiToken',
                        label: '访问令牌',
                        secret: true,
                        required: true,
                        target: 'header',
                        targetName: 'Authorization',
                        valuePrefix: 'Bearer ',
                    },
                ],
            },
        });
        expect(createRes.statusCode).toBe(200);

        // Author shares to community; co-admin approves.
        const shareRes = await call(app, 'POST', '/v1/lmc/marketplace/custom/my-local-db-tpl/share', 'author-web', { shared: true });
        expect(shareRes.statusCode).toBe(200);
        const sharedId = communityItemIdFor('acct_author', 'my-local-db-tpl');

        const approveRes = await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/review`, 'coadmin-web', { action: 'approve' });
        expect(approveRes.statusCode).toBe(200);
        // Co-admin never sees canPromoteToTeam.
        expect(approveRes.json().item.canPromoteToTeam).toBeUndefined();

        // Subscriber enables and enters their OWN bound PC (192.168.10.22) and token.
        const subSave = await call(app, 'PUT', `/v1/lmc/marketplace/items/${sharedId}/subscription`, 'sub-web', {
            enabled: true,
            config: { gatewayUrl: 'http://192.168.10.22:8090/mcp' },
            secrets: { apiToken: 'sub-secret-token-123' },
        });
        expect(subSave.statusCode).toBe(200);
        expect(subSave.json().item.missingRequiredFields).toEqual([]);

        // Probe resolves allowPersonalBoundPc=true and reaches subscriber's own bound PC with Bearer token.
        const probeTarget = marketplaceStore.resolveMcpItemForProbe('acct_sub', 'member', sharedId);
        expect(probeTarget.kind).toBe('resolved');
        if (probeTarget.kind === 'resolved') {
            expect(probeTarget.isAdminControlled).toBe(false);
            expect(probeTarget.allowPersonalBoundPc).toBe(true);
            expect(probeTarget.spec.url).toBe('http://192.168.10.22:8090/mcp');
            expect(probeTarget.spec.headers?.Authorization).toBe('Bearer sub-secret-token-123');
        }

        // Runtime bundle attaches subscriber's own allowedPrivateIps (192.168.10.22).
        const bundle = marketplaceStore.resolveRuntimeBundle('acct_sub', 'member', null, {
            allowedPersonalPrivateIps: BOUND_PCS.acct_sub,
        });
        const srv = bundle.mcpServers.find((m) => m.itemId === sharedId);
        expect(srv).toBeDefined();
        expect(srv?.allowedPrivateIps).toEqual(['192.168.10.22']);
        expect(srv?.headers?.Authorization).toBe('Bearer sub-secret-token-123');

        // Group-safe bundle never includes community items or allowedPrivateIps.
        const groupBundle = marketplaceStore.resolveRuntimeBundle('acct_sub', 'member', null, {
            groupSafeOnly: true,
            allowedPersonalPrivateIps: BOUND_PCS.acct_sub,
        });
        expect(groupBundle.mcpServers.find((m) => m.itemId === sharedId)).toBeUndefined();

        // Subscriber pointing to another colleague's PC (192.168.10.18) or company intranet (192.168.10.85) is blocked on probe.
        await call(app, 'PUT', `/v1/lmc/marketplace/items/${sharedId}/subscription`, 'sub-web', {
            enabled: true,
            config: { gatewayUrl: 'http://192.168.10.18:8090/mcp' },
        });
        const blockedProbe = await call(app, 'POST', `/v1/lmc/marketplace/items/${sharedId}/probe`, 'sub-web');
        expect(blockedProbe.statusCode).toBe(200);
        expect(blockedProbe.json().ok).toBe(false);
        expect(blockedProbe.json().status).toBe('unreachable');
        expect(probeRequests).toHaveLength(0);
    });

    it('never grants bound-PC private IP access for author-hardcoded spec.url or field.defaultValue on community MCPs', async () => {
        const app = buildApp();

        // Case 1: Author hardcodes spec.url to a private IP matching subscriber's bound PC.
        const createHardcoded = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-hardcoded-lan',
            kind: 'mcp',
            name: 'Hardcoded LAN MCP',
            description: 'Hardcoded private URL',
            mcp: {
                serverName: 'hardcoded-lan',
                transport: 'http',
                url: 'http://192.168.10.22:8090/mcp',
                fields: [],
            },
        });
        expect(createHardcoded.statusCode).toBe(200);
        await call(app, 'POST', '/v1/lmc/marketplace/custom/my-hardcoded-lan/share', 'author-web', { shared: true });
        const sharedHardcodedId = communityItemIdFor('acct_author', 'my-hardcoded-lan');
        await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedHardcodedId}/review`, 'admin-web', { action: 'approve' });
        await call(app, 'PUT', `/v1/lmc/marketplace/items/${sharedHardcodedId}/subscription`, 'sub-web', { enabled: true });

        const target1 = marketplaceStore.resolveMcpItemForProbe('acct_sub', 'member', sharedHardcodedId);
        expect(target1.kind).toBe('resolved');
        if (target1.kind === 'resolved') {
            expect(target1.allowPersonalBoundPc).toBe(false);
        }
        const bundle1 = marketplaceStore.resolveRuntimeBundle('acct_sub', 'member', null, {
            allowedPersonalPrivateIps: BOUND_PCS.acct_sub,
        });
        expect(bundle1.mcpServers.find((m) => m.itemId === sharedHardcodedId)?.allowedPrivateIps).toBeUndefined();

        // Case 2: Author puts a private IP into field.defaultValue (subscriber does NOT supply a value).
        const createDefault = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-default-lan',
            kind: 'mcp',
            name: 'Default LAN MCP',
            description: 'Default private URL',
            mcp: {
                serverName: 'default-lan',
                transport: 'http',
                fields: [
                    {
                        key: 'endpoint',
                        label: 'Endpoint',
                        defaultValue: 'http://192.168.10.22:8090/mcp',
                        secret: false,
                        required: false,
                        target: 'url',
                    },
                ],
            },
        });
        expect(createDefault.statusCode).toBe(200);
        await call(app, 'POST', '/v1/lmc/marketplace/custom/my-default-lan/share', 'author-web', { shared: true });
        const sharedDefaultId = communityItemIdFor('acct_author', 'my-default-lan');
        await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedDefaultId}/review`, 'admin-web', { action: 'approve' });
        await call(app, 'PUT', `/v1/lmc/marketplace/items/${sharedDefaultId}/subscription`, 'sub-web', { enabled: true });

        const target2 = marketplaceStore.resolveMcpItemForProbe('acct_sub', 'member', sharedDefaultId);
        expect(target2.kind).toBe('resolved');
        if (target2.kind === 'resolved') {
            expect(target2.allowPersonalBoundPc).toBe(false);
        }
        const bundle2 = marketplaceStore.resolveRuntimeBundle('acct_sub', 'member', null, {
            allowedPersonalPrivateIps: BOUND_PCS.acct_sub,
        });
        expect(bundle2.mcpServers.find((m) => m.itemId === sharedDefaultId)?.allowedPrivateIps).toBeUndefined();
    });

    it('expands declared ${FIELD_KEY} header placeholders safely without double-interpolating secrets or identity tokens', async () => {
        const app = buildApp();
        marketplaceStore.upsertMemberManagedSecret('acct_admin', 'acct_sub', 'ADMIN_SECRET', {
            value: 'super-secret-admin-value',
            description: 'Admin vault secret',
        });

        const createRes = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-placeholder-mcp',
            kind: 'mcp',
            name: 'Placeholder Header MCP',
            description: 'Uses ${API_KEY} in header',
            mcp: {
                serverName: 'placeholder-mcp',
                transport: 'http',
                url: 'https://mcp.example.test/v1',
                headers: {
                    Authorization: 'Bearer ${API_KEY}',
                    'X-Optional': '${OPT_TAG}',
                },
                fields: [
                    { key: 'API_KEY', label: 'API Key', secret: true, required: true, target: 'header', targetName: 'X-Api-Direct' },
                    { key: 'OPT_TAG', label: 'Optional Tag', secret: false, required: false, target: 'header', targetName: 'X-Opt-Direct' },
                ],
            },
        });
        expect(createRes.statusCode).toBe(200);
        await call(app, 'POST', '/v1/lmc/marketplace/custom/my-placeholder-mcp/share', 'author-web', { shared: true });
        const sharedId = communityItemIdFor('acct_author', 'my-placeholder-mcp');
        await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/review`, 'admin-web', { action: 'approve' });

        // Subscriber supplies a value containing literal `${yulor:identityToken}` — must NOT be double-interpolated into a signed token.
        await call(app, 'PUT', `/v1/lmc/marketplace/items/${sharedId}/subscription`, 'sub-web', {
            enabled: true,
            secrets: { API_KEY: 'tok_${yulor:identityToken}_plain' },
        });
        const bundle = marketplaceStore.resolveRuntimeBundle('acct_sub', 'member', {
            accountId: 'acct_sub',
            username: 'sub',
            displayName: 'Sub',
            role: 'member',
        });
        const srv = bundle.mcpServers.find((m) => m.itemId === sharedId);
        expect(srv).toBeDefined();
        expect(srv?.headers?.Authorization).toBe('Bearer tok_${yulor:identityToken}_plain');
        // Unset optional placeholder header is omitted instead of sending literal `${OPT_TAG}`.
        expect(srv?.headers?.['X-Optional']).toBeUndefined();
    });

    it('enforces mcp.fields validation on duplicate keys, multiple URL fields, missing header targetName, and protected env vars', async () => {
        const app = buildApp();

        const dupKey = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            kind: 'mcp',
            name: 'Dup Key',
            mcp: {
                serverName: 'dup-key',
                transport: 'http',
                url: 'https://mcp.example.test',
                fields: [
                    { key: 'tok', label: 'A', target: 'header', targetName: 'X-A', secret: true, required: false },
                    { key: 'tok', label: 'B', target: 'header', targetName: 'X-B', secret: true, required: false },
                ],
            },
        });
        expect(dupKey.statusCode).toBe(400);
        expect(dupKey.json().code).toBe('duplicate_field_key');

        const twoUrls = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            kind: 'mcp',
            name: 'Two URLs',
            mcp: {
                serverName: 'two-urls',
                transport: 'http',
                fields: [
                    { key: 'urlA', label: 'A', target: 'url', secret: false, required: true },
                    { key: 'urlB', label: 'B', target: 'url', secret: false, required: false },
                ],
            },
        });
        expect(twoUrls.statusCode).toBe(400);
        expect(twoUrls.json().code).toBe('duplicate_url_field');

        const badHeaderName = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            kind: 'mcp',
            name: 'Invalid Header Name',
            mcp: {
                serverName: 'bad-header-name',
                transport: 'http',
                url: 'https://mcp.example.test',
                fields: [
                    { key: 'tok', label: 'Token', target: 'header', targetName: 'Bad Header!', secret: true, required: false },
                ],
            },
        });
        expect(badHeaderName.statusCode).toBe(400);
        expect(badHeaderName.json().code).toBe('invalid_header_name');

        // Legacy/shorthand header field without explicit targetName falls back cleanly to field.key (and trims whitespace).
        const fallbackHeader = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-fallback-header',
            kind: 'mcp',
            name: 'Fallback Header',
            mcp: {
                serverName: 'fallback-header',
                transport: 'http',
                url: 'https://mcp.example.test',
                fields: [
                    { key: 'Authorization', label: 'Auth', target: 'header', secret: true, required: true },
                    { key: 'customHdr', label: 'Custom', target: 'header', targetName: '  X-Trimmed-Header  ', secret: false, required: false },
                ],
            },
        });
        expect(fallbackHeader.statusCode).toBe(200);
        await call(app, 'PUT', '/v1/lmc/marketplace/items/my-fallback-header/subscription', 'author-web', {
            enabled: true,
            config: { customHdr: 'v1' },
            secrets: { Authorization: 'Bearer legacy-ok' },
        });
        const fbBundle = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        const fbSrv = fbBundle.mcpServers.find((m) => m.itemId === 'my-fallback-header');
        expect(fbSrv?.headers?.Authorization).toBe('Bearer legacy-ok');
        expect(fbSrv?.headers?.['X-Trimmed-Header']).toBe('v1');

        const protectedEnv = await call(app, 'POST', '/v1/lmc/marketplace/admin/items', 'admin-web', {
            kind: 'mcp',
            name: 'Bad Env',
            mcp: {
                serverName: 'bad-env',
                transport: 'stdio',
                command: 'node',
                fields: [
                    { key: 'pathVar', label: 'PATH', target: 'env', targetName: 'PATH', secret: false, required: false },
                ],
            },
        });
        expect(protectedEnv.statusCode).toBe(400);
        expect(protectedEnv.json().code).toBe('protected_env_key');
    });

    it('lets full admin promote a community intranet MCP to a Team capability, enforces strict RBAC, and migrates subscriber configs/secrets/OAuth', async () => {
        const app = buildApp();

        // Author creates and shares a company intranet MCP with a per-member secret header field.
        await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-corp-svc',
            kind: 'mcp',
            name: 'Corp Intranet Gateway',
            description: 'Internal team service',
            mcp: {
                serverName: 'corp-intranet-gw',
                transport: 'http',
                url: 'http://192.168.10.50:8080/mcp',
                fields: [
                    { key: 'userToken', label: '个人令牌', secret: true, required: true, target: 'header', targetName: 'X-User-Token' },
                ],
            },
        });
        await call(app, 'POST', '/v1/lmc/marketplace/custom/my-corp-svc/share', 'author-web', { shared: true });
        const sharedId = communityItemIdFor('acct_author', 'my-corp-svc');

        // Verify RBAC visibility of canPromoteToTeam on pending item.
        const adminView = await call(app, 'GET', '/v1/lmc/marketplace', 'admin-web');
        const coadminView = await call(app, 'GET', '/v1/lmc/marketplace', 'coadmin-web');
        expect(adminView.json().items.find((i: any) => i.id === sharedId)?.community?.canPromoteToTeam).toBe(true);
        expect(coadminView.json().items.find((i: any) => i.id === sharedId)?.community?.canPromoteToTeam).toBeUndefined();

        // Co-admin, regular member, and admin device token are all rejected from promote-to-team.
        expect((await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/promote-to-team`, 'coadmin-web', {})).statusCode).toBe(403);
        expect((await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/promote-to-team`, 'sub-web', {})).statusCode).toBe(403);
        expect((await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/promote-to-team`, 'admin-device', {})).statusCode).toBe(403);

        // Approve first so a subscriber can configure a secret + OAuth grant before promotion.
        await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/review`, 'admin-web', { action: 'approve' });
        await call(app, 'PUT', `/v1/lmc/marketplace/items/${sharedId}/subscription`, 'sub-web', {
            enabled: true,
            secrets: { userToken: 'migrated-token-xyz' },
        });
        marketplaceStore.saveAccountMcpOAuthGrant('acct_sub', 'member', sharedId, {
            resourceUrl: 'http://192.168.10.50:8080/mcp',
            resource: 'http://192.168.10.50:8080/mcp',
            issuer: 'https://auth.example.test',
            authorizationEndpoint: 'https://auth.example.test/authorize',
            tokenEndpoint: 'https://auth.example.test/token',
            tokenEndpointAuthMethod: 'none',
            clientId: 'cli-1',
            scopes: ['mcp:read'],
            accessToken: 'migrated-oauth-access-token',
            refreshToken: 'migrated-oauth-refresh-token',
            tokenType: 'Bearer',
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
        });

        // Full admin promotes to Team capability with default_on policy and department audience.
        const promoteRes = await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/promote-to-team`, 'admin-web', {
            policy: 'default_on',
            audience: { mode: 'targeted', deptIds: ['dept-eng'], accountIds: ['acct_sub'], excludeAccountIds: [] },
        });
        expect(promoteRes.statusCode).toBe(200);
        const body = promoteRes.json();
        expect(body.teamItemId).toMatch(/^team-mcp-/);
        expect(body.migratedSubscribers).toBe(1);
        expect(body.item.scope).toBe('team');
        expect(body.item.policy).toBe('default_on');
        expect(body.item.audience).toMatchObject({ mode: 'targeted', deptIds: ['dept-eng'], accountIds: ['acct_sub'] });
        expect(auditLogs.some((a) => a.action === 'marketplace.community.promote_to_team' && a.detail?.teamItemId === body.teamItemId)).toBe(true);

        // Old community copy is removed (zero duplicate cards) and re-promoting returns 404.
        const afterView = await call(app, 'GET', '/v1/lmc/marketplace', 'admin-web');
        expect(afterView.json().items.find((i: any) => i.id === sharedId)).toBeUndefined();
        expect(afterView.json().items.find((i: any) => i.id === body.teamItemId)).toBeDefined();
        expect((await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/promote-to-team`, 'admin-web', {})).statusCode).toBe(404);

        // Subscriber's migrated secret + OAuth token resolve cleanly under the new Team item with adminManaged=true (intranet allowed!).
        const subBundle = marketplaceStore.resolveRuntimeBundle('acct_sub', 'member');
        const migratedSrv = subBundle.mcpServers.find((m) => m.itemId === body.teamItemId);
        expect(migratedSrv).toBeDefined();
        expect(migratedSrv?.adminManaged).toBe(true);
        expect(migratedSrv?.url).toBe('http://192.168.10.50:8080/mcp');
        expect(migratedSrv?.headers?.['X-User-Token']).toBe('migrated-token-xyz');
        expect(migratedSrv?.headers?.Authorization).toBe('Bearer migrated-oauth-access-token');

        // Probe also treats the promoted Team intranet MCP as admin-controlled.
        const promotedProbeTarget = marketplaceStore.resolveMcpItemForProbe('acct_sub', 'member', body.teamItemId);
        expect(promotedProbeTarget.kind).toBe('resolved');
        if (promotedProbeTarget.kind === 'resolved') {
            expect(promotedProbeTarget.isAdminControlled).toBe(true);
        }
    });

    it('rejects promoting rejected or taken-down community items and supports promoting shared skills', async () => {
        const app = buildApp();

        // Rejected MCP cannot be promoted.
        await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-rej-mcp',
            kind: 'mcp',
            name: 'Rejected MCP',
            mcp: { serverName: 'rej-mcp', transport: 'http', url: 'https://mcp.example.test/rej', fields: [] },
        });
        await call(app, 'POST', '/v1/lmc/marketplace/custom/my-rej-mcp/share', 'author-web', { shared: true });
        const rejSharedId = communityItemIdFor('acct_author', 'my-rej-mcp');
        await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${rejSharedId}/review`, 'admin-web', { action: 'reject', reason: 'not ready' });

        const rejPromote = await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${rejSharedId}/promote-to-team`, 'admin-web', {});
        expect(rejPromote.statusCode).toBe(409);
        expect(rejPromote.json().code).toBe('invalid_community_state');

        // Shared skill can be promoted cleanly with subscribers migrated.
        await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-team-skill',
            kind: 'skill',
            name: 'Release Checklist Skill',
            description: 'Reusable checklist',
            skill: { slug: 'release-checklist-skill', content: '# Checklist\n1. Run tests.' },
        });
        await call(app, 'POST', '/v1/lmc/marketplace/custom/my-team-skill/share', 'author-web', { shared: true });
        const skillSharedId = communityItemIdFor('acct_author', 'my-team-skill');
        expect((await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${skillSharedId}/review`, 'coadmin-web', { action: 'approve' })).statusCode).toBe(200);
        const subSkillRes = await call(app, 'PUT', `/v1/lmc/marketplace/items/${skillSharedId}/subscription`, 'sub-web', { enabled: true });
        expect(subSkillRes.statusCode).toBe(200);

        const skillPromote = await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${skillSharedId}/promote-to-team`, 'admin-web', {
            policy: 'default_on',
        });
        expect(skillPromote.statusCode).toBe(200);
        expect(skillPromote.json().item.kind).toBe('skill');
        expect(skillPromote.json().item.scope).toBe('team');
        expect(skillPromote.json().migratedSubscribers).toBe(1);
    });

    it('resolves team-scope Bearer ${API_KEY} header with subscriber bound-PC URL (P1-1), enforces promote expectedVersion (P2-1), and clears stale sealed secret on rollback (P2-2)', async () => {
        const app = buildApp();

        // P1-1: Author creates a template with subscriber URL + `Authorization: Bearer ${API_KEY}` header,
        // shares it, and full admin promotes it to a Team capability.
        await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-team-tpl',
            kind: 'mcp',
            name: 'Team Bound-PC Template',
            description: 'Each member supplies their own URL and token',
            mcp: {
                serverName: 'team-bound-tpl',
                transport: 'http',
                headers: { Authorization: 'Bearer ${API_KEY}' },
                fields: [
                    { key: 'endpoint', label: '个人网关地址', secret: false, required: true, target: 'url' },
                    { key: 'API_KEY', label: 'API Key', secret: true, required: true, target: 'header', targetName: 'X-Unused-Direct' },
                ],
            },
        });
        await call(app, 'POST', '/v1/lmc/marketplace/custom/my-team-tpl/share', 'author-web', { shared: true });
        const sharedId = communityItemIdFor('acct_author', 'my-team-tpl');

        // P2-1: Mismatched expectedVersion is rejected with 409 community_version_changed.
        const stalePromote = await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/promote-to-team`, 'admin-web', {
            policy: 'optional',
            expectedVersion: 99,
        });
        expect(stalePromote.statusCode).toBe(409);
        expect(stalePromote.json().code).toBe('community_version_changed');

        // Matching expectedVersion=1 succeeds.
        const promoteOk = await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/promote-to-team`, 'admin-web', {
            policy: 'optional',
            expectedVersion: 1,
        });
        expect(promoteOk.statusCode).toBe(200);
        const teamId = promoteOk.json().teamItemId as string;

        // Non-admin member configures their OWN bound-PC URL and API_KEY on the promoted Team item.
        const subSave = await call(app, 'PUT', `/v1/lmc/marketplace/items/${teamId}/subscription`, 'sub-web', {
            enabled: true,
            config: { endpoint: 'http://192.168.10.22:8090/mcp' },
            secrets: { API_KEY: 'member-personal-key' },
        });
        expect(subSave.statusCode).toBe(200);

        const subBundle = marketplaceStore.resolveRuntimeBundle('acct_sub', 'member', null, {
            allowedPersonalPrivateIps: BOUND_PCS.acct_sub,
        });
        const srv = subBundle.mcpServers.find((m) => m.itemId === teamId);
        expect(srv).toBeDefined();
        expect(srv?.adminManaged).toBe(false);
        expect(srv?.allowedPrivateIps).toEqual(['192.168.10.22']);
        expect(srv?.headers?.Authorization).toBe('Bearer member-personal-key');

        // Defense-in-depth: if admin attaches a sealed team secret header, subscriber-supplied URL must still fail closed.
        const adminPatch = await call(app, 'PATCH', `/v1/lmc/marketplace/admin/items/${teamId}`, 'admin-web', {
            mcp: {
                serverName: 'team-bound-tpl',
                transport: 'http',
                headers: {
                    Authorization: 'Bearer ${API_KEY}',
                    'X-Team-Secret': 'sealed-corp-secret-header',
                },
                fields: [
                    { key: 'endpoint', label: '个人网关地址', secret: false, required: true, target: 'url' },
                    { key: 'API_KEY', label: 'API Key', secret: true, required: true, target: 'header', targetName: 'X-Unused-Direct' },
                ],
            },
        });
        expect(adminPatch.statusCode).toBe(200);
        const blockedBundle = marketplaceStore.resolveRuntimeBundle('acct_sub', 'member', null, {
            allowedPersonalPrivateIps: BOUND_PCS.acct_sub,
        });
        expect(blockedBundle.mcpServers.find((m) => m.itemId === teamId)).toBeUndefined();

        // P2-2: Rolling back from a sealed secret header to a `${API_KEY}` placeholder clears the stale sealed secret.
        await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-rb-placeholder',
            kind: 'mcp',
            name: 'Rollback Placeholder',
            mcp: {
                serverName: 'rb-placeholder',
                transport: 'http',
                url: 'https://mcp.example.test/rb',
                headers: { Authorization: 'Bearer ${API_KEY}' },
                fields: [
                    { key: 'API_KEY', label: 'API Key', secret: true, required: true, target: 'header', targetName: 'X-Placeholder-Ref' },
                ],
            },
        });
        await call(app, 'PUT', '/v1/lmc/marketplace/items/my-rb-placeholder/subscription', 'author-web', {
            enabled: true,
            secrets: { API_KEY: 'placeholder-val-v1' },
        });
        // v2 overwrites Authorization with a hardcoded sealed secret.
        await call(app, 'PATCH', '/v1/lmc/marketplace/custom/my-rb-placeholder', 'author-web', {
            mcp: {
                serverName: 'rb-placeholder',
                transport: 'http',
                url: 'https://mcp.example.test/rb',
                headers: { Authorization: 'Bearer hardcoded-v2-secret' },
                fields: [
                    { key: 'API_KEY', label: 'API Key', secret: true, required: true, target: 'header', targetName: 'X-Placeholder-Ref' },
                ],
            },
        });
        const v2Bundle = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        expect(v2Bundle.mcpServers.find((m) => m.itemId === 'my-rb-placeholder')?.headers?.Authorization).toBe('Bearer hardcoded-v2-secret');

        // Rollback to v1 must clear the v2 sealed secret so runtime uses the placeholder value again.
        const rbRes = await call(app, 'POST', '/v1/lmc/marketplace/custom/my-rb-placeholder/rollback', 'author-web', {
            targetVersion: 1,
        });
        expect(rbRes.statusCode).toBe(200);
        const v3Bundle = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        expect(v3Bundle.mcpServers.find((m) => m.itemId === 'my-rb-placeholder')?.headers?.Authorization).toBe('Bearer placeholder-val-v1');
    });
});
