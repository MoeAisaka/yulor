import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allowsRuntimeHttp, type RuntimeScope } from '../access/runtimeScope';
import type { MarketplaceRuntimeIdentity } from '../marketplace/identityToken';
import { registerMarketplaceRoutes } from '../marketplace/routes';
import { marketplaceStore } from '../marketplace/store';
import { createResourceHubClient } from './client';
import { parseResourceHubConfig, type ResolvedResourceHubConfig } from './config';
import { registerResourceHubRoutes } from './routes';
import { resourceHubStore } from './store';
import {
    formatTlsPinSha256Colon,
    normalizeTlsPinSha256,
    PinnedHttpError,
    pinnedHttpRequest,
} from './tlsPin';

const TEST_SECRET = 'yulor-test-resource-hub-secret-32-bytes-minimum!!';

function createSelfSignedCert(tmpDir: string): { key: Buffer; cert: Buffer; pinHex: string } {
    const keyPath = path.join(tmpDir, 'test.key');
    const certPath = path.join(tmpDir, 'test.crt');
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

describe('resourceHub tlsPin & config', () => {
    let tmpDir: string;
    let server: https.Server;
    let port: number;
    let certPinHex: string;
    let lastReceivedIdentity: string | null = null;

    beforeAll(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-rh-tls-'));
        const { key, cert, pinHex } = createSelfSignedCert(tmpDir);
        certPinHex = pinHex;
        server = https.createServer({ key, cert }, (req, res) => {
            lastReceivedIdentity = typeof req.headers['x-yulor-identity'] === 'string'
                ? req.headers['x-yulor-identity']
                : null;
            const chunks: Buffer[] = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, echo: Buffer.concat(chunks).toString('utf8') }));
            });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('normalizes valid 64-hex / colon-separated pins and rejects malformed pins', () => {
        const colon = formatTlsPinSha256Colon(certPinHex);
        expect(normalizeTlsPinSha256(colon)).toBe(certPinHex);
        expect(normalizeTlsPinSha256(`  ${certPinHex.toUpperCase()}  `)).toBe(certPinHex);
        expect(normalizeTlsPinSha256('short')).toBeNull();
        expect(normalizeTlsPinSha256('z'.repeat(64))).toBeNull();
    });

    it('succeeds on exact self-signed TLS pin match and fails closed BEFORE transmitting headers on mismatch', async () => {
        lastReceivedIdentity = null;
        const okRes = await pinnedHttpRequest(`https://127.0.0.1:${port}/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Yulor-Identity': 'secret-probe-token' },
            body: '{"ping":1}',
            tlsPinSha256: formatTlsPinSha256Colon(certPinHex),
            timeoutMs: 5000,
        });
        expect(okRes.status).toBe(200);
        expect(lastReceivedIdentity).toBe('secret-probe-token');

        // Wrong pin must reject BEFORE sending HTTP request headers on the wire!
        lastReceivedIdentity = null;
        const wrongPin = certPinHex.startsWith('0') ? `1${certPinHex.slice(1)}` : `0${certPinHex.slice(1)}`;
        await expect(pinnedHttpRequest(`https://127.0.0.1:${port}/mcp`, {
            method: 'POST',
            headers: { 'X-Yulor-Identity': 'must-never-leak' },
            body: '{"ping":2}',
            tlsPinSha256: wrongPin,
            timeoutMs: 5000,
        })).rejects.toMatchObject({ code: 'tls_pin_mismatch' });
        expect(lastReceivedIdentity).toBeNull();
    });

    it('fails closed when LMC_RESOURCE_HUB_CONFIG_JSON has a malformed tlsPinSha256', () => {
        expect(parseResourceHubConfig(JSON.stringify({
            webUrl: 'http://192.168.1.137:18481',
            mcpUrl: 'https://192.168.1.137:18481/mcp',
            tlsPinSha256: 'not-a-valid-pin',
        }))).toBeNull();
        const valid = parseResourceHubConfig(JSON.stringify({
            name: 'Team Hub',
            webUrl: 'http://192.168.1.137:18481/',
            mcpUrl: 'https://192.168.1.137:18481/mcp',
            tlsPinSha256: formatTlsPinSha256Colon(certPinHex),
            projects: ['通用', '国内'],
            types: ['分析报告', '常用链接'],
        }));
        expect(valid?.tlsPinSha256).toBe(certPinHex);
        expect(valid?.webUrl).toBe('http://192.168.1.137:18481');
    });
});

