import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
});
