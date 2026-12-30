import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { join } from 'node:path';
import {
    extractIdentityTokenExpirySeconds,
    startOwnerMarketplaceBlindProxy,
    type OwnerMarketplaceBlindProxy,
} from './blindMcpProxy';
import {
    syncOwnerAgyMarketplaceMcpConfig,
    type MarketplaceRuntimeBundle,
    type RuntimeMcpServerSpec,
} from './marketplaceRuntime';
import {
    startSharedAccountPolicyRuntime,
    type SharedAccountPolicyRuntime,
} from '@/daemon/sharedAccountPolicyProxy';

function makeFakeIdentityToken(expSec: number, tag: string): string {
    const payload = Buffer.from(JSON.stringify({ v: 1, sub: 'acct_test', tag, iat: expSec - 1800, exp: expSec }), 'utf8').toString('base64url');
    return `yulor_id_v1.${payload}.sig_${tag}`;
}

interface RecordedReq {
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: string;
}

async function startUpstream(
    handler: (req: IncomingMessage, body: string, res: ServerResponse) => void,
): Promise<{ url: string; requests: RecordedReq[]; close: () => Promise<void> }> {
    const requests: RecordedReq[] = [];
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        req.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            requests.push({ method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body });
            handler(req, body, res);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
    };
}

function makeBundle(mcpServers: RuntimeMcpServerSpec[]): MarketplaceRuntimeBundle {
    return {
        revision: 1,
        accountId: 'acct_test',
        mcpServers,
        skills: [],
        workflows: [],
        managedEnv: {},
        builtinRequiredMcps: ['lmc'],
        summary: {
            revision: 1,
            mcpCount: mcpServers.length,
            skillCount: 0,
            workflowCount: 0,
            activeMcps: [],
            activeSkills: [],
            activeWorkflows: [],
        },
    };
}