describe('resourceHub routes & client E2E', () => {
    let tmpDir: string;
    let prevDataDir: string | undefined;

    interface MockRecord {
        id: string;
        name: string;
        project: string;
        type: string;
        owner: string;
        description: string;
        url: string;
        hosted: boolean;
        updated: string;
        editRevision: string;
        accountRequired?: string;
        lanOnly?: string;
        filename?: string;
        html?: Buffer;
    }

    let remoteDb: Map<string, MockRecord>;
    let remoteSupportsTopics: boolean;
    let ssoExchangeEnabled: boolean;
    let capturedToolArgs: Array<{ name: string; args: Record<string, unknown>; identityHeader: string }>;
    let conflictNotifs: Array<{ accountId: string; sessionId: string; resourceName: string }>;

    const aliceIdentity: MarketplaceRuntimeIdentity = {
        accountId: 'acct-alice',
        username: 'alice',
        displayName: 'Alice',
        role: 'member',
        corpId: 'corp-1',
        unionId: 'union-alice',
        dingtalkUserId: 'dt-alice',
        dingtalkOffboarded: false,
    };

    function revFor(r: MockRecord): string {
        return createHash('sha256')
            .update(`${r.name}|${r.project}|${r.type}|${r.description}|${r.url}|${r.html?.toString('base64') ?? ''}`)
            .digest('hex');
    }

    function buildConfig(): ResolvedResourceHubConfig {
        return parseResourceHubConfig(JSON.stringify({
            name: 'Team Resource Hub',
            webUrl: 'http://hub.internal:18481',
            mcpUrl: 'https://hub.internal:18481/mcp',
            serverName: 'team-resource-hub',
            projects: ['General', 'Domestic'],
            types: ['Report', 'Link'],
            ssoExchangePath: '/api/auth/yulor-sso/exchange',
            ssoLaunchPath: '/auth/yulor/sso',
        }))!;
    }

    async function buildTestApp() {
        const app = Fastify();
        const cfg = buildConfig();
        const requestImpl = async (rawUrl: string | URL, opts: { method: string; headers?: Record<string, string>; body?: Buffer | string }) => {
            const url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);
            const idHeader = opts.headers?.['X-Yulor-Identity'] ?? '';
            if (url.pathname === '/api/auth/yulor-sso/exchange') {
                if (!ssoExchangeEnabled) {
                    return { status: 404, headers: { 'content-type': 'application/json' }, body: Buffer.from('{}') };
                }
                const parsed = JSON.parse(String(opts.body ?? '{}')) as { next?: string };
                return {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                    body: Buffer.from(JSON.stringify({ ticket: 'one_time_ticket_abcdef123456', next: parsed.next })),
                };
            }

            const rpc = JSON.parse(String(opts.body ?? '{}')) as {
                id: string;
                method: string;
                params?: { name?: string; arguments?: Record<string, unknown> };
            };
            if (rpc.method === 'tools/list') {
                const baseCreateProps: Record<string, unknown> = {
                    name: { type: 'string' },
                    project: { type: 'string' },
                    type: { type: 'string' },
                    owner: { type: 'string' },
                    description: { type: 'string' },
                    url: { type: 'string' },
                    accountRequired: { type: 'string' },
                    lanOnly: { type: 'string' },
                    filename: { type: 'string' },
                    htmlBase64: { type: 'string' },
                    ...(remoteSupportsTopics ? { topicId: { type: 'string' }, readScope: { type: 'string' } } : {}),
                };
                const tools: Array<Record<string, unknown>> = [
                    { name: 'search_resources', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
                    { name: 'get_resource', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
                    { name: 'create_link', inputSchema: { type: 'object', properties: baseCreateProps } },
                    { name: 'create_hosted_html', inputSchema: { type: 'object', properties: baseCreateProps } },
                    { name: 'update_resource', inputSchema: { type: 'object', properties: { id: { type: 'string' }, revision: { type: 'string' }, changes: { type: 'object', properties: baseCreateProps } } } },
                    { name: 'replace_hosted_html', inputSchema: { type: 'object', properties: { id: { type: 'string' }, revision: { type: 'string' }, filename: { type: 'string' }, htmlBase64: { type: 'string' }, changes: { type: 'object', properties: baseCreateProps } } } },
                ];
                if (remoteSupportsTopics) {
                    tools.push({ name: 'list_topics', inputSchema: { type: 'object', properties: {} } });
                }
                return {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                    body: Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools } })),
                };
            }

            const toolName = rpc.params?.name ?? '';
            const args = rpc.params?.arguments ?? {};
            capturedToolArgs.push({ name: toolName, args, identityHeader: idHeader });

            const ok = (data: Record<string, unknown>) => ({
                status: 200,
                headers: { 'content-type': 'application/json' },
                body: Buffer.from(JSON.stringify({
                    jsonrpc: '2.0',
                    id: rpc.id,
                    result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data },
                })),
            });
            const toolErr = (msg: string) => ({
                status: 200,
                headers: { 'content-type': 'application/json' },
                body: Buffer.from(JSON.stringify({
                    jsonrpc: '2.0',
                    id: rpc.id,
                    result: { isError: true, content: [{ type: 'text', text: msg }] },
                })),
            });

            if (toolName === 'list_topics') {
                return ok({ topics: [{ id: 'top_growth', name: 'Growth Reports' }] });
            }
            if (toolName === 'search_resources') {
                const q = String(args.query ?? '').toLowerCase();
                const matches = [...remoteDb.values()].filter((r) =>
                    !q || `${r.name} ${r.description} ${r.url} ${r.id}`.toLowerCase().includes(q),
                );
                return ok({ total: matches.length, resources: matches });
            }
            if (toolName === 'get_resource') {
                const rec = remoteDb.get(String(args.id ?? ''));
                if (!rec) return toolErr('资源不存在');
                return ok({
                    resource: rec,
                    ...(rec.hosted && rec.html ? {
                        filename: rec.filename,
                        sha256: createHash('sha256').update(rec.html).digest('hex'),
                        size: rec.html.length,
                    } : {}),
                });
            }
            if (toolName === 'create_hosted_html') {
                // Enforce strict unknown-field check mimicking upstream z.strictObject!
                if (!remoteSupportsTopics && ('topicId' in args || 'readScope' in args || 'downloadScope' in args)) {
                    return toolErr('Unrecognized key(s) in object');
                }
                const html = Buffer.from(String(args.htmlBase64), 'base64');
                const id = `res_${remoteDb.size + 1}`;
                const rec: MockRecord = {
                    id,
                    name: String(args.name),
                    project: String(args.project),
                    type: String(args.type),
                    owner: String(args.owner ?? 'Alice'),
                    description: String(args.description ?? ''),
                    url: `http://hub.internal:18481/viewer/${id}`,
                    hosted: true,
                    updated: '2026-12-26',
                    editRevision: '',
                    filename: String(args.filename),
                    html,
                };
                rec.editRevision = revFor(rec);
                remoteDb.set(id, rec);
                return ok({
                    resource: rec,
                    created: true,
                    sha256: createHash('sha256').update(html).digest('hex'),
                    size: html.length,
                });
            }
            if (toolName === 'create_link') {
                const id = `res_${remoteDb.size + 1}`;
                const rec: MockRecord = {
                    id,
                    name: String(args.name),
                    project: String(args.project),
                    type: String(args.type),
                    owner: String(args.owner ?? 'Alice'),
                    description: String(args.description ?? ''),
                    url: String(args.url),
                    hosted: false,
                    updated: '2026-12-26',
                    editRevision: '',
                };
                rec.editRevision = revFor(rec);
                remoteDb.set(id, rec);
                return ok({ resource: rec });
            }
            if (toolName === 'replace_hosted_html') {
                const rec = remoteDb.get(String(args.id));
                if (!rec) return toolErr('资源不存在');
                if (rec.editRevision !== args.revision) return toolErr('资源有更新，请重新读取后再试');
                const html = Buffer.from(String(args.htmlBase64), 'base64');
                const ch = (args.changes ?? {}) as Record<string, unknown>;
                if (typeof ch.name === 'string') rec.name = ch.name;
                if (typeof ch.description === 'string') rec.description = ch.description;
                rec.filename = String(args.filename);
                rec.html = html;
                rec.editRevision = revFor(rec);
                return ok({
                    resource: rec,
                    revision: rec.editRevision,
                    sha256: createHash('sha256').update(html).digest('hex'),
                    size: html.length,
                });
            }
            if (toolName === 'update_resource') {
                const rec = remoteDb.get(String(args.id));
                if (!rec) return toolErr('资源不存在');
                if (rec.editRevision !== args.revision) return toolErr('资源有更新，请重新读取后再试');
                const ch = (args.changes ?? {}) as Record<string, unknown>;
                if (typeof ch.name === 'string') rec.name = ch.name;
                if (typeof ch.description === 'string') rec.description = ch.description;
                rec.editRevision = revFor(rec);
                return ok({ resource: rec });
            }
            return toolErr(`Unknown tool ${toolName}`);
        };

        registerResourceHubRoutes(app, {
            origin: 'http://yulor.test',
            verifyToken: async (tok) => {
                if (tok === 'web-alice') return { userId: 'acct-alice', kind: 'web' };
                if (tok === 'sess-alice-s1') return { userId: 'acct-alice', kind: 'session', extras: { sessionId: 'sess-1' } };
                if (tok === 'sess-alice-s2') return { userId: 'acct-alice', kind: 'session', extras: { sessionId: 'sess-2' } };
                if (tok === 'web-bob') return { userId: 'acct-bob', kind: 'web' };
                return null;
            },
            loadActor: async (id, tokenKind, extras) => ({
                id,
                role: 'member',
                enabled: true,
                displayName: id === 'acct-alice' ? 'Alice' : 'Bob',
                tokenKind,
                sessionId: (extras as { sessionId?: string } | undefined)?.sessionId ?? null,
            }),
            loadAccountIdentity: async (id) => id === 'acct-alice' ? aliceIdentity : { ...aliceIdentity, accountId: 'acct-bob', dingtalkUserId: 'dt-bob', unionId: 'union-bob' },
            verifySessionOwner: async (accountId, sessionId) => accountId === 'acct-alice' && (sessionId === 'sess-1' || sessionId === 'sess-2'),
            readConfig: () => cfg,
            requestImpl,
            readSecret: () => TEST_SECRET,
            onAutoSyncConflict: (ev) => { conflictNotifs.push(ev); },
        });
        await app.ready();
        return app;
    }

    beforeEach(() => {
        prevDataDir = process.env.LMC_DATA_DIR;
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-rh-routes-'));
        process.env.LMC_DATA_DIR = tmpDir;
        resourceHubStore.resetCacheForTests();
        remoteDb = new Map();
        remoteSupportsTopics = false;
        ssoExchangeEnabled = true;
        capturedToolArgs = [];
        conflictNotifs = [];
    });

    afterEach(() => {
        resourceHubStore.resetCacheForTests();
        if (prevDataDir === undefined) delete process.env.LMC_DATA_DIR;
        else process.env.LMC_DATA_DIR = prevDataDir;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('blocks unauthenticated calls (401) and blocks session tokens from first-time publish (403)', async () => {
        const app = await buildTestApp();
        const unauth = await app.inject({ method: 'GET', url: '/v1/lmc/resource-hub/config' });
        expect(unauth.statusCode).toBe(401);

        const htmlB64 = Buffer.from('<h1>Report</h1>', 'utf8').toString('base64');
        const sessPub = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/publish',
            headers: { authorization: 'Bearer sess-alice-s1' },
            payload: {
                sessionId: 'sess-1',
                messageId: 'm1',
                kind: 'hosted_html',
                name: 'Unauthorized Auto Publish',
                project: 'General',
                type: 'Report',
                filename: 'report.html',
                htmlBase64: htmlB64,
            },
        });
        expect(sessPub.statusCode).toBe(403);
        expect(sessPub.json().error).toBe('web_or_device_required');
        await app.close();
    });

    it('publishes HTML with strict-schema omission, dedupes, guards idempotency, detects online revision conflict, and runs single-report auto-sync safely', async () => {
        const app = await buildTestApp();
        const htmlV1 = Buffer.from('<!doctype html><html><body>v1</body></html>', 'utf8').toString('base64');
        const htmlV2 = Buffer.from('<!doctype html><html><body>v2</body></html>', 'utf8').toString('base64');
        const htmlV3 = Buffer.from('<!doctype html><html><body>v3</body></html>', 'utf8').toString('base64');

        // 1. Config check: upstream does not support topics yet
        const cfgRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/config',
            headers: { authorization: 'Bearer web-alice' },
        });
        expect(cfgRes.statusCode).toBe(200);
        expect(cfgRes.json().supportsTopics).toBe(false);
        expect(cfgRes.json().ssoEnabled).toBe(true);

        // 2a. First publish with unsupported topicId supplied must fail closed (400 unsupported_upstream_field) without writing upstream!
        const unsupportedTopicRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/publish',
            headers: { authorization: 'Bearer web-alice' },
            payload: {
                requestId: 'req-publish-badtopic',
                sessionId: 'sess-1',
                messageId: 'm1',
                kind: 'hosted_html',
                name: 'Q4 Pricing Analysis',
                project: 'General',
                type: 'Report',
                description: 'Initial version',
                filename: 'pricing.html',
                htmlBase64: htmlV1,
                topicId: 'top_growth',
            },
        });
        expect(unsupportedTopicRes.statusCode).toBe(400);
        expect(unsupportedTopicRes.json().error).toBe('unsupported_upstream_field');
        expect(capturedToolArgs.filter((c) => c.name === 'create_hosted_html')).toHaveLength(0);

        // 2b. First publish with supported fields succeeds cleanly
        const pubRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/publish',
            headers: { authorization: 'Bearer web-alice' },
            payload: {
                requestId: 'req-publish-0001',
                sessionId: 'sess-1',
                messageId: 'm1',
                kind: 'hosted_html',
                name: 'Q4 Pricing Analysis',
                project: 'General',
                type: 'Report',
                description: 'Initial version',
                filename: 'pricing.html',
                htmlBase64: htmlV1,
            },
        });
        expect(pubRes.statusCode).toBe(200);
        const pub = pubRes.json().publication;
        expect(pub.resourceId).toBe('res_1');
        expect(pub.autoSyncEnabled).toBe(false);
        expect(pub.lastKnownRevision).toHaveLength(64);
        const createCall = capturedToolArgs.find((c) => c.name === 'create_hosted_html');
        expect(createCall?.args).not.toHaveProperty('topicId');
        expect(createCall?.identityHeader.startsWith('yulor_id_v1.')).toBe(true);

        // 3. Same requestId + same payload returns cached result (no duplicate item created); different payload -> 409!
        const dupSame = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/publish',
            headers: { authorization: 'Bearer web-alice' },
            payload: {
                requestId: 'req-publish-0001',
                sessionId: 'sess-1',
                messageId: 'm1',
                kind: 'hosted_html',
                name: 'Q4 Pricing Analysis',
                project: 'General',
                type: 'Report',
                description: 'Initial version',
                filename: 'pricing.html',
                htmlBase64: htmlV1,
            },
        });
        expect(dupSame.statusCode).toBe(200);
        expect(remoteDb.size).toBe(1);

        const dupDiff = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/publish',
            headers: { authorization: 'Bearer web-alice' },
            payload: {
                requestId: 'req-publish-0001',
                sessionId: 'sess-1',
                messageId: 'm1',
                kind: 'hosted_html',
                name: 'Different Report Name',
                project: 'General',
                type: 'Report',
                filename: 'pricing.html',
                htmlBase64: htmlV1,
            },
        });
        expect(dupDiff.statusCode).toBe(409);
        expect(dupDiff.json().error).toBe('idempotency_conflict');

        // 4. Dedupe check finds same_session_file + similar_title
        const dedupe = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/check-duplicates',
            headers: { authorization: 'Bearer web-alice' },
            payload: { sessionId: 'sess-1', name: 'Q4 Pricing', filename: 'pricing.html' },
        });
        expect(dedupe.statusCode).toBe(200);
        expect(dedupe.json().matches[0]).toMatchObject({
            resourceId: 'res_1',
            matchReason: 'same_session_file',
            publicationId: pub.id,
        });

        // 5. Auto-sync blocked while autoSyncEnabled is false, and blocked for draft stage
        const syncBlocked = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess-alice-s1' },
            payload: {
                publicationId: pub.id,
                sessionId: 'sess-1',
                stage: 'final',
                filename: 'pricing.html',
                htmlBase64: htmlV2,
            },
        });
        expect(syncBlocked.statusCode).toBe(403);
        expect(syncBlocked.json().error).toBe('auto_sync_disabled');

        // Enable auto-sync from Web (session token cannot toggle!)
        const toggleBySess = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/publications/${pub.id}/auto-sync`,
            headers: { authorization: 'Bearer sess-alice-s1' },
            payload: { enabled: true },
        });
        expect(toggleBySess.statusCode).toBe(403);

        const toggleOk = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/publications/${pub.id}/auto-sync`,
            headers: { authorization: 'Bearer web-alice' },
            payload: { enabled: true },
        });
        expect(toggleOk.statusCode).toBe(200);
        expect(toggleOk.json().publication.autoSyncEnabled).toBe(true);

        // Draft stage still rejected!
        const draftSync = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess-alice-s1' },
            payload: {
                publicationId: pub.id,
                sessionId: 'sess-1',
                stage: 'draft',
                filename: 'pricing.html',
                htmlBase64: htmlV2,
            },
        });
        expect(draftSync.statusCode).toBe(400);
        expect(draftSync.json().error).toBe('draft_not_synced');

        // Wrong session token rejected!
        const wrongSessSync = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess-alice-s2' },
            payload: {
                publicationId: pub.id,
                sessionId: 'sess-1',
                stage: 'final',
                filename: 'pricing.html',
                htmlBase64: htmlV2,
            },
        });
        expect(wrongSessSync.statusCode).toBe(403);

        // Final stage auto-sync succeeds in-place preserving resourceId & URL!
        const finalSync = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess-alice-s1' },
            payload: {
                publicationId: pub.id,
                sessionId: 'sess-1',
                messageId: 'm2',
                stage: 'final',
                filename: 'pricing.html',
                htmlBase64: htmlV2,
            },
        });
        expect(finalSync.statusCode).toBe(200);
        expect(finalSync.json().publication.resourceId).toBe('res_1');
        expect(finalSync.json().publication.resourceUrl).toBe('http://hub.internal:18481/viewer/res_1');

        // 6. Simulate someone else modifying the resource online -> both auto-sync and Web update MUST return 409 revision_conflict!
        const liveRec = remoteDb.get('res_1')!;
        liveRec.description = 'Edited by teammate online';
        liveRec.editRevision = revFor(liveRec);

        const conflictAuto = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess-alice-s1' },
            payload: {
                publicationId: pub.id,
                sessionId: 'sess-1',
                stage: 'final',
                filename: 'pricing.html',
                htmlBase64: htmlV3,
            },
        });
        expect(conflictAuto.statusCode).toBe(409);
        expect(conflictAuto.json().error).toBe('revision_conflict');
        expect(conflictNotifs).toHaveLength(1);

        const conflictWeb = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/update',
            headers: { authorization: 'Bearer web-alice' },
            payload: {
                publicationId: pub.id,
                resourceId: 'res_1',
                sessionId: 'sess-1',
                messageId: 'm3',
                kind: 'hosted_html',
                filename: 'pricing.html',
                htmlBase64: htmlV3,
            },
        });
        expect(conflictWeb.statusCode).toBe(409);
        expect(conflictWeb.json().error).toBe('revision_conflict');
        expect(conflictWeb.json().liveResource.description).toBe('Edited by teammate online');

        // Confirm overwrite with forceOverwrite: true succeeds!
        const forceWeb = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/update',
            headers: { authorization: 'Bearer web-alice' },
            payload: {
                publicationId: pub.id,
                resourceId: 'res_1',
                sessionId: 'sess-1',
                messageId: 'm3',
                kind: 'hosted_html',
                filename: 'pricing.html',
                htmlBase64: htmlV3,
                forceOverwrite: true,
            },
        });
        expect(forceWeb.statusCode).toBe(200);
        expect(remoteDb.get('res_1')?.html?.toString('utf8')).toContain('v3');

        // 7. SSO launch exchanges one-time ticket and blocks foreign open-redirect origins
        const ssoOk = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/sso-launch',
            headers: { authorization: 'Bearer web-alice' },
            payload: { resourceUrl: 'http://hub.internal:18481/viewer/res_1' },
        });
        expect(ssoOk.statusCode).toBe(200);
        expect(ssoOk.json().ssoApplied).toBe(true);
        expect(ssoOk.json().url).toContain('/auth/yulor/sso?ticket=one_time_ticket_abcdef123456');

        const ssoEvil = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/sso-launch',
            headers: { authorization: 'Bearer web-alice' },
            payload: { resourceUrl: 'https://evil.example/phish' },
        });
        expect(ssoEvil.statusCode).toBe(400);
        expect(ssoEvil.json().error).toBe('invalid_resource_url');

        await app.close();
    });
});

