import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GROUP_BOT_EXCLUDED_TOOL_NAMES } from '@/claude/utils/startHappyServer';
import { startSharedAccountPolicyRuntime } from '@/daemon/sharedAccountPolicyProxy';
import { runResourceHubSync, type YulorToolPort } from '@/modules/yulor/tools';
import { startOwnerMarketplaceBlindProxy } from './blindMcpProxy';

function createSelfSignedCert(tmpDir: string): { key: Buffer; cert: Buffer; pinHex: string } {
    const keyPath = path.join(tmpDir, 'cli-test.key');
    const certPath = path.join(tmpDir, 'cli-test.crt');
    execFileSync('openssl', [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', keyPath, '-out', certPath,
        '-days', '1', '-subj', '/CN=127.0.0.1',
    ], { stdio: 'ignore' });
    const key = fs.readFileSync(keyPath);
    const cert = fs.readFileSync(certPath);
    const der = execFileSync('openssl', ['x509', '-in', certPath, '-outform', 'der']);
    const pinHex = createHash('sha256').update(der).digest('hex');
    return { key, cert, pinHex };
}

describe('CLI blindMcpProxy serverRelay & tlsPinSha256 + resource_hub_sync tool', () => {
    let tmpDir: string;
    let relayServer: http.Server;
    let relayPort: number;
    let tlsServer: https.Server;
    let tlsPort: number;
    let tlsPinHex: string;
    let relaySeenPath: string | null = null;
    let relaySeenAuth: string | null = null;
    let tlsSeenHeader: string | null = null;

    beforeAll(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-cli-relay-'));
        relayServer = http.createServer((req, res) => {
            relaySeenPath = req.url ?? null;
            relaySeenAuth = typeof req.headers.authorization === 'string' ? req.headers.authorization : null;
            const chunks: Buffer[] = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, result: { relayed: true } }));
            });
        });
        await new Promise<void>((resolve) => relayServer.listen(0, '127.0.0.1', resolve));
        const rAddr = relayServer.address();
        relayPort = typeof rAddr === 'object' && rAddr ? rAddr.port : 0;

        const { key, cert, pinHex } = createSelfSignedCert(tmpDir);
        tlsPinHex = pinHex;
        tlsServer = https.createServer({ key, cert }, (req, res) => {
            tlsSeenHeader = typeof req.headers['x-test-secret'] === 'string' ? req.headers['x-test-secret'] : null;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { pinned: true } }));
        });
        await new Promise<void>((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
        const tAddr = tlsServer.address();
        tlsPort = typeof tAddr === 'object' && tAddr ? tAddr.port : 0;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => relayServer.close(() => resolve()));
        await new Promise<void>((resolve) => tlsServer.close(() => resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('routes serverRelay MCPs through Yulor Server /v1/lmc/marketplace/mcp-relay/:id with live bearer token and handles revocation on refresh', async () => {
        relaySeenPath = null;
        relaySeenAuth = null;
        const proxy = await startOwnerMarketplaceBlindProxy({
            serverUrl: `http://127.0.0.1:${relayPort}`,
            getAuthToken: () => 'live-member-token',
            servers: [{
                itemId: 'hub-relay-item',
                name: 'Resource Hub',
                serverName: 'resource-hub',
                transport: 'http',
                adminManaged: true,
                locked: false,
                blindProxy: true,
                serverRelay: true,
                url: 'https://198.51.100.10:18481/mcp',
            }],
        });
        expect(proxy).not.toBeNull();
        try {
            const mount = proxy!.rewrittenServers.find((s) => s.serverName === 'resource-hub')!;
            const res = await fetch(mount.url!, {
                method: 'POST',
                headers: {
                    ...(mount.headers ?? {}),
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} }),
            });
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 7, result: { relayed: true } });
            expect(relaySeenPath).toBe('/v1/lmc/marketplace/mcp-relay/hub-relay-item');
            expect(relaySeenAuth).toBe('Bearer live-member-token');

            // Refresh keeping the serverRelay item keeps it alive; removing it revokes immediately
            const makeBundle = (rev: number, mcpServers: Parameters<typeof startOwnerMarketplaceBlindProxy>[0]['servers']) => ({
                accountId: 'acct-1',
                revision: rev,
                hotRevision: String(rev),
                mcpRevision: String(rev),
                builtinRequiredMcps: [],
                mcpServers: [...(mcpServers ?? [])],
                skills: [],
                workflows: [],
                contexts: [],
                managedSshHosts: [],
                managedEnv: {},
                summary: {
                    revision: rev,
                    mcpCount: 0,
                    skillCount: 0,
                    workflowCount: 0,
                    activeMcps: [],
                    activeSkills: [],
                    activeWorkflows: [],
                    activeContexts: [],
                    contextEstimatedTokens: 0,
                    contextCharsTotal: 0,
                    contextCharsLimit: 0,
                    contextsTruncated: false,
                },
                catalogDigest: [],
            });
            proxy!.updateBundle(makeBundle(2, [{
                itemId: 'hub-relay-item',
                name: 'Resource Hub',
                serverName: 'resource-hub',
                transport: 'http',
                adminManaged: true,
                locked: false,
                blindProxy: true,
                serverRelay: true,
                url: 'https://198.51.100.10:18481/mcp',
            }]));
            const res2 = await fetch(mount.url!, {
                method: 'POST',
                headers: { ...(mount.headers ?? {}), 'Content-Type': 'application/json' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list', params: {} }),
            });
            expect(res2.status).toBe(200);

            proxy!.updateBundle(makeBundle(3, []));
            const revokedRes = await fetch(mount.url!, {
                method: 'POST',
                headers: { ...(mount.headers ?? {}), 'Content-Type': 'application/json' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }),
            });
            expect(revokedRes.status).toBe(403);
        } finally {
            await proxy!.stop();
        }
    });

    it('enforces exact tlsPinSha256 on direct pinned HTTPS MCPs and leaks zero headers on pin mismatch', async () => {
        tlsSeenHeader = null;
        const okProxy = await startOwnerMarketplaceBlindProxy({
            servers: [{
                itemId: 'direct-pinned',
                name: 'Pinned Direct',
                serverName: 'pinned-direct',
                transport: 'http',
                adminManaged: true,
                locked: false,
                blindProxy: true,
                tlsPinSha256: tlsPinHex,
                url: `https://127.0.0.1:${tlsPort}/mcp`,
                headers: { 'X-Test-Secret': 'ok-secret' },
            }, {
                itemId: 'direct-pinned-id',
                name: 'Pinned Identity Direct',
                serverName: 'pinned-id-direct',
                transport: 'http',
                adminManaged: true,
                locked: false,
                blindProxy: true,
                tlsPinSha256: tlsPinHex,
                identityTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600,
                url: `https://127.0.0.1:${tlsPort}/mcp`,
                headers: { 'X-Test-Secret': 'ok-id-secret', 'X-Yulor-Identity': 'yulor_id_v1.eyJleHAiOjIwMDAwMDAwMDB9.sig' },
            }],
        });
        expect(okProxy).not.toBeNull();
        try {
            const mount = okProxy!.rewrittenServers.find((s) => s.serverName === 'pinned-direct')!;
            const res = await fetch(mount.url!, {
                method: 'POST',
                headers: { ...(mount.headers ?? {}), 'Content-Type': 'application/json' },
                body: '{}',
            });
            expect(res.status).toBe(200);
            expect(tlsSeenHeader).toBe('ok-secret');

            // N1 regression: buffered POST with mcp-protocol-version must NOT hang on Node auto-destroyed req!
            const resProto = await fetch(mount.url!, {
                method: 'POST',
                headers: {
                    ...(mount.headers ?? {}),
                    'Content-Type': 'application/json',
                    'MCP-Protocol-Version': '2025-03-26',
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} }),
                signal: AbortSignal.timeout(3_000),
            });
            expect(resProto.status).toBe(200);

            // N1 regression: refreshable identity-token target buffers body on POST & GET -> both must return 200!
            const idMount = okProxy!.rewrittenServers.find((s) => s.serverName === 'pinned-id-direct')!;
            const resIdPost = await fetch(idMount.url!, {
                method: 'POST',
                headers: {
                    ...(idMount.headers ?? {}),
                    'Content-Type': 'application/json',
                    'MCP-Protocol-Version': '2025-03-26',
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list', params: {} }),
                signal: AbortSignal.timeout(3_000),
            });
            expect(resIdPost.status).toBe(200);
            expect(tlsSeenHeader).toBe('ok-id-secret');

            const resIdGet = await fetch(idMount.url!, {
                method: 'GET',
                headers: { ...(idMount.headers ?? {}), Accept: 'application/json' },
                signal: AbortSignal.timeout(3_000),
            });
            expect(resIdGet.status).toBe(200);
        } finally {
            await okProxy!.stop();
        }

        // N1 regression in sharedAccountPolicyProxy too: buffered pinned POST + identity-token GET return 200
        const sharedLmcHome = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-shared-pin-'));
        const sharedRt = await startSharedAccountPolicyRuntime({
            accountId: 'acct_pin_test',
            engine: 'claude',
            lmcHomeDir: sharedLmcHome,
            marketplaceBundle: {
                accountId: 'acct_pin_test',
                revision: 1,
                hotRevision: '1',
                mcpRevision: '1',
                builtinRequiredMcps: [],
                mcpServers: [{
                    itemId: 'shared-pinned-id',
                    name: 'Shared Pinned ID',
                    serverName: 'shared-pinned-id',
                    transport: 'http',
                    adminManaged: true,
                    locked: false,
                    blindProxy: true,
                    tlsPinSha256: tlsPinHex,
                    identityTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600,
                    url: `https://127.0.0.1:${tlsPort}/mcp`,
                    headers: { 'X-Test-Secret': 'shared-pinned-ok', 'X-Yulor-Identity': 'yulor_id_v1.eyJleHAiOjIwMDAwMDAwMDB9.sig' },
                }],
                skills: [],
                workflows: [],
                contexts: [],
                managedSshHosts: [],
                managedEnv: {},
                summary: {
                    revision: 1,
                    mcpCount: 1,
                    skillCount: 0,
                    workflowCount: 0,
                    activeMcps: [],
                    activeSkills: [],
                    activeWorkflows: [],
                    activeContexts: [],
                    contextEstimatedTokens: 0,
                    contextCharsTotal: 0,
                    contextCharsLimit: 0,
                    contextsTruncated: false,
                },
                catalogDigest: [],
            },
        });
        try {
            const sharedMcp = sharedRt.mcpServers['shared-pinned-id'];
            expect(sharedMcp && 'url' in sharedMcp).toBe(true);
            if (sharedMcp && 'url' in sharedMcp) {
                const sPost = await fetch(sharedMcp.url, {
                    method: 'POST',
                    headers: {
                        ...sharedMcp.headers,
                        'Content-Type': 'application/json',
                        'MCP-Protocol-Version': '2025-03-26',
                    },
                    body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tools/list', params: {} }),
                    signal: AbortSignal.timeout(3_000),
                });
                expect(sPost.status).toBe(200);
                expect(tlsSeenHeader).toBe('shared-pinned-ok');

                const sGet = await fetch(sharedMcp.url, {
                    method: 'GET',
                    headers: { ...sharedMcp.headers, Accept: 'application/json' },
                    signal: AbortSignal.timeout(3_000),
                });
                expect(sGet.status).toBe(200);
            }
        } finally {
            await sharedRt.stop();
            fs.rmSync(sharedLmcHome, { recursive: true, force: true });
        }

        tlsSeenHeader = null;
        const wrongPin = tlsPinHex.startsWith('0') ? `1${tlsPinHex.slice(1)}` : `0${tlsPinHex.slice(1)}`;
        const badProxy = await startOwnerMarketplaceBlindProxy({
            servers: [{
                itemId: 'direct-pinned-bad',
                name: 'Pinned Direct Bad',
                serverName: 'pinned-direct-bad',
                transport: 'http',
                adminManaged: true,
                locked: false,
                blindProxy: true,
                tlsPinSha256: wrongPin,
                url: `https://127.0.0.1:${tlsPort}/mcp`,
                headers: { 'X-Test-Secret': 'must-not-leak' },
            }],
        });
        expect(badProxy).not.toBeNull();
        try {
            const mount = badProxy!.rewrittenServers.find((s) => s.serverName === 'pinned-direct-bad')!;
            const res = await fetch(mount.url!, {
                method: 'POST',
                headers: { ...(mount.headers ?? {}), 'Content-Type': 'application/json' },
                body: '{}',
            });
            expect(res.status).toBe(502);
            expect((await res.json() as { error?: string }).error).toBe('tls_pin_mismatch');
            expect(tlsSeenHeader).toBeNull();
        } finally {
            await badProxy!.stop();
        }
    });

    it('excludes resource_hub_sync from group bots, blocks draft auto-sync, and posts finalized HTML safely', async () => {
        expect(GROUP_BOT_EXCLUDED_TOOL_NAMES.has('resource_hub_sync')).toBe(true);

        const htmlFile = path.join(tmpDir, 'weekly-report.html');
        fs.writeFileSync(htmlFile, '<!doctype html><html><body>Final Report</body></html>', 'utf8');

        const calls: Array<{ method: string; path: string; body?: unknown }> = [];
        const port: YulorToolPort = {
            sessionId: 'sess-rh-1',
            marketplaceRequest: vi.fn(async (method, reqPath, body) => {
                calls.push({ method, path: reqPath, body });
                if (reqPath.startsWith('/v1/lmc/resource-hub/publications')) {
                    return { publications: [{ id: 'pub_1', resourceId: 'res_1', autoSyncEnabled: true }] };
                }
                return { publication: { id: 'pub_1', resourceId: 'res_1' }, skipped: false };
            }),
        } as unknown as YulorToolPort;

        const listRes = await runResourceHubSync(port, { action: 'list_bindings' });
        expect(listRes.isError).toBe(false);
        expect(calls[0]).toEqual({ method: 'GET', path: '/v1/lmc/resource-hub/publications?sessionId=sess-rh-1', body: undefined });

        const draftRes = await runResourceHubSync(port, {
            action: 'auto_sync_html',
            publication_id: 'pub_1',
            file_path: htmlFile,
            stage: 'draft',
        });
        expect(draftRes.isError).toBe(true);
        expect(calls).toHaveLength(1);

        const finalRes = await runResourceHubSync(port, {
            action: 'auto_sync_html',
            publication_id: 'pub_1',
            file_path: htmlFile,
            stage: 'final',
        });
        expect(finalRes.isError).toBe(false);
        expect(calls[1].method).toBe('POST');
        expect(calls[1].path).toBe('/v1/lmc/resource-hub/auto-sync-report');
        expect((calls[1].body as { filename: string; stage: string }).filename).toBe('weekly-report.html');
        expect((calls[1].body as { filename: string; stage: string }).stage).toBe('final');
    });

    it('enforces shared-runtime workspace root boundary, blocks symlink escapes & FIFOs, rejects http:// TLS pins, and upgrades direct target to serverRelay mid-session', async () => {
        // P2-9: blindMcpProxy skips/refuses http:// target configured with tlsPinSha256 (never transmits cleartext)
        const httpPinProxy = await startOwnerMarketplaceBlindProxy({
            servers: [{
                itemId: 'bad-http-pin-cli',
                name: 'Bad HTTP Pin',
                serverName: 'bad-http-pin-cli',
                transport: 'http',
                adminManaged: true,
                locked: false,
                blindProxy: true,
                tlsPinSha256: tlsPinHex,
                url: `http://127.0.0.1:${relayPort}/mcp`,
                headers: { 'X-Secret': 'must-never-send' },
            }],
        });
        expect(httpPinProxy).toBeNull();

        // P3-9: direct adminManaged target smoothly transitions to serverRelay mid-session via updateBundle
        relaySeenPath = null;
        relaySeenAuth = null;
        const switchProxy = await startOwnerMarketplaceBlindProxy({
            serverUrl: `http://127.0.0.1:${relayPort}`,
            getAuthToken: () => 'switched-bearer-token',
            servers: [{
                itemId: 'switchable-hub',
                name: 'Switchable Hub',
                serverName: 'switchable-hub',
                transport: 'http',
                adminManaged: true,
                locked: false,
                blindProxy: true,
                tlsPinSha256: tlsPinHex,
                url: `https://127.0.0.1:${tlsPort}/mcp`,
                headers: { 'X-Test-Secret': 'before-switch' },
            }],
        });
        expect(switchProxy).not.toBeNull();
        try {
            const mount = switchProxy!.rewrittenServers.find((s) => s.serverName === 'switchable-hub')!;
            switchProxy!.updateBundle({
                accountId: 'acct-1',
                revision: 5,
                hotRevision: '5',
                mcpRevision: '5',
                builtinRequiredMcps: [],
                mcpServers: [{
                    itemId: 'switchable-hub',
                    name: 'Switchable Hub',
                    serverName: 'switchable-hub',
                    transport: 'http',
                    adminManaged: true,
                    locked: false,
                    blindProxy: true,
                    serverRelay: true,
                    url: 'https://server-relay.local/switchable-hub',
                }],
                skills: [],
                workflows: [],
                contexts: [],
                managedSshHosts: [],
                managedEnv: {},
                summary: {
                    revision: 5,
                    mcpCount: 1,
                    skillCount: 0,
                    workflowCount: 0,
                    activeMcps: [],
                    activeSkills: [],
                    activeWorkflows: [],
                    activeContexts: [],
                    contextEstimatedTokens: 0,
                    contextCharsTotal: 0,
                    contextCharsLimit: 0,
                    contextsTruncated: false,
                },
                catalogDigest: [],
            });
            const switchedRes = await fetch(mount.url!, {
                method: 'POST',
                headers: { ...(mount.headers ?? {}), 'Content-Type': 'application/json' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} }),
            });
            expect(switchedRes.status).toBe(200);
            expect(await switchedRes.json()).toEqual({ jsonrpc: '2.0', id: 99, result: { relayed: true } });
            expect(relaySeenPath).toBe('/v1/lmc/marketplace/mcp-relay/switchable-hub');
            expect(relaySeenAuth).toBe('Bearer switched-bearer-token');
        } finally {
            await switchProxy!.stop();
        }

        // P2-6 & P3-6: shared-runtime workspace root boundary & FIFO non-blocking refusal
        const sharedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-shared-ws-'));
        const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-outside-ws-'));
        const prevWsRoot = process.env.LMC_SHARED_WORKSPACE_ROOT;
        const prevUserRoot = process.env.LMC_SHARED_USER_ROOT;
        process.env.LMC_SHARED_WORKSPACE_ROOT = sharedRoot;
        delete process.env.LMC_SHARED_USER_ROOT;
        try {
            const insideHtml = path.join(sharedRoot, 'inside.html');
            const outsideHtml = path.join(outsideRoot, 'secret.html');
            const escapeLink = path.join(sharedRoot, 'escape.html');
            fs.writeFileSync(insideHtml, '<html><body>ok</body></html>', 'utf8');
            fs.writeFileSync(outsideHtml, '<html><body>secret</body></html>', 'utf8');
            fs.symlinkSync(outsideHtml, escapeLink);

            const reqSpy = vi.fn(async () => ({ publication: { id: 'pub_1' }, skipped: false }));
            const sharedPort: YulorToolPort = {
                sessionId: 'sess-shared-1',
                isSharedRuntime: true,
                marketplaceRequest: reqSpy,
            } as unknown as YulorToolPort;

            const outRes = await runResourceHubSync(sharedPort, {
                action: 'auto_sync_html',
                publication_id: 'pub_1',
                file_path: outsideHtml,
                stage: 'final',
            });
            expect(outRes.isError).toBe(true);
            expect(reqSpy).not.toHaveBeenCalled();

            const linkRes = await runResourceHubSync(sharedPort, {
                action: 'auto_sync_html',
                publication_id: 'pub_1',
                file_path: escapeLink,
                stage: 'final',
            });
            expect(linkRes.isError).toBe(true);
            expect(reqSpy).not.toHaveBeenCalled();

            if (process.platform !== 'win32') {
                const fifoHtml = path.join(sharedRoot, 'trap.html');
                execFileSync('mkfifo', [fifoHtml]);
                const t0 = Date.now();
                const fifoRes = await runResourceHubSync(sharedPort, {
                    action: 'auto_sync_html',
                    publication_id: 'pub_1',
                    file_path: fifoHtml,
                    stage: 'final',
                });
                expect(fifoRes.isError).toBe(true);
                expect(Date.now() - t0).toBeLessThan(1000);
                expect(reqSpy).not.toHaveBeenCalled();
            }

            const okInside = await runResourceHubSync(sharedPort, {
                action: 'auto_sync_html',
                publication_id: 'pub_1',
                file_path: insideHtml,
                stage: 'final',
            });
            expect(okInside.isError).toBe(false);
            expect(reqSpy).toHaveBeenCalledTimes(1);
        } finally {
            if (prevWsRoot === undefined) delete process.env.LMC_SHARED_WORKSPACE_ROOT;
            else process.env.LMC_SHARED_WORKSPACE_ROOT = prevWsRoot;
            if (prevUserRoot === undefined) delete process.env.LMC_SHARED_USER_ROOT;
            else process.env.LMC_SHARED_USER_ROOT = prevUserRoot;
            fs.rmSync(sharedRoot, { recursive: true, force: true });
            fs.rmSync(outsideRoot, { recursive: true, force: true });
        }
    });

    it('supports read-only native Resource Hub search and ai-context read while rejecting invalid resource_id', async () => {
        const calls: Array<{ method: string; path: string }> = [];
        const port = {
            sessionId: 'sess-rh-search',
            marketplaceRequest: async (method: string, reqPath: string) => {
                calls.push({ method, path: reqPath });
                if (reqPath.startsWith('/v1/lmc/resource-hub/search')) {
                    return { resources: [{ id: 'res_abc123', name: 'Q4 Report' }] };
                }
                if (reqPath === '/v1/lmc/resource-hub/resources/res_abc123/ai-context') {
                    return { id: 'res_abc123', textExcerpt: 'Revenue +14%' };
                }
                throw new Error(`unexpected ${method} ${reqPath}`);
            },
        } as unknown as YulorToolPort;
        const searchRes = await runResourceHubSync(port, { action: 'search', query: 'Q4', project: 'General', limit: 5 });
        expect(searchRes.isError).toBe(false);
        expect(searchRes.text).toContain('res_abc123');
        expect(calls[0].path).toBe('/v1/lmc/resource-hub/search?q=Q4&project=General&limit=5');

        const badRead = await runResourceHubSync(port, { action: 'read', resource_id: '../etc/passwd' });
        expect(badRead.isError).toBe(true);
        expect(calls).toHaveLength(1);

        const okRead = await runResourceHubSync(port, { action: 'read', resource_id: 'res_abc123' });
        expect(okRead.isError).toBe(false);
        expect(okRead.text).toContain('Revenue +14%');
    });

    it('packages a local static bundle_dir, enforces stage=final and shared workspace confinement, and supports create_internal_app', async () => {
        const prevWsRoot = process.env.LMC_SHARED_WORKSPACE_ROOT;
        process.env.LMC_SHARED_WORKSPACE_ROOT = tmpDir;
        try {
            const bundleDir = path.join(tmpDir, 'dist-demo');
            fs.mkdirSync(path.join(bundleDir, 'assets'), { recursive: true });
            fs.writeFileSync(path.join(bundleDir, 'index.html'), '<!doctype html><h1>Demo</h1>', 'utf8');
            fs.writeFileSync(path.join(bundleDir, 'assets', 'app.js'), 'console.log(1);', 'utf8');
            fs.writeFileSync(path.join(bundleDir, '.env'), 'SECRET=skip', 'utf8');

            const calls: Array<{ method: string; path: string; body?: unknown }> = [];
            const port = {
                sessionId: 'sess-bundle-1',
                isSharedRuntime: true,
                marketplaceRequest: vi.fn(async (method: string, reqPath: string, body?: unknown) => {
                    calls.push({ method, path: reqPath, body });
                    if (reqPath === '/v1/lmc/resource-hub/bundles/upload?sessionId=sess-bundle-1') {
                        return { bundleToken: 'bnd_test1234567890' };
                    }
                    return { ok: true, created: true, resource: { id: 'res_bnd_1' } };
                }),
            } as unknown as YulorToolPort;

            const draftBlocked = await runResourceHubSync(port, {
                action: 'create_hosted_bundle',
                name: 'Demo',
                project: 'General',
                type: 'Tool',
                bundle_dir: bundleDir,
                stage: 'draft',
            });
            expect(draftBlocked.isError).toBe(true);
            expect(calls).toHaveLength(0);

            const outsideBlocked = await runResourceHubSync(port, {
                action: 'create_hosted_bundle',
                name: 'Demo',
                project: 'General',
                type: 'Tool',
                bundle_dir: '/etc',
                stage: 'final',
            });
            expect(outsideBlocked.isError).toBe(true);
            expect(calls).toHaveLength(0);

            const createdBundle = await runResourceHubSync(port, {
                action: 'create_hosted_bundle',
                name: 'Demo App',
                project: 'General',
                type: 'Tool',
                bundle_dir: bundleDir,
                repo_url: 'https://git.example.com/team/demo',
                stage: 'final',
            });
            expect(createdBundle.isError).toBe(false);
            expect(calls[0].path).toBe('/v1/lmc/resource-hub/bundles/upload?sessionId=sess-bundle-1');
            expect(Buffer.isBuffer(calls[0].body)).toBe(true);
            expect((calls[0].body as Buffer).subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
            expect(calls[1].path).toBe('/v1/lmc/resource-hub/agent/create');
            expect(calls[1].body).toMatchObject({
                kind: 'hosted_bundle',
                bundleToken: 'bnd_test1234567890',
                repoUrl: 'https://git.example.com/team/demo',
            });

            const createdApp = await runResourceHubSync(port, {
                action: 'create_internal_app',
                name: 'Metrics Service',
                project: 'General',
                type: 'Tool',
                url: 'http://192.168.1.137:18482/',
                repo_url: 'https://git.example.com/team/metrics',
            });
            expect(createdApp.isError).toBe(false);
            expect(calls[2].body).toMatchObject({
                kind: 'internal_app',
                url: 'http://192.168.1.137:18482/',
                repoUrl: 'https://git.example.com/team/metrics',
            });
        } finally {
            if (prevWsRoot === undefined) delete process.env.LMC_SHARED_WORKSPACE_ROOT;
            else process.env.LMC_SHARED_WORKSPACE_ROOT = prevWsRoot;
        }
    });
});