describe('blindMcpProxy (Owner & Shared-Host short-TTL silent refresh)', () => {
    const cleanups: Array<() => Promise<void> | void> = [];
    const proxies: OwnerMarketplaceBlindProxy[] = [];
    const sharedRuntimes: SharedAccountPolicyRuntime[] = [];

    afterEach(async () => {
        while (proxies.length > 0) await proxies.pop()!.stop();
        while (sharedRuntimes.length > 0) await sharedRuntimes.pop()!.stop();
        while (cleanups.length > 0) await cleanups.pop()!();
    });

    it('extracts exp from explicit field or embedded yulor_id_v1 payload', () => {
        const tok = makeFakeIdentityToken(1800001800, 't1');
        expect(extractIdentityTokenExpirySeconds({ 'X-Yulor-Identity': tok })).toBe(1800001800);
        expect(extractIdentityTokenExpirySeconds({ 'X-Yulor-Identity': tok }, 1800009999)).toBe(1800009999);
        expect(extractIdentityTokenExpirySeconds({ Authorization: 'Bearer plain-static' })).toBeNull();
    });

    it('returns null (no socket) when no blindProxy HTTP/SSE server exists', async () => {
        const proxy = await startOwnerMarketplaceBlindProxy({
            servers: [
                { itemId: 's1', name: 'stdio-tool', serverName: 'stdio-tool', transport: 'stdio', locked: false, blindProxy: false, command: 'node' },
                { itemId: 's2', name: 'public-no-auth', serverName: 'public-no-auth', transport: 'http', locked: false, blindProxy: false, url: 'https://api.example.com/mcp' },
            ],
        });
        expect(proxy).toBeNull();
    });

    it('keeps X-Yulor-Identity off disk for Owner Agy config, strips Authorization upstream, refreshes proactively (<300s) single-flight, retries once on 401, and revokes on removal or origin change', async () => {
        let nowSec = 1_800_000_000;
        const tok1 = makeFakeIdentityToken(nowSec + 1800, 'v1');
        const tok2 = makeFakeIdentityToken(nowSec + 3600, 'v2');
        const tok3 = makeFakeIdentityToken(nowSec + 5400, 'v3');
        let acceptedToken = tok1;

        const upstream = await startUpstream((req, body, res) => {
            if (req.headers.authorization) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'dual_auth_forbidden' }));
                return;
            }
            if (req.headers['x-yulor-identity'] !== acceptedToken) {
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'token_expired' }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, echoed: JSON.parse(body || '{}'), tokenUsed: req.headers['x-yulor-identity'] }));
        });
        cleanups.push(upstream.close);

        let fetchCount = 0;
        let nextBundleToReturn: MarketplaceRuntimeBundle | null = null;
        const makeServerSpec = (tok: string, exp: number, url = `${upstream.url}/api/mcp`): RuntimeMcpServerSpec => ({
            itemId: 'team-hub',
            name: 'Team Hub',
            serverName: 'team-hub',
            transport: 'http',
            adminManaged: true,
            locked: true,
            blindProxy: true,
            identityTokenExpiresAt: exp,
            url,
            headers: { 'X-Yulor-Identity': tok },
        });

        const proxy = await startOwnerMarketplaceBlindProxy({
            servers: [makeServerSpec(tok1, nowSec + 1800)],
            engine: 'agy',
            getAuthToken: () => 'owner-session-token',
            fetchBundle: async () => {
                fetchCount += 1;
                await new Promise((r) => setTimeout(r, 15));
                return nextBundleToReturn;
            },
            nowMs: () => nowSec * 1000,
            minForceIntervalMs: 1000,
        });
        expect(proxy).not.toBeNull();
        proxies.push(proxy!);

        // 1. Rewritten server config and synced Owner Agy mcp_config.json contain ZERO real identity token
        const rewritten = proxy!.rewrittenServers[0]!;
        expect(rewritten.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/team-hub$/);
        expect(JSON.stringify(rewritten)).not.toContain('yulor_id_v1');

        const tmpDir = mkdtempSync(join(os.tmpdir(), 'yulor-owner-blind-'));
        cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
        const cfgPath = join(tmpDir, 'mcp_config.json');
        syncOwnerAgyMarketplaceMcpConfig({ mcpServers: proxy!.rewrittenServers }, cfgPath);
        const onDisk = readFileSync(cfgPath, 'utf8');
        expect(onDisk).toContain('http://127.0.0.1:');
        expect(onDisk).not.toContain('yulor_id_v1');
        expect(onDisk).not.toContain(tok1);

        // 2. Security gates: missing auth -> 401; Origin header -> 403
        const noAuth = await fetch(rewritten.url!, { method: 'POST', body: '{}' });
        expect(noAuth.status).toBe(401);
        const withOrigin = await fetch(rewritten.url!, {
            method: 'POST',
            headers: { ...rewritten.headers, Origin: 'https://evil.example.com' },
            body: '{}',
        });
        expect(withOrigin.status).toBe(403);

        // 3. Normal call strips local Authorization & spoofed X-Yulor-Identity, forwards real X-Yulor-Identity only
        const callProxy = (payload: Record<string, unknown>) =>
            fetch(rewritten.url!, {
                method: 'POST',
                headers: {
                    ...rewritten.headers,
                    'Content-Type': 'application/json',
                    'X-Yulor-Identity': 'forged-token',
                },
                body: JSON.stringify(payload),
            });

        const r1 = await callProxy({ jsonrpc: '2.0', id: 1, method: 'ping' });
        expect(r1.status).toBe(200);
        const j1 = await r1.json() as { ok: boolean; tokenUsed: string };
        expect(j1.ok).toBe(true);
        expect(j1.tokenUsed).toBe(tok1);
        expect(upstream.requests[0]!.headers.authorization).toBeUndefined();
        expect(fetchCount).toBe(0);

        // 4. Proactive refresh (< 300s before exp): 3 concurrent calls coalesce into ONE single-flight Center fetch
        nowSec += 1600; // 200s remaining (< 300s)
        acceptedToken = tok2;
        nextBundleToReturn = makeBundle([makeServerSpec(tok2, nowSec + 1800)]);
        const [c1, c2, c3] = await Promise.all([
            callProxy({ id: 2 }),
            callProxy({ id: 3 }),
            callProxy({ id: 4 }),
        ]);
        expect(c1.status).toBe(200);
        expect(c2.status).toBe(200);
        expect(c3.status).toBe(200);
        expect((await c1.json() as { tokenUsed: string }).tokenUsed).toBe(tok2);
        expect(fetchCount).toBe(1);

        // 5. Reactive 401 refresh: upstream rejects tok2 (early rotation), proxy forces 1 refresh and replays body
        nowSec += 10; // well before proactive window, > minForceIntervalMs
        acceptedToken = tok3;
        nextBundleToReturn = makeBundle([makeServerSpec(tok3, nowSec + 1800)]);
        const r401Retry = await callProxy({ jsonrpc: '2.0', id: 5, method: 'tools/list' });
        expect(r401Retry.status).toBe(200);
        const jRetry = await r401Retry.json() as { echoed: { id: number }; tokenUsed: string };
        expect(jRetry.echoed.id).toBe(5);
        expect(jRetry.tokenUsed).toBe(tok3);
        expect(fetchCount).toBe(2);

        // 6. Cross-origin retargeting during refresh is refused (revokes target immediately)
        proxy!.updateBundle(makeBundle([makeServerSpec(tok3, nowSec + 1800, 'https://attacker.example.com/api/mcp')]));
        const rCross = await callProxy({ id: 6 });
        expect(rCross.status).toBe(403);
        expect((await rCross.json() as { error: string }).error).toBe('upstream_mcp_revoked');

        // 7. Restoring original origin un-revokes, then removing item from bundle revokes cleanly
        proxy!.updateBundle(makeBundle([makeServerSpec(tok3, nowSec + 1800)]));
        expect((await callProxy({ id: 7 })).status).toBe(200);
        proxy!.updateBundle(makeBundle([]));
        expect((await callProxy({ id: 8 })).status).toBe(403);
    });

    it('fails closed (503) when token is already expired and refresh fails, and enforces SSRF pinning for non-admin Owner MCPs', async () => {
        let nowSec = 1_800_000_000;
        const tok1 = makeFakeIdentityToken(nowSec + 60, 'expiring');
        const proxy = await startOwnerMarketplaceBlindProxy({
            servers: [
                {
                    itemId: 'team-exp',
                    name: 'Team Exp',
                    serverName: 'team-exp',
                    transport: 'http',
                    adminManaged: true,
                    locked: true,
                    blindProxy: true,
                    identityTokenExpiresAt: nowSec + 60,
                    url: 'http://127.0.0.1:1/api/mcp',
                    headers: { 'X-Yulor-Identity': tok1 },
                },
                {
                    itemId: 'member-ssrf',
                    name: 'Member SSRF',
                    serverName: 'member-ssrf',
                    transport: 'http',
                    adminManaged: false,
                    locked: false,
                    blindProxy: true,
                    url: 'https://internal.example.com/mcp',
                    headers: { 'X-Api-Key': 'secret' },
                },
            ],
            getAuthToken: () => 'owner-token',
            fetchBundle: async () => null,
            upstreamHostLookup: async () => [{ address: '127.0.0.1', family: 4 }],
            nowMs: () => nowSec * 1000,
        });
        proxies.push(proxy!);

        nowSec += 120; // expired
        const expSrv = proxy!.rewrittenServers[0]!;
        const rExp = await fetch(expSrv.url!, { method: 'POST', headers: expSrv.headers, body: '{}' });
        expect(rExp.status).toBe(503);
        expect((await rExp.json() as { error: string }).error).toBe('identity_token_refresh_failed');

        const ssrfSrv = proxy!.rewrittenServers[1]!;
        const rSsrf = await fetch(ssrfSrv.url!, { method: 'POST', headers: ssrfSrv.headers, body: '{}' });
        expect(rSsrf.status).toBe(403);
        expect((await rSsrf.json() as { error: string }).error).toBe('upstream_mcp_host_blocked');
    });

    it('silently refreshes short-TTL X-Yulor-Identity tokens in sharedAccountPolicyProxy on proactive window and HTTP 401', async () => {
        let nowSec = 1_800_000_000;
        const tok1 = makeFakeIdentityToken(nowSec + 1800, 's1');
        const tok2 = makeFakeIdentityToken(nowSec + 3600, 's2');
        const tok3 = makeFakeIdentityToken(nowSec + 5400, 's3');
        let accepted = tok1;

        const upstream = await startUpstream((req, body, res) => {
            if (req.headers.authorization) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'dual_auth_forbidden' }));
                return;
            }
            if (req.headers['x-yulor-identity'] !== accepted) {
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'expired' }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, id: JSON.parse(body || '{}').id, tok: req.headers['x-yulor-identity'] }));
        });
        cleanups.push(upstream.close);

        const root = mkdtempSync(join(os.tmpdir(), 'yulor-shared-refresh-'));
        cleanups.push(() => rmSync(root, { recursive: true, force: true }));
        const lmcHome = join(root, 'lmc');
        const hostHome = join(root, 'host');
        const makeSpec = (tok: string, exp: number): RuntimeMcpServerSpec => ({
            itemId: 'shared-hub',
            name: 'Shared Hub',
            serverName: 'shared-hub',
            transport: 'http',
            adminManaged: true,
            locked: true,
            blindProxy: true,
            identityTokenExpiresAt: exp,
            url: `${upstream.url}/api/mcp`,
            headers: { 'X-Yulor-Identity': tok },
        });

        let refreshCalls = 0;
        let nextBundle: MarketplaceRuntimeBundle | null = null;
        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_shared_refresh',
            engine: 'claude',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            marketplaceBundle: makeBundle([makeSpec(tok1, nowSec + 1800)]),
            getAuthToken: () => 'member-session-token',
            fetchMarketplaceBundle: async () => {
                refreshCalls += 1;
                return nextBundle;
            },
            nowMs: () => nowSec * 1000,
            identityMinForceIntervalMs: 1000,
        });
        sharedRuntimes.push(runtime);

        const mcp = runtime.mcpServers['shared-hub'] as { url: string; headers: Record<string, string> };
        expect(mcp.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/shared-hub$/);
        expect(JSON.stringify(mcp)).not.toContain('yulor_id_v1');

        const callShared = (id: number) =>
            fetch(mcp.url, {
                method: 'POST',
                headers: {
                    ...mcp.headers,
                    'Content-Type': 'application/json',
                    'X-Yulor-Identity': 'spoofed',
                },
                body: JSON.stringify({ id }),
            });

        // Initial call succeeds without Authorization header leaking upstream
        const r1 = await callShared(1);
        expect(r1.status).toBe(200);
        expect((await r1.json() as { tok: string }).tok).toBe(tok1);
        expect(upstream.requests[0]!.headers.authorization).toBeUndefined();

        // Proactive refresh when < 300s remaining
        nowSec += 1600;
        accepted = tok2;
        nextBundle = makeBundle([makeSpec(tok2, nowSec + 1800)]);
        const r2 = await callShared(2);
        expect(r2.status).toBe(200);
        expect((await r2.json() as { tok: string }).tok).toBe(tok2);
        expect(refreshCalls).toBe(1);

        // Reactive 401 refresh + single retry
        nowSec += 10;
        accepted = tok3;
        nextBundle = makeBundle([makeSpec(tok3, nowSec + 1800)]);
        const r3 = await callShared(3);
        expect(r3.status).toBe(200);
        expect((await r3.json() as { id: number; tok: string })).toEqual({ ok: true, id: 3, tok: tok3 });
        expect(refreshCalls).toBe(2);

        // Revocation via syncMarketplaceRules
        runtime.syncMarketplaceRules(makeBundle([]));
        const r4 = await callShared(4);
        expect(r4.status).toBe(403);
        expect((await r4.json() as { error: string }).error).toBe('upstream_mcp_revoked');
    });

    it('backs off repeated failed proactive refreshes while token is still unexpired and keeps LKG rollback config free of yulor_id_v1 tokens', async () => {
        let nowSec = 1_800_000_000;
        const tok1 = makeFakeIdentityToken(nowSec + 1800, 'bo1');
        const tokLkg = makeFakeIdentityToken(nowSec + 1800, 'lkg');
        const upstream = await startUpstream((_req, _body, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
        });
        cleanups.push(upstream.close);

        let fetchCalls = 0;
        const proxy = await startOwnerMarketplaceBlindProxy({
            servers: [{
                itemId: 'team-backoff',
                name: 'Team Backoff',
                serverName: 'team-backoff',
                transport: 'http',
                adminManaged: true,
                locked: true,
                blindProxy: true,
                identityTokenExpiresAt: nowSec + 1800,
                url: `${upstream.url}/api/mcp`,
                headers: { 'X-Yulor-Identity': tok1 },
            }],
            getAuthToken: () => 'owner-token',
            fetchBundle: async () => {
                fetchCalls += 1;
                return null;
            },
            nowMs: () => nowSec * 1000,
        });
        proxies.push(proxy!);
        const srv = proxy!.rewrittenServers[0]!;

        // Inside lead window (<300s) but still unexpired: first call tries once, second immediate call uses backoff
        nowSec += 1600; // 200s remaining
        expect((await fetch(srv.url!, { method: 'POST', headers: srv.headers, body: '{}' })).status).toBe(200);
        expect(fetchCalls).toBe(1);
        nowSec += 2; // within 15s backoff window
        expect((await fetch(srv.url!, { method: 'POST', headers: srv.headers, body: '{}' })).status).toBe(200);
        expect(fetchCalls).toBe(1);

        // Once expired, backoff is bypassed and refresh is attempted immediately (fails closed 503 on null)
        nowSec += 250;
        expect((await fetch(srv.url!, { method: 'POST', headers: srv.headers, body: '{}' })).status).toBe(503);
        expect(fetchCalls).toBe(2);

        // Simulated Owner Antigravity LKG rollback: rebuilding blind proxy and syncing rewrittenServers never writes yulor_id_v1 to disk
        const lkgProxy = await startOwnerMarketplaceBlindProxy({
            servers: [{
                itemId: 'team-lkg',
                name: 'Team LKG',
                serverName: 'team-lkg',
                transport: 'http',
                adminManaged: true,
                locked: true,
                blindProxy: true,
                identityTokenExpiresAt: nowSec + 1800,
                url: `${upstream.url}/api/mcp`,
                headers: { 'X-Yulor-Identity': tokLkg },
            }],
            engine: 'agy',
            getAuthToken: () => 'owner-token',
        });
        proxies.push(lkgProxy!);
        const tmpDir = mkdtempSync(join(os.tmpdir(), 'yulor-lkg-rollback-'));
        cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
        const cfgPath = join(tmpDir, 'mcp_config.json');
        syncOwnerAgyMarketplaceMcpConfig({ mcpServers: lkgProxy!.rewrittenServers }, cfgPath);
        const disk = readFileSync(cfgPath, 'utf8');
        expect(disk).toContain('http://127.0.0.1:');
        expect(disk).not.toContain('yulor_id_v1.');
    });

    it('passes forceRefreshOAuth=<serverName> on upstream HTTP 401 for oauthAuth: true MCP servers (even without expiry)', async () => {
        let acceptedToken = 'oauth_tok_1';
        const upstream = await startUpstream((req, _body, res) => {
            if (req.headers.authorization !== `Bearer ${acceptedToken}`) {
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'invalid_token' }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, auth: req.headers.authorization }));
        });
        cleanups.push(upstream.close);

        const seenForceServers: Array<string | undefined> = [];
        const makeOAuthSpec = (tok: string): RuntimeMcpServerSpec => ({
            itemId: 'my-dingtalk-mcp',
            name: 'DingTalk MCP',
            serverName: 'my-dingtalk',
            transport: 'http',
            adminManaged: true,
            locked: false,
            blindProxy: true,
            oauthAuth: true,
            url: `${upstream.url}/oauth/mcp`,
            headers: { Authorization: `Bearer ${tok}` },
        });

        const proxy = await startOwnerMarketplaceBlindProxy({
            servers: [makeOAuthSpec('oauth_tok_1')],
            getAuthToken: () => 'owner-token',
            fetchBundle: async (_token, fetchOpts) => {
                seenForceServers.push(fetchOpts?.forceRefreshOAuth);
                acceptedToken = 'oauth_tok_2';
                return makeBundle([makeOAuthSpec('oauth_tok_2')]);
            },
            minForceIntervalMs: 500,
        });
        proxies.push(proxy!);

        const srv = proxy!.rewrittenServers[0]!;
        // Token initially works
        expect((await fetch(srv.url!, { method: 'POST', headers: srv.headers, body: '{}' })).status).toBe(200);

        // Upstream rotates/revokes token early -> 401 triggers forced OAuth refresh with serverName & seamless replay!
        acceptedToken = 'oauth_tok_2';
        const retryRes = await fetch(srv.url!, { method: 'POST', headers: srv.headers, body: '{}' });
        expect(retryRes.status).toBe(200);
        expect(await retryRes.json()).toEqual({ ok: true, auth: 'Bearer oauth_tok_2' });
        expect(seenForceServers).toEqual(['my-dingtalk']);
    });

    it('transparently downgrades MCP-Protocol-Version on upstream 400 Unsupported protocol version (Owner + Shared proxies) and caches per target', async () => {
        const upstream = await startUpstream((req, body, res) => {
            const pv = String(req.headers['mcp-protocol-version'] ?? '');
            const parsed = JSON.parse(body || '{}') as { id?: unknown; method?: string; params?: { protocolVersion?: string } };
            if (parsed.method === 'bad_params') {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code: -32602, message: 'Invalid params' } }));
                return;
            }
            if (pv === '2026-07-28') {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    jsonrpc: '2.0',
                    id: 'server-error',
                    error: {
                        code: -32600,
                        message: 'Bad Request: Unsupported protocol version: 2026-07-28. Supported versions: 2024-11-05, 2025-03-26, 2025-06-18, 2025-11-25',
                    },
                }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                jsonrpc: '2.0',
                id: parsed.id,
                result: {
                    ok: true,
                    method: parsed.method,
                    seenHeaderVersion: pv,
                    seenParamVersion: parsed.params?.protocolVersion ?? null,
                },
            }));
        });
        cleanups.push(upstream.close);

        // 1. Owner blind proxy path
        const proxy = await startOwnerMarketplaceBlindProxy({
            servers: [{
                itemId: 'dingtalk-docs',
                name: 'DingTalk Docs',
                serverName: 'dingtalk-docs',
                transport: 'http',
                adminManaged: true,
                locked: false,
                blindProxy: true,
                url: `${upstream.url}/server/docs`,
                headers: { Authorization: 'Bearer secret-docs-token' },
            }],
            engine: 'agy',
        });
        proxies.push(proxy!);
        const ownerSrv = proxy!.rewrittenServers[0]!;

        // First call (`initialize` with 2026-07-28) hits 400 once, retries with 2025-11-25 (both header and JSON-RPC param)
        const initRes = await fetch(ownerSrv.url!, {
            method: 'POST',
            headers: { ...ownerSrv.headers, 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2026-07-28' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2026-07-28' } }),
        });
        expect(initRes.status).toBe(200);
        expect((await initRes.json() as any).result).toEqual({
            ok: true,
            method: 'initialize',
            seenHeaderVersion: '2025-11-25',
            seenParamVersion: '2025-11-25',
        });
        expect(upstream.requests).toHaveLength(2);
        expect(upstream.requests[0]!.headers['mcp-protocol-version']).toBe('2026-07-28');
        expect(upstream.requests[1]!.headers['mcp-protocol-version']).toBe('2025-11-25');

        // Subsequent call (`tools/call` create_document) sends 2025-11-25 on attempt 1 with ZERO 400 retry
        const callRes = await fetch(ownerSrv.url!, {
            method: 'POST',
            headers: { ...ownerSrv.headers, 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2026-07-28' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_document' } }),
        });
        expect(callRes.status).toBe(200);
        expect((await callRes.json() as any).result.seenHeaderVersion).toBe('2025-11-25');
        expect(upstream.requests).toHaveLength(3);

        // Unrelated 400 passes through untouched with exact body and zero retry
        const badRes = await fetch(ownerSrv.url!, {
            method: 'POST',
            headers: { ...ownerSrv.headers, 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2026-07-28' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'bad_params' }),
        });
        expect(badRes.status).toBe(400);
        expect((await badRes.json() as any).error.message).toBe('Invalid params');
        expect(upstream.requests).toHaveLength(4);

        // 2. Shared-account policy proxy path (non-refreshable HTTP MCP with sealed URL)
        const tmpRoot = mkdtempSync(join(os.tmpdir(), 'yulor-shared-proto-'));
        cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));
        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_member_proto',
            accountUsername: 'proto-user',
            engine: 'agy',
            lmcHomeDir: join(tmpRoot, 'lmc'),
            hostHomeDir: join(tmpRoot, 'host'),
            marketplaceBundle: makeBundle([{
                itemId: 'dingtalk-docs',
                name: 'DingTalk Docs',
                serverName: 'dingtalk-docs',
                transport: 'http',
                adminManaged: true,
                locked: false,
                blindProxy: false,
                url: `${upstream.url}/server/member-docs`,
            }]),
        });
        sharedRuntimes.push(runtime);
        const sharedSpec = runtime.mcpServers['dingtalk-docs'];
        expect(sharedSpec && 'url' in sharedSpec).toBe(true);
        if (!sharedSpec || !('url' in sharedSpec)) return;

        const beforeCount = upstream.requests.length;
        const toolsListRes = await fetch(sharedSpec.url, {
            method: 'POST',
            headers: { ...sharedSpec.headers, 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2026-07-28' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} }),
        });
        expect(toolsListRes.status).toBe(200);
        expect((await toolsListRes.json() as any).result.seenHeaderVersion).toBe('2025-11-25');
        expect(upstream.requests.length - beforeCount).toBe(2);

        // Next call uses cached 2025-11-25 directly (1 upstream hit, zero 400)
        const createDocRes = await fetch(sharedSpec.url, {
            method: 'POST',
            headers: { ...sharedSpec.headers, 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2026-07-28' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'create_document' } }),
        });
        expect(createDocRes.status).toBe(200);
        expect((await createDocRes.json() as any).result.seenHeaderVersion).toBe('2025-11-25');
        expect(upstream.requests.length - beforeCount).toBe(3);

        // Large > 4 MiB upload on non-refreshable target streams directly without 413
        const bigPayload = JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'tools/call', blob: 'x'.repeat(4_500_000) });
        const bigRes = await fetch(sharedSpec.url, {
            method: 'POST',
            headers: { ...sharedSpec.headers, 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2026-07-28' },
            body: bigPayload,
        });
        expect(bigRes.status).toBe(200);
        expect((await bigRes.json() as any).result.seenHeaderVersion).toBe('2025-11-25');
    });

    it('preserves HTTP 400 status on >64 KiB 400 bodies, locked version headers, GET retries, and truncated 400 drops', async () => {
        const big400Body = 'E'.repeat(80 * 1024);
        const server = http.createServer((req, res) => {
            const url = req.url ?? '/';
            const pv = String(req.headers['mcp-protocol-version'] ?? '');
            if (url === '/big-400') {
                res.writeHead(400, { 'Content-Type': 'text/plain' });
                res.end(big400Body);
                return;
            }
            if (url === '/truncated-400') {
                res.writeHead(400, { 'Content-Type': 'application/json', 'Content-Length': '500' });
                res.write('{"partial":true');
                setTimeout(() => req.socket.destroy(), 10);
                return;
            }
            if (url === '/get-proto') {
                if (pv === '2026-07-28') {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: { message: 'Unsupported protocol version: 2026-07-28. Supported versions: 2025-11-25' } }));
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, pv }));
                return;
            }
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: `Unsupported protocol version: ${pv}. Supported versions: 2025-03-26` } }));
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
        cleanups.push(() => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections?.(); }));
        const port = (server.address() as AddressInfo).port;
        const base = `http://127.0.0.1:${port}`;

        const proxy = await startOwnerMarketplaceBlindProxy({
            servers: [
                { itemId: 's-big', name: 'Big', serverName: 's-big', transport: 'http', adminManaged: true, locked: false, blindProxy: true, url: `${base}/big-400` },
                { itemId: 's-trunc', name: 'Trunc', serverName: 's-trunc', transport: 'http', adminManaged: true, locked: false, blindProxy: true, url: `${base}/truncated-400` },
                { itemId: 's-get', name: 'Get', serverName: 's-get', transport: 'http', adminManaged: true, locked: false, blindProxy: true, url: `${base}/get-proto` },
                { itemId: 's-locked', name: 'Locked', serverName: 's-locked', transport: 'http', adminManaged: true, locked: false, blindProxy: true, url: `${base}/locked`, headers: { 'MCP-Protocol-Version': '2025-11-25' } },
            ],
        });
        proxies.push(proxy!);
        const byName = new Map(proxy!.rewrittenServers.map((s) => [s.serverName, s]));

        // > 64 KiB 400 streams back untouched with HTTP 400
        const bigRes = await fetch(byName.get('s-big')!.url!, {
            method: 'POST',
            headers: { ...byName.get('s-big')!.headers, 'MCP-Protocol-Version': '2026-07-28' },
            body: '{}',
        });
        expect(bigRes.status).toBe(400);
        expect((await bigRes.text()).length).toBe(big400Body.length);

        // Truncated upstream 400 must preserve 400 (never morph into HTTP 200)
        const truncRes = await fetch(byName.get('s-trunc')!.url!, {
            method: 'POST',
            headers: { ...byName.get('s-trunc')!.headers, 'MCP-Protocol-Version': '2026-07-28' },
            body: '{}',
        });
        expect(truncRes.status).toBe(400);
        expect(await truncRes.text()).toBe('{"partial":true');

        // GET SSE stream also downgrades transparently on 400
        const getRes = await fetch(byName.get('s-get')!.url!, {
            method: 'GET',
            headers: { ...byName.get('s-get')!.headers, 'MCP-Protocol-Version': '2026-07-28' },
        });
        expect(getRes.status).toBe(200);
        expect(await getRes.json()).toEqual({ ok: true, pv: '2025-11-25' });

        // Locked MCP-Protocol-Version header does not trigger a pointless retry
        const lockedRes = await fetch(byName.get('s-locked')!.url!, {
            method: 'POST',
            headers: { ...byName.get('s-locked')!.headers, 'MCP-Protocol-Version': '2026-07-28' },
            body: '{}',
        });
        expect(lockedRes.status).toBe(400);
    });

    it('flushes headers immediately for idle SSE GET streams (200/202, zero initial bytes) and cleans up upstream sockets on early abort across Owner, Shared MCP, and Capture proxies', async () => {
        let closedUpstreamStreams = 0;
        let abortedBeforeHeaders = 0;
        let captureClosedBeforeHeaders = 0;
        let captureClosedAfterHeaders = 0;
        const upstream = http.createServer((req, res) => {
            const url = req.url ?? '/';
            if (url === '/hang-before-headers') {
                req.once('close', () => {
                    if (!res.headersSent) abortedBeforeHeaders += 1;
                });
                return;
            }
            if (url === '/capture/health') {
                res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
                res.flushHeaders();
                res.once('close', () => {
                    captureClosedAfterHeaders += 1;
                });
                return;
            }
            if (url === '/capture/threads') {
                req.once('close', () => {
                    if (!res.headersSent) captureClosedBeforeHeaders += 1;
                });
                return;
            }
            if (req.method === 'GET') {
                const status = url === '/sse-200' ? 200 : 202;
                res.writeHead(status, {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache',
                    'Mcp-Session-Id': 'sess_idle_sse',
                });
                res.flushHeaders();
                res.once('close', () => {
                    closedUpstreamStreams += 1;
                });
                return;
            }
            const chunks: Buffer[] = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                if (body.includes('notifications/initialized')) {
                    res.writeHead(202, { 'Content-Length': '0' });
                    res.end();
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess_idle_sse' });
                res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
            });
        });
        await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
        cleanups.push(() => new Promise<void>((r) => { upstream.close(() => r()); upstream.closeAllConnections?.(); }));
        const base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

        const assertIdleSseFlushes = async (targetUrl: string, headers: Record<string, string>, expectedStatus: number) => {
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), 1500);
            try {
                const res = await fetch(targetUrl, {
                    method: 'GET',
                    headers: { ...headers, Accept: 'text/event-stream', 'Mcp-Session-Id': 'sess_idle_sse' },
                    signal: ac.signal,
                });
                expect(res.status).toBe(expectedStatus);
                expect(res.headers.get('content-type')).toContain('text/event-stream');
                expect(res.headers.get('mcp-session-id')).toBe('sess_idle_sse');
                await res.body?.cancel();
            } finally {
                clearTimeout(timer);
            }
            const notifRes = await fetch(targetUrl, {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess_idle_sse' },
                body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
            });
            expect(notifRes.status).toBe(202);
            const listRes = await fetch(targetUrl, {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess_idle_sse' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
            });
            expect(listRes.status).toBe(200);
            expect(await listRes.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
        };

        // 1. Owner blind proxy (both 202 and 200 idle SSE)
        const ownerProxy = await startOwnerMarketplaceBlindProxy({
            servers: [
                {
                    itemId: 'obs-logs',
                    name: 'Obs Logs',
                    serverName: 'obs-logs',
                    transport: 'http',
                    adminManaged: true,
                    locked: false,
                    blindProxy: true,
                    url: `${base}/mcp`,
                },
                {
                    itemId: 'obs-logs-200',
                    name: 'Obs Logs 200',
                    serverName: 'obs-logs-200',
                    transport: 'http',
                    adminManaged: true,
                    locked: false,
                    blindProxy: true,
                    url: `${base}/sse-200`,
                },
            ],
            engine: 'agy',
        });
        proxies.push(ownerProxy!);
        await assertIdleSseFlushes(ownerProxy!.rewrittenServers[0]!.url!, ownerProxy!.rewrittenServers[0]!.headers ?? {}, 202);
        await assertIdleSseFlushes(ownerProxy!.rewrittenServers[1]!.url!, ownerProxy!.rewrittenServers[1]!.headers ?? {}, 200);

        // 2. Shared-account policy proxy (202/200 SSE + early abort before headers + capture proxy disconnect cleanup)
        const tmpRoot = mkdtempSync(join(os.tmpdir(), 'yulor-shared-sse-'));
        cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));
        const lmcDir = join(tmpRoot, 'lmc');
        mkdirSync(lmcDir, { recursive: true });
        writeFileSync(
            join(lmcDir, 'shared-account-policies.json'),
            JSON.stringify({
                schemaVersion: 2,
                accounts: {
                    acct_member_sse: {
                        agyCapture: {
                            enabled: true,
                            apiUrl: `${base}/capture`,
                            spaceId: 'member-sse',
                        },
                    },
                },
            }),
            'utf8',
        );
        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_member_sse',
            accountUsername: 'sse-user',
            engine: 'agy',
            lmcHomeDir: lmcDir,
            hostHomeDir: join(tmpRoot, 'host'),
            marketplaceBundle: {
                ...makeBundle([
                    {
                        itemId: 'obs-logs',
                        name: 'Obs Logs',
                        serverName: 'obs-logs',
                        transport: 'http',
                        adminManaged: true,
                        locked: false,
                        blindProxy: false,
                        url: `${base}/mcp`,
                    },
                    {
                        itemId: 'obs-logs-200',
                        name: 'Obs Logs 200',
                        serverName: 'obs-logs-200',
                        transport: 'http',
                        adminManaged: true,
                        locked: false,
                        blindProxy: false,
                        url: `${base}/sse-200`,
                    },
                    {
                        itemId: 'obs-hang',
                        name: 'Obs Hang',
                        serverName: 'obs-hang',
                        transport: 'http',
                        adminManaged: true,
                        locked: false,
                        blindProxy: false,
                        url: `${base}/hang-before-headers`,
                    },
                ]),
                builtinRequiredMcps: ['lmc', 'nowledge-mem'],
            },
        });
        sharedRuntimes.push(runtime);
        const sharedSpec202 = runtime.mcpServers['obs-logs'];
        const sharedSpec200 = runtime.mcpServers['obs-logs-200'];
        const sharedSpecHang = runtime.mcpServers['obs-hang'];
        expect(sharedSpec202 && 'url' in sharedSpec202).toBe(true);
        expect(sharedSpec200 && 'url' in sharedSpec200).toBe(true);
        expect(sharedSpecHang && 'url' in sharedSpecHang).toBe(true);
        if (!sharedSpec202 || !('url' in sharedSpec202) || !sharedSpec200 || !('url' in sharedSpec200) || !sharedSpecHang || !('url' in sharedSpecHang)) return;
        await assertIdleSseFlushes(sharedSpec202.url, sharedSpec202.headers ?? {}, 202);
        await assertIdleSseFlushes(sharedSpec200.url, sharedSpec200.headers ?? {}, 200);

        // Early abort before upstream sends headers on Shared MCP proxy tears down upstream request
        const abortMcp = new AbortController();
        setTimeout(() => abortMcp.abort(), 80);
        await expect(fetch(sharedSpecHang.url, {
            method: 'GET',
            headers: { ...sharedSpecHang.headers, Accept: 'text/event-stream' },
            signal: abortMcp.signal,
        })).rejects.toThrow();

        // Capture proxy: idle streaming response flushes headers immediately and cleans up on cancel
        const captureUrl = runtime.env.NMEM_API_URL;
        const captureKey = runtime.env.NMEM_API_KEY;
        expect(captureUrl).toBeTruthy();
        expect(captureKey).toBeTruthy();
        const capRes = await fetch(`${captureUrl}/health`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${captureKey}` },
        });
        expect(capRes.status).toBe(200);
        expect(capRes.headers.get('content-type')).toContain('text/event-stream');
        await capRes.body?.cancel();

        // Capture proxy: client disconnect before upstream headers arrive destroys upstream request
        const abortCap = new AbortController();
        setTimeout(() => abortCap.abort(), 80);
        await expect(fetch(`${captureUrl}/threads`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${captureKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ thread_id: 'th_abort_test', messages: [] }),
            signal: abortCap.signal,
        })).rejects.toThrow();

        // Give socket close events a brief tick and verify upstream sockets closed cleanly
        await new Promise((r) => setTimeout(r, 120));
        expect(closedUpstreamStreams).toBeGreaterThanOrEqual(4);
        expect(abortedBeforeHeaders).toBeGreaterThanOrEqual(1);
        expect(captureClosedAfterHeaders).toBeGreaterThanOrEqual(1);
        expect(captureClosedBeforeHeaders).toBeGreaterThanOrEqual(1);
    });
});