describe('marketplace serverRelay & tlsPinSha256 security and forwarding', () => {
    let tmpDir: string;
    let prevDataDir: string | undefined;
    let prevMasterKey: string | undefined;
    let prevSecret: string | undefined;
    let storeDir = '';
    let tlsServer: https.Server;
    let tlsPort: number;
    let tlsPinHex: string;
    let receivedIdentity: string | null = null;

    beforeAll(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-mp-relay-'));
        const { key, cert, pinHex } = createSelfSignedCert(tmpDir);
        tlsPinHex = pinHex;
        tlsServer = https.createServer({ key, cert }, (req, res) => {
            receivedIdentity = typeof req.headers['x-yulor-identity'] === 'string'
                ? req.headers['x-yulor-identity']
                : null;
            const chunks: Buffer[] = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, result: { ok: true } }));
            });
        });
        await new Promise<void>((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
        const addr = tlsServer.address();
        tlsPort = typeof addr === 'object' && addr ? addr.port : 0;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => tlsServer.close(() => resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    beforeEach(() => {
        prevDataDir = process.env.DATA_DIR;
        prevMasterKey = process.env.LMC_MASTER_KEY;
        prevSecret = process.env.LMC_MCP_IDENTITY_SECRET;
        storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-mp-store-'));
        process.env.DATA_DIR = storeDir;
        process.env.LMC_MASTER_KEY = 'a'.repeat(64);
        process.env.LMC_MCP_IDENTITY_SECRET = TEST_SECRET;
        receivedIdentity = null;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        if (prevSecret === undefined) delete process.env.LMC_MCP_IDENTITY_SECRET;
        else process.env.LMC_MCP_IDENTITY_SECRET = prevSecret;
        if (storeDir && storeDir.includes('yulor-mp-store-')) fs.rmSync(storeDir, { recursive: true, force: true });
    });

    it('restricts serverRelay & tlsPinSha256 to full admin, strips secrets from runtime bundle, and relays with fresh identity token over pinned TLS', async () => {
        const app = Fastify();
        const aliceId: MarketplaceRuntimeIdentity = {
            accountId: 'acct-member',
            username: 'member1',
            displayName: 'Member 1',
            role: 'member',
            corpId: 'corp-1',
            unionId: 'u-1',
            dingtalkUserId: 'dt-1',
            dingtalkOffboarded: false,
        };
        registerMarketplaceRoutes(app, {
            origin: 'http://yulor.test',
            verifyToken: async (tok) => {
                if (tok === 'admin-web') return { userId: 'acct-admin', kind: 'web' };
                if (tok === 'coadmin-web') return { userId: 'acct-coadmin', kind: 'web' };
                if (tok === 'member-device') return { userId: 'acct-member', kind: 'device' };
                if (tok === 'member-web') return { userId: 'acct-member', kind: 'web' };
                if (tok === 'offboarded-device') return { userId: 'acct-offboarded', kind: 'device' };
                return null;
            },
            loadAccountRole: async (id) => {
                if (id === 'acct-admin') return { id, role: 'admin', enabled: true };
                if (id === 'acct-coadmin') return { id, role: 'co_admin', enabled: true };
                return { id, role: 'member', enabled: true };
            },
            loadAccountIdentity: async (id) => {
                if (id === 'acct-offboarded') return { ...aliceId, accountId: id, dingtalkOffboarded: true };
                return { ...aliceId, accountId: id };
            },
        });
        await app.ready();

        const payload = {
            id: 'pinned-hub-mcp',
            kind: 'mcp',
            name: 'Pinned Resource Hub MCP',
            description: 'Zero-config server-relayed MCP',
            category: 'engineering',
            policy: 'default_on',
            mcp: {
                serverName: 'pinned-hub-mcp',
                transport: 'http',
                url: `https://127.0.0.1:${tlsPort}/mcp`,
                headers: { 'X-Yulor-Identity': '${yulor:identityToken}' },
                requireDirectoryBinding: true,
                identityTokenTtlSeconds: 300,
                serverRelay: true,
                tlsPinSha256: formatTlsPinSha256Colon(tlsPinHex),
            },
        };

        // co_admin must be blocked (403)
        const coAdminRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/items',
            headers: { authorization: 'Bearer coadmin-web' },
            payload,
        });
        expect(coAdminRes.statusCode).toBe(403);

        // full admin succeeds
        const adminRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/items',
            headers: { authorization: 'Bearer admin-web' },
            payload,
        });
        expect(adminRes.statusCode).toBe(200);

        // Runtime bundle advertises serverRelay=true with ZERO upstream headers/secrets leaked to host!
        const runtimeRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/runtime',
            headers: { authorization: 'Bearer member-device' },
        });
        expect(runtimeRes.statusCode).toBe(200);
        const srv = runtimeRes.json().mcpServers.find((s: { itemId: string }) => s.itemId === 'pinned-hub-mcp');
        expect(srv).toBeTruthy();
        expect(srv.serverRelay).toBe(true);
        expect(srv.headers).toBeUndefined();

        // Relay rejects browser web token (403) and offboarded account (403)
        const webRelay = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/mcp-relay/pinned-hub-mcp',
            headers: { authorization: 'Bearer member-web' },
            payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        });
        expect(webRelay.statusCode).toBe(403);

        const offboardedRelay = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/mcp-relay/pinned-hub-mcp',
            headers: { authorization: 'Bearer offboarded-device' },
            payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        });
        expect(offboardedRelay.statusCode).toBe(403);
        expect(receivedIdentity).toBeNull();

        // Active member device token relays smoothly with fresh signed X-Yulor-Identity over pinned self-signed TLS!
        const okRelay = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/mcp-relay/pinned-hub-mcp',
            headers: {
                authorization: 'Bearer member-device',
                'x-yulor-identity': 'forged-client-header',
            },
            payload: { jsonrpc: '2.0', id: 42, method: 'tools/list', params: {} },
        });
        expect(okRelay.statusCode).toBe(200);
        expect(okRelay.json()).toEqual({ jsonrpc: '2.0', id: 42, result: { ok: true } });
        expect(receivedIdentity?.startsWith('yulor_id_v1.')).toBe(true);
        expect(receivedIdentity).not.toBe('forged-client-header');

        // P1-2: co_admin must be blocked from setting managed overrides on serverRelay / tlsPin items
        const coAdminOverride = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct-member/marketplace-managed/items/pinned-hub-mcp',
            headers: { authorization: 'Bearer coadmin-web' },
            payload: { enabled: true, locked: true },
        });
        expect(coAdminOverride.statusCode).toBe(403);

        // P1-2: reject serverRelay item declaring member-editable target:'url' field
        const urlFieldRelay = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/items',
            headers: { authorization: 'Bearer admin-web' },
            payload: {
                ...payload,
                id: 'bad-url-field-relay',
                mcp: {
                    ...payload.mcp,
                    serverName: 'bad-url-field-relay',
                    fields: [{ key: 'hub_url', label: 'URL', target: 'url' }],
                },
            },
        });
        expect(urlFieldRelay.statusCode).toBe(400);

        // N2: reject serverRelay item with secret placeholder in scheme/host authority
        const secretHostRelay = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/items',
            headers: { authorization: 'Bearer admin-web' },
            payload: {
                ...payload,
                id: 'bad-secret-host-relay',
                mcp: {
                    ...payload.mcp,
                    serverName: 'bad-secret-host-relay',
                    url: '${secret:HUB_URL}',
                },
            },
        });
        expect(secretHostRelay.statusCode).toBe(400);

        const secretHostAuthorityRelay = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/items',
            headers: { authorization: 'Bearer admin-web' },
            payload: {
                ...payload,
                id: 'bad-secret-auth-relay',
                mcp: {
                    ...payload.mcp,
                    serverName: 'bad-secret-auth-relay',
                    url: 'https://${secret:HUB_HOST}/mcp',
                },
            },
        });
        expect(secretHostAuthorityRelay.statusCode).toBe(400);

        // P2-9: reject tlsPinSha256 paired with http:// URL on save
        const httpPinSave = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/items',
            headers: { authorization: 'Bearer admin-web' },
            payload: {
                ...payload,
                id: 'bad-http-pin',
                mcp: {
                    ...payload.mcp,
                    serverName: 'bad-http-pin',
                    url: 'http://127.0.0.1:18481/mcp',
                },
            },
        });
        expect(httpPinSave.statusCode).toBe(400);

        // P1-4: secret-bearing URL must never leak into runtime bundle when serverRelay=true
        const setSecretRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct-member/marketplace-managed/secrets/HUB_SECRET_QUERY',
            headers: { authorization: 'Bearer admin-web' },
            payload: { value: 'SUPERSECRET_URL_TOKEN_123' },
        });
        expect(setSecretRes.statusCode).toBe(200);
        const secretUrlItemRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/items',
            headers: { authorization: 'Bearer admin-web' },
            payload: {
                ...payload,
                id: 'secret-url-relay',
                mcp: {
                    ...payload.mcp,
                    serverName: 'secret-url-relay',
                    url: `https://127.0.0.1:${tlsPort}/mcp?key=\${secret:HUB_SECRET_QUERY}`,
                },
            },
        });
        expect(secretUrlItemRes.statusCode).toBe(200);
        const rtSecret = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/runtime',
            headers: { authorization: 'Bearer member-device' },
        });
        expect(rtSecret.statusCode).toBe(200);
        const secretSrv = rtSecret.json().mcpServers.find((s: { itemId: string }) => s.itemId === 'secret-url-relay');
        expect(secretSrv.url).toBe('https://server-relay.local/secret-url-relay');
        expect(JSON.stringify(secretSrv)).not.toContain('SUPERSECRET_URL_TOKEN_123');

        // P2-7: static-header serverRelay with requireDirectoryBinding=true rejects unbound & offboarded accounts
        const staticBoundRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/items',
            headers: { authorization: 'Bearer admin-web' },
            payload: {
                id: 'static-bound-relay',
                kind: 'mcp',
                name: 'Static Bound Relay',
                description: 'Requires directory binding even with static headers',
                category: 'engineering',
                policy: 'default_on',
                mcp: {
                    serverName: 'static-bound-relay',
                    transport: 'http',
                    url: `https://127.0.0.1:${tlsPort}/mcp`,
                    headers: { 'X-Static-Key': 'static-team-key' },
                    requireDirectoryBinding: true,
                    serverRelay: true,
                    tlsPinSha256: formatTlsPinSha256Colon(tlsPinHex),
                },
            },
        });
        expect(staticBoundRes.statusCode).toBe(200);
        const offboardedStatic = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/mcp-relay/static-bound-relay',
            headers: { authorization: 'Bearer offboarded-device' },
            payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        });
        expect(offboardedStatic.statusCode).toBe(403);

        await app.close();
    });

    it('streams SSE responses live, aborts upstream on client disconnect, and enforces overall deadline on dripping non-SSE responses', async () => {
        let upstreamAborted = false;
        const sseUpstream = http.createServer((req, res) => {
            if (req.url === '/sse') {
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache',
                });
                res.write('data: {"ok":1}\n\n');
                const timer = setInterval(() => {
                    if (!res.destroyed) res.write('data: {"tick":2}\n\n');
                }, 150);
                req.on('close', () => {
                    upstreamAborted = true;
                    clearInterval(timer);
                });
                return;
            }
            if (req.url === '/drip') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.write('{"start":1');
                const timer = setInterval(() => {
                    if (!res.destroyed) res.write(',"a":1');
                }, 120);
                req.on('close', () => clearInterval(timer));
                return;
            }
            res.writeHead(404).end();
        });
        await new Promise<void>((resolve) => sseUpstream.listen(0, '127.0.0.1', resolve));
        const upPort = (sseUpstream.address() as { port: number }).port;

        // Overall deadline check against dripping response (timeoutMs=600 must not hang!)
        const t0 = Date.now();
        await expect(pinnedHttpRequest(`http://127.0.0.1:${upPort}/drip`, {
            method: 'GET',
            timeoutMs: 600,
        })).rejects.toMatchObject({ code: 'timeout' });
        expect(Date.now() - t0).toBeLessThan(2000);

        // P2-9: http:// with TLS pin fails closed immediately
        await expect(pinnedHttpRequest(`http://127.0.0.1:${upPort}/drip`, {
            method: 'GET',
            tlsPinSha256: tlsPinHex,
            timeoutMs: 1000,
        })).rejects.toMatchObject({ code: 'tls_pin_requires_https' });

        // Real Fastify HTTP listener to verify live SSE streaming & immediate abort propagation
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: 'http://yulor.test',
            verifyToken: async (tok) => {
                if (tok === 'admin-web') return { userId: 'acct-admin', kind: 'web' };
                if (tok === 'member-device') return { userId: 'acct-member', kind: 'device' };
                return null;
            },
            loadAccountRole: async (id) => ({ id, role: id === 'acct-admin' ? 'admin' : 'member', enabled: true }),
            loadAccountIdentity: async (id) => ({
                accountId: id,
                username: 'm',
                role: 'member',
                corpId: 'c',
                unionId: 'u',
                dingtalkUserId: 'd',
                dingtalkOffboarded: false,
            }),
        });
        const address = await app.listen({ port: 0, host: '127.0.0.1' });

        try {
            const createRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/admin/items',
                headers: { authorization: 'Bearer admin-web' },
                payload: {
                    id: 'sse-stream-relay',
                    kind: 'mcp',
                    name: 'SSE Stream Relay',
                    description: 'Streaming test',
                    category: 'engineering',
                    policy: 'default_on',
                    mcp: {
                        serverName: 'sse-stream-relay',
                        transport: 'http',
                        url: `http://127.0.0.1:${upPort}/sse`,
                        serverRelay: true,
                    },
                },
            });
            expect(createRes.statusCode).toBe(200);

            const ac = new AbortController();
            const streamStart = Date.now();
            const sseRes = await fetch(`${address}/v1/lmc/marketplace/mcp-relay/sse-stream-relay`, {
                method: 'GET',
                headers: { authorization: 'Bearer member-device', accept: 'text/event-stream' },
                signal: ac.signal,
            });
            expect(sseRes.status).toBe(200);
            expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
            expect(Date.now() - streamStart).toBeLessThan(1500);
            const reader = sseRes.body!.getReader();
            const firstChunk = await reader.read();
            expect(Buffer.from(firstChunk.value!).toString('utf8')).toContain('data: {"ok":1}');
            ac.abort();
            await new Promise((r) => setTimeout(r, 150));
            expect(upstreamAborted).toBe(true);
        } finally {
            await app.close();
            await new Promise<void>((resolve) => sseUpstream.close(() => resolve()));
        }
    });
});

describe('CR Round 1 regression guards (runtimeScope, strict fields, conflict CAS, fingerprints, store corruption)', () => {
    it('allowsRuntimeHttp permits matching session tokens on relay & resource-hub sync while blocking mismatches, mutations, and group bots', async () => {
        const normalScope: RuntimeScope = { sessionId: 'sess-own', machineId: 'm-1' };
        const groupScope: RuntimeScope = { sessionId: 'sess-grp', machineId: 'm-1', botMode: 'group' };

        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/marketplace/mcp-relay/hub-mcp')).toBe(true);
        expect(await allowsRuntimeHttp(normalScope, 'GET', '/v1/lmc/marketplace/mcp-relay/hub-mcp')).toBe(true);
        expect(await allowsRuntimeHttp(normalScope, 'DELETE', '/v1/lmc/marketplace/mcp-relay/hub-mcp')).toBe(true);
        expect(await allowsRuntimeHttp(groupScope, 'POST', '/v1/lmc/marketplace/mcp-relay/hub-mcp')).toBe(false);

        expect(await allowsRuntimeHttp(normalScope, 'GET', '/v1/lmc/resource-hub/publications', undefined, new URLSearchParams('sessionId=sess-own'))).toBe(true);
        expect(await allowsRuntimeHttp(normalScope, 'GET', '/v1/lmc/resource-hub/publications', undefined, new URLSearchParams('sessionId=sess-other'))).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'GET', '/v1/lmc/resource-hub/publications')).toBe(false);
        expect(await allowsRuntimeHttp(groupScope, 'GET', '/v1/lmc/resource-hub/publications', undefined, new URLSearchParams('sessionId=sess-grp'))).toBe(false);

        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/resource-hub/auto-sync-report', { sessionId: 'sess-own' })).toBe(true);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/resource-hub/auto-sync-report', { sessionId: 'sess-other' })).toBe(false);
        expect(await allowsRuntimeHttp(groupScope, 'POST', '/v1/lmc/resource-hub/auto-sync-report', { sessionId: 'sess-grp' })).toBe(false);

        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/resource-hub/publish', { sessionId: 'sess-own' })).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/resource-hub/update', { sessionId: 'sess-own' })).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/resource-hub/sso-launch', {})).toBe(false);
    });

    it('rejects unsupported visibility/topic fields fail-closed, triggers conflict alerts on CAS race & disables auto-sync, catches full fingerprint drift, and refuses corrupted store wipes', async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-rh-cr-'));
        const prevPath = process.env.LMC_RESOURCE_HUB_PATH;
        const prevSecret = process.env.LMC_MCP_IDENTITY_SECRET;
        const storeFile = path.join(tmp, 'lmc-resource-hub.json');
        process.env.LMC_RESOURCE_HUB_PATH = storeFile;
        process.env.LMC_MCP_IDENTITY_SECRET = TEST_SECRET;
        resourceHubStore.resetCacheForTests();

        let casConflictOnReplace = false;
        let createCallCount = 0;
        const conflictAlerts: Array<{ publicationId: string }> = [];

        const mockCfg: ResolvedResourceHubConfig = {
            enabled: true,
            name: 'Hub',
            nameEn: 'Hub',
            mcpUrl: 'https://hub.internal/mcp',
            mcpOrigin: 'https://hub.internal',
            webUrl: 'https://hub.internal',
            webOrigin: 'https://hub.internal',
            serverName: 'resource-hub',
            projects: ['Platform'],
            types: ['Report'],
            maxHtmlBytes: 1024 * 1024,
            tlsPinSha256: null,
            requireDirectoryBinding: true,
            identityTokenTtlSeconds: 300,
            ssoExchangePath: '/api/auth/yulor-sso/exchange',
            ssoLaunchPath: '/auth/yulor/sso',
            marketplaceItemId: 'hub',
            staticTopics: [],
            supportsTopicsHint: undefined,
            supportsVisibilityHint: undefined,
        };

        const requestImpl: Parameters<typeof createResourceHubClient>[0]['requestImpl'] = async (_url, opts) => {
            const body = JSON.parse(String(opts.body ?? '{}')) as { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
            if (body.method === 'initialize') {
                return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } })) };
            }
            if (body.method === 'tools/list') {
                // Deliberately expose ONLY unmapped `visibility` (NOT `readScope`/`downloadScope`) to verify P1-3!
                return {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                    body: Buffer.from(JSON.stringify({
                        jsonrpc: '2.0',
                        id: body.id,
                        result: {
                            tools: [
                                { name: 'create_hosted_html', inputSchema: { properties: { name: {}, project: {}, type: {}, filename: {}, html: {}, description: {}, visibility: {} } } },
                                { name: 'replace_hosted_html', inputSchema: { properties: { id: {}, revision: {}, filename: {}, html: {}, changes: { properties: { name: {}, description: {} } } } } },
                                { name: 'get_resource', inputSchema: { properties: { id: {} } } },
                            ],
                        },
                    })),
                };
            }
            if (body.method === 'tools/call') {
                const tool = body.params?.name;
                if (tool === 'create_hosted_html') {
                    createCallCount += 1;
                    const rawBuf = Buffer.from(String(body.params?.arguments?.htmlBase64 ?? ''), 'base64');
                    const realSha = createHash('sha256').update(rawBuf).digest('hex');
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: Buffer.from(JSON.stringify({
                            jsonrpc: '2.0',
                            id: body.id,
                            result: {
                                structuredContent: {
                                    created: true,
                                    sha256: realSha,
                                    size: rawBuf.length,
                                    resource: {
                                        id: 'res_cr_1',
                                        name: 'CR Report',
                                        project: 'Platform',
                                        type: 'Report',
                                        description: 'D'.repeat(550), // >400 chars (P3-3 clamp check!)
                                        url: 'https://hub.internal/r/res_cr_1',
                                        editRevision: 'rev-1',
                                        hosted: true,
                                    },
                                },
                            },
                        })),
                    };
                }
                if (tool === 'get_resource') {
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: Buffer.from(JSON.stringify({
                            jsonrpc: '2.0',
                            id: body.id,
                            result: {
                                structuredContent: {
                                    resource: {
                                        id: 'res_cr_1',
                                        name: 'CR Report',
                                        project: 'Platform',
                                        type: 'Report',
                                        url: 'https://hub.internal/r/res_cr_1',
                                        editRevision: 'rev-1',
                                        hosted: true,
                                    },
                                },
                            },
                        })),
                    };
                }
                if (tool === 'replace_hosted_html') {
                    if (casConflictOnReplace) {
                        return {
                            status: 200,
                            headers: { 'content-type': 'application/json' },
                            body: Buffer.from(JSON.stringify({
                                jsonrpc: '2.0',
                                id: body.id,
                                result: { isError: true, content: [{ type: 'text', text: 'editRevision conflict: version mismatch' }] },
                            })),
                        };
                    }
                    const rawBuf = Buffer.from(String(body.params?.arguments?.htmlBase64 ?? ''), 'base64');
                    const realSha = createHash('sha256').update(rawBuf).digest('hex');
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: Buffer.from(JSON.stringify({
                            jsonrpc: '2.0',
                            id: body.id,
                            result: {
                                structuredContent: {
                                    revision: 'rev-2',
                                    sha256: realSha,
                                    size: rawBuf.length,
                                    resource: { id: 'res_cr_1', name: 'CR Report', project: 'Platform', type: 'Report', url: 'https://hub.internal/r/res_cr_1', editRevision: 'rev-2' },
                                },
                            },
                        })),
                    };
                }
            }
            return { status: 404, headers: {}, body: Buffer.from('') };
        };

        const app = Fastify();
        registerResourceHubRoutes(app, {
            origin: 'http://yulor.test',
            verifyToken: async (tok) => {
                if (tok === 'web-alice') return { userId: 'alice', kind: 'web' };
                if (tok === 'sess-alice-1') return { userId: 'alice', kind: 'session', extras: { sessionId: 'sess-1' } };
                if (tok === 'sess-group') return { userId: 'alice', kind: 'session', extras: { sessionId: 'sess-g', botMode: 'group' } };
                return null;
            },
            loadActor: async (id, kind, extras) => {
                const ex = (extras && typeof extras === 'object' ? extras : {}) as { sessionId?: string; botMode?: string };
                return {
                    id,
                    role: 'member',
                    enabled: true,
                    displayName: 'Alice',
                    tokenKind: kind,
                    sessionId: ex.sessionId ?? null,
                    isGroupBot: ex.botMode === 'group',
                };
            },
            loadAccountIdentity: async (id) => ({
                accountId: id,
                username: 'alice',
                role: 'member',
                corpId: 'c',
                unionId: 'u',
                dingtalkUserId: 'd',
                dingtalkOffboarded: false,
            }),
            verifySessionOwner: async (_acct, sid) => sid === 'sess-1' || sid === 'sess-2',
            readConfig: () => mockCfg,
            requestImpl,
            onAutoSyncConflict: (info) => { conflictAlerts.push({ publicationId: info.publicationId }); },
        });
        await app.ready();

        try {
            // P3-7: foreign Origin header blocked with 403
            const badOrigin = await app.inject({
                method: 'GET',
                url: '/v1/lmc/resource-hub/config',
                headers: { authorization: 'Bearer web-alice', origin: 'https://evil.example' },
            });
            expect(badOrigin.statusCode).toBe(403);
            expect(badOrigin.json().error).toBe('invalid_origin');

            // P1-3: unmapped `visibility` must NOT be advertised as supportsVisibility
            const cfgRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/resource-hub/config',
                headers: { authorization: 'Bearer web-alice' },
            });
            expect(cfgRes.statusCode).toBe(200);
            expect(cfgRes.json().supportsVisibility).toBe(false);

            // P1-3: requesting unsupported readScope fails closed BEFORE creating upstream resource!
            const htmlB64 = Buffer.from('<html><body>Hello</body></html>', 'utf8').toString('base64');
            const unsupportedScopeRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/publish',
                headers: { authorization: 'Bearer web-alice' },
                payload: {
                    sessionId: 'sess-1',
                    messageId: 'msg-1',
                    kind: 'hosted_html',
                    name: 'Private Report',
                    project: 'Platform',
                    type: 'Report',
                    filename: 'priv.html',
                    htmlBase64: htmlB64,
                    readScope: 'private',
                },
            });
            expect(unsupportedScopeRes.statusCode).toBe(400);
            expect(unsupportedScopeRes.json().error).toBe('unsupported_upstream_field');
            expect(createCallCount).toBe(0);

            // Publish succeeds even with >400-char remote description (clamped cleanly, P3-3)
            const pubRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/publish',
                headers: { authorization: 'Bearer web-alice' },
                payload: {
                    requestId: 'req-idem-1234',
                    sessionId: 'sess-1',
                    messageId: 'msg-1',
                    kind: 'hosted_html',
                    name: 'CR Report',
                    project: 'Platform',
                    type: 'Report',
                    filename: 'report.html',
                    htmlBase64: htmlB64,
                    autoSyncEnabled: true,
                },
            });
            expect(pubRes.statusCode).toBe(200);
            const pubId = pubRes.json().publication.id as string;
            expect(pubRes.json().publication.description.length).toBeLessThanOrEqual(400);

            // P2-4: replay with same requestId but changed autoSyncEnabled returns 409 idempotency_conflict
            const pubDrift = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/publish',
                headers: { authorization: 'Bearer web-alice' },
                payload: {
                    requestId: 'req-idem-1234',
                    sessionId: 'sess-1',
                    messageId: 'msg-1',
                    kind: 'hosted_html',
                    name: 'CR Report',
                    project: 'Platform',
                    type: 'Report',
                    filename: 'report.html',
                    htmlBase64: htmlB64,
                    autoSyncEnabled: false,
                },
            });
            expect(pubDrift.statusCode).toBe(409);
            expect(pubDrift.json().error).toBe('idempotency_conflict');

            // P2-8: session token cannot read other session's publications, and group bot gets 403
            const crossSessPubs = await app.inject({
                method: 'GET',
                url: '/v1/lmc/resource-hub/publications?sessionId=sess-2',
                headers: { authorization: 'Bearer sess-alice-1' },
            });
            expect(crossSessPubs.statusCode).toBe(403);
            const groupPubs = await app.inject({
                method: 'GET',
                url: '/v1/lmc/resource-hub/publications?sessionId=sess-g',
                headers: { authorization: 'Bearer sess-group' },
            });
            expect(groupPubs.statusCode).toBe(403);

            // P3-2: /update rejects publicationId that does not belong to resourceId
            const wrongPubUpdate = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/update',
                headers: { authorization: 'Bearer web-alice' },
                payload: {
                    publicationId: pubId,
                    resourceId: 'res_other_999',
                    sessionId: 'sess-1',
                    messageId: 'msg-2',
                    kind: 'hosted_html',
                    expectedRevision: 'rev-1',
                    filename: 'report.html',
                    htmlBase64: htmlB64,
                },
            });
            expect(wrongPubUpdate.statusCode).toBe(400);
            expect(wrongPubUpdate.json().error).toBe('publication_resource_mismatch');

            // P3-1: protocol-relative SSO path rejected
            const evilProtoRel = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/sso-launch',
                headers: { authorization: 'Bearer web-alice' },
                payload: { resourceUrl: 'https://hub.internal//evil.com/x' },
            });
            expect(evilProtoRel.statusCode).toBe(400);

            // P2-2 + P3-5: CAS race during replace_hosted_html triggers conflict alert AND disables autoSyncEnabled
            casConflictOnReplace = true;
            const htmlV2B64 = Buffer.from('<html><body>V2</body></html>', 'utf8').toString('base64');
            const casRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/auto-sync-report',
                headers: { authorization: 'Bearer sess-alice-1' },
                payload: {
                    publicationId: pubId,
                    sessionId: 'sess-1',
                    stage: 'final',
                    filename: 'report.html',
                    htmlBase64: htmlV2B64,
                },
            });
            expect(casRes.statusCode).toBe(409);
            expect(casRes.json().error).toBe('revision_conflict');
            expect(conflictAlerts).toHaveLength(1);
            const afterCas = resourceHubStore.findById('alice', pubId);
            expect(afterCas?.lastSyncStatus).toBe('conflict');
            expect(afterCas?.autoSyncEnabled).toBe(false);

            // P2-5 + N4: corrupted store JSON refuses writes AND fails fast with 503 BEFORE any upstream create!
            const createsBeforeCorrupt = createCallCount;
            fs.writeFileSync(storeFile, '{"schemaVersion":1,"publicationsByAccount":', 'utf8');
            // Clear in-memory cache by pointing path briefly elsewhere then back
            process.env.LMC_RESOURCE_HUB_PATH = path.join(tmp, 'other.json');
            resourceHubStore.listByAccount('alice');
            process.env.LMC_RESOURCE_HUB_PATH = storeFile;
            expect(() => resourceHubStore.listByAccount('alice')).toThrow(/Corrupted Resource Hub store/);
            const corruptPubRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/publish',
                headers: { authorization: 'Bearer web-alice' },
                payload: {
                    sessionId: 'sess-1',
                    messageId: 'msg-corrupt',
                    kind: 'hosted_html',
                    name: 'Should Fail Fast',
                    project: 'Platform',
                    type: 'Report',
                    filename: 'corrupt.html',
                    htmlBase64: htmlB64,
                },
            });
            expect(corruptPubRes.statusCode).toBe(503);
            expect(corruptPubRes.json().error).toBe('resource_hub_store_unreadable');
            expect(createCallCount).toBe(createsBeforeCorrupt);
            expect(fs.readFileSync(storeFile, 'utf8')).toBe('{"schemaVersion":1,"publicationsByAccount":');
        } finally {
            await app.close();
            if (prevPath === undefined) delete process.env.LMC_RESOURCE_HUB_PATH;
            else process.env.LMC_RESOURCE_HUB_PATH = prevPath;
            if (prevSecret === undefined) delete process.env.LMC_MCP_IDENTITY_SECRET;
            else process.env.LMC_MCP_IDENTITY_SECRET = prevSecret;
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('preserves mid-upload auto-sync toggle-off (N3), serializes concurrent auto-syncs (N5), rejects empty unsupported clear (N6), and guards forceOverwrite against newer edits', async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-rh-delta-'));
        const prevPath = process.env.LMC_RESOURCE_HUB_PATH;
        const prevSecret = process.env.LMC_MCP_IDENTITY_SECRET;
        process.env.LMC_RESOURCE_HUB_PATH = path.join(tmp, 'lmc-resource-hub.json');
        process.env.LMC_MCP_IDENTITY_SECRET = TEST_SECRET;
        resourceHubStore.resetCacheForTests();

        let liveRev = 'rev-1';
        const replaceGate: { release: (() => void) | null; entered: (() => void) | null } = { release: null, entered: null };
        const conflictAlerts: string[] = [];

        const mockCfg: ResolvedResourceHubConfig = {
            enabled: true,
            name: 'Hub',
            nameEn: 'Hub',
            mcpUrl: 'https://hub.internal/mcp',
            mcpOrigin: 'https://hub.internal',
            webUrl: 'https://hub.internal',
            webOrigin: 'https://hub.internal',
            serverName: 'resource-hub',
            projects: ['Platform'],
            types: ['Report'],
            maxHtmlBytes: 1024 * 1024,
            tlsPinSha256: null,
            requireDirectoryBinding: true,
            identityTokenTtlSeconds: 300,
            ssoExchangePath: null,
            ssoLaunchPath: null,
            marketplaceItemId: 'hub',
            staticTopics: [],
            supportsTopicsHint: undefined,
            supportsVisibilityHint: undefined,
        };

        const requestImpl: Parameters<typeof createResourceHubClient>[0]['requestImpl'] = async (_url, opts) => {
            const body = JSON.parse(String(opts.body ?? '{}')) as { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
            if (body.method === 'initialize') {
                return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } })) };
            }
            if (body.method === 'tools/list') {
                return {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                    body: Buffer.from(JSON.stringify({
                        jsonrpc: '2.0',
                        id: body.id,
                        result: {
                            tools: [
                                { name: 'create_hosted_html', inputSchema: { properties: { name: {}, project: {}, type: {}, filename: {}, htmlBase64: {}, description: {} } } },
                                { name: 'replace_hosted_html', inputSchema: { properties: { id: {}, revision: {}, filename: {}, htmlBase64: {}, changes: { properties: { name: {}, description: {} } } } } },
                                { name: 'update_resource', inputSchema: { properties: { id: {}, revision: {}, changes: { properties: { name: {}, description: {} } } } } },
                                { name: 'get_resource', inputSchema: { properties: { id: {} } } },
                            ],
                        },
                    })),
                };
            }
            if (body.method === 'tools/call') {
                const tool = body.params?.name;
                if (tool === 'create_hosted_html') {
                    const rawBuf = Buffer.from(String(body.params?.arguments?.htmlBase64 ?? ''), 'base64');
                    const realSha = createHash('sha256').update(rawBuf).digest('hex');
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: Buffer.from(JSON.stringify({
                            jsonrpc: '2.0',
                            id: body.id,
                            result: {
                                structuredContent: {
                                    created: true,
                                    sha256: realSha,
                                    size: rawBuf.length,
                                    resource: { id: 'res_delta_1', name: 'Delta Report', project: 'Platform', type: 'Report', url: 'https://hub.internal/r/res_delta_1', editRevision: liveRev, hosted: true },
                                },
                            },
                        })),
                    };
                }
                if (tool === 'get_resource') {
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: Buffer.from(JSON.stringify({
                            jsonrpc: '2.0',
                            id: body.id,
                            result: {
                                structuredContent: {
                                    resource: { id: 'res_delta_1', name: 'Delta Report', project: 'Platform', type: 'Report', url: 'https://hub.internal/r/res_delta_1', editRevision: liveRev, hosted: true },
                                },
                            },
                        })),
                    };
                }
                if (tool === 'replace_hosted_html') {
                    if (replaceGate.entered) {
                        const notify = replaceGate.entered;
                        replaceGate.entered = null;
                        notify();
                        await new Promise<void>((resolve) => { replaceGate.release = resolve; });
                    }
                    const sentRev = String(body.params?.arguments?.revision ?? '');
                    if (sentRev !== liveRev) {
                        return { status: 409, headers: { 'content-type': 'text/plain' }, body: Buffer.from('stale revision') };
                    }
                    liveRev = `${liveRev}-next`;
                    const rawBuf = Buffer.from(String(body.params?.arguments?.htmlBase64 ?? ''), 'base64');
                    const realSha = createHash('sha256').update(rawBuf).digest('hex');
                    return {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                        body: Buffer.from(JSON.stringify({
                            jsonrpc: '2.0',
                            id: body.id,
                            result: {
                                structuredContent: {
                                    revision: liveRev,
                                    sha256: realSha,
                                    size: rawBuf.length,
                                    resource: { id: 'res_delta_1', name: 'Delta Report', project: 'Platform', type: 'Report', url: 'https://hub.internal/r/res_delta_1', editRevision: liveRev, hosted: true },
                                },
                            },
                        })),
                    };
                }
            }
            return { status: 404, headers: {}, body: Buffer.from('') };
        };

        const app = Fastify();
        registerResourceHubRoutes(app, {
            origin: 'http://yulor.test',
            verifyToken: async (tok) => {
                if (tok === 'web-alice') return { userId: 'alice', kind: 'web' };
                if (tok === 'sess-alice-1') return { userId: 'alice', kind: 'session', extras: { sessionId: 'sess-1' } };
                return null;
            },
            loadActor: async (id, kind, extras) => ({
                id,
                role: 'member',
                enabled: true,
                displayName: 'Alice',
                tokenKind: kind,
                sessionId: (extras as { sessionId?: string } | undefined)?.sessionId ?? null,
            }),
            loadAccountIdentity: async (id) => ({
                accountId: id,
                username: 'alice',
                role: 'member',
                corpId: 'c',
                unionId: 'u',
                dingtalkUserId: 'd',
                dingtalkOffboarded: false,
            }),
            verifySessionOwner: async () => true,
            readConfig: () => mockCfg,
            requestImpl,
            onAutoSyncConflict: (info) => { conflictAlerts.push(info.publicationId); },
        });
        await app.ready();

        try {
            const v1 = Buffer.from('<html>v1</html>', 'utf8').toString('base64');
            const v2 = Buffer.from('<html>v2</html>', 'utf8').toString('base64');
            const v3 = Buffer.from('<html>v3</html>', 'utf8').toString('base64');
            const pubRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/publish',
                headers: { authorization: 'Bearer web-alice' },
                payload: {
                    sessionId: 'sess-1',
                    messageId: 'm1',
                    kind: 'hosted_html',
                    name: 'Delta Report',
                    project: 'Platform',
                    type: 'Report',
                    filename: 'delta.html',
                    htmlBase64: v1,
                    autoSyncEnabled: true,
                },
            });
            expect(pubRes.statusCode).toBe(200);
            const pubId = pubRes.json().publication.id as string;

            // N5: two concurrent auto-sync calls serialize cleanly -> both 200, 0 false conflict alerts!
            const [syncA, syncB] = await Promise.all([
                app.inject({
                    method: 'POST',
                    url: '/v1/lmc/resource-hub/auto-sync-report',
                    headers: { authorization: 'Bearer sess-alice-1' },
                    payload: { publicationId: pubId, sessionId: 'sess-1', stage: 'final', filename: 'delta.html', htmlBase64: v2 },
                }),
                app.inject({
                    method: 'POST',
                    url: '/v1/lmc/resource-hub/auto-sync-report',
                    headers: { authorization: 'Bearer sess-alice-1' },
                    payload: { publicationId: pubId, sessionId: 'sess-1', stage: 'final', filename: 'delta.html', htmlBase64: v3 },
                }),
            ]);
            expect(syncA.statusCode).toBe(200);
            expect(syncB.statusCode).toBe(200);
            expect(conflictAlerts).toHaveLength(0);

            // N3: turning autoSync off mid-upload must NOT be undone when the in-flight upload finishes!
            const enteredReplace = new Promise<void>((resolve) => { replaceGate.entered = resolve; });
            const v4 = Buffer.from('<html>v4</html>', 'utf8').toString('base64');
            const inFlightSync = app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/auto-sync-report',
                headers: { authorization: 'Bearer sess-alice-1' },
                payload: { publicationId: pubId, sessionId: 'sess-1', stage: 'final', filename: 'delta.html', htmlBase64: v4 },
            });
            await enteredReplace;
            const toggleOff = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/resource-hub/publications/${pubId}/auto-sync`,
                headers: { authorization: 'Bearer web-alice' },
                payload: { enabled: false },
            });
            expect(toggleOff.statusCode).toBe(200);
            expect(toggleOff.json().publication.autoSyncEnabled).toBe(false);
            replaceGate.release?.();
            const syncDone = await inFlightSync;
            expect(syncDone.statusCode).toBe(200);
            expect(syncDone.json().publication.autoSyncEnabled).toBe(false);
            expect(resourceHubStore.findById('alice', pubId)?.autoSyncEnabled).toBe(false);

            // N6: sending readScope='' on update when upstream does not support readScope fails closed with 400
            const clearUnsupported = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/update',
                headers: { authorization: 'Bearer web-alice' },
                payload: {
                    publicationId: pubId,
                    resourceId: 'res_delta_1',
                    sessionId: 'sess-1',
                    messageId: 'm2',
                    kind: 'hosted_html',
                    expectedRevision: liveRev,
                    readScope: '',
                },
            });
            expect(clearUnsupported.statusCode).toBe(400);
            expect(clearUnsupported.json().error).toBe('unsupported_upstream_field');

            // Safe forceOverwrite CAS: if another colleague edited while conflict card was open, expectedRevision mismatch still returns 409!
            const staleForce = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/update',
                headers: { authorization: 'Bearer web-alice' },
                payload: {
                    publicationId: pubId,
                    resourceId: 'res_delta_1',
                    sessionId: 'sess-1',
                    messageId: 'm3',
                    kind: 'hosted_html',
                    expectedRevision: 'rev-older-than-live',
                    forceOverwrite: true,
                    filename: 'delta.html',
                    htmlBase64: v4,
                },
            });
            expect(staleForce.statusCode).toBe(409);
            expect(staleForce.json().liveRevision).toBe(liveRev);
        } finally {
            await app.close();
            if (prevPath === undefined) delete process.env.LMC_RESOURCE_HUB_PATH;
            else process.env.LMC_RESOURCE_HUB_PATH = prevPath;
            if (prevSecret === undefined) delete process.env.LMC_MCP_IDENTITY_SECRET;
            else process.env.LMC_MCP_IDENTITY_SECRET = prevSecret;
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
