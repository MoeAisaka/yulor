import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    buildCustomizedFigmaPluginZip,
    derivePersonalBridgeChannel,
    signFigmaBridgePluginToken,
    validateBridgeWsUrl,
    verifyFigmaBridgePluginToken,
} from './figmaBridge';
import {
    FIGMA_BRIDGE_PLUGIN_CODE_JS,
    FIGMA_BRIDGE_PLUGIN_MANIFEST,
    FIGMA_BRIDGE_PLUGIN_UI_HTML,
} from './figmaBridgePluginAssets';
import { mcpRelayAuditStore } from './relayAudit';
import { classifyRelayTool, evaluateRelayToolCall } from './relayPolicy';
import { registerMarketplaceRoutes } from './routes';
import { marketplaceStore, resetMarketplaceOAuthRuntimeStateForTests } from './store';
import type { McpRelayPolicy } from './types';

function readZipEntries(buf: Buffer): Record<string, string> {
    const out: Record<string, string> = {};
    let offset = 0;
    while (offset + 30 <= buf.length) {
        const sig = buf.readUInt32LE(offset);
        if (sig !== 0x04034b50) break;
        const nameLen = buf.readUInt16LE(offset + 26);
        const extraLen = buf.readUInt16LE(offset + 28);
        const size = buf.readUInt32LE(offset + 18);
        const nameStart = offset + 30;
        const name = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
        const dataStart = nameStart + nameLen + extraLen;
        const data = buf.subarray(dataStart, dataStart + size).toString('utf8');
        out[name] = data;
        offset = dataStart + size;
    }
    return out;
}

const BRIDGE_SECRET = 'yulor-test-figma-bridge-secret-32chars';

const FIGMA_BRIDGE_POLICY: McpRelayPolicy = {
    enabled: true,
    preset: 'figma_bridge',
    defaultWritePolicy: 'deny',
    failClosedUnknownTools: true,
    requireResourceKeyForWrite: true,
    allowMemberPersonalResources: true,
    bridgeConfig: {
        wsPublicUrl: 'wss://bridge.example.com/figma-bridge-ws',
    },
    resourceRules: [
        {
            resourceKey: 'corp-design-system',
            label: 'Design System (Read-Only)',
            mode: 'read_only',
        },
        {
            resourceKey: 'corp-campaign',
            label: 'Campaign Workspace',
            mode: 'restricted_write',
            allowedDepartments: ['Design'],
        },
    ],
};

describe('Figma Bridge Governance, Token Interop & Plugin ZIP', () => {
    let prevDataDir: string | undefined;
    let prevMasterKey: string | undefined;
    let tempDir: string;

    beforeEach(() => {
        prevDataDir = process.env.DATA_DIR;
        prevMasterKey = process.env.LMC_MASTER_KEY;
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-figma-bridge-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_MASTER_KEY = 'a'.repeat(64);
        resetMarketplaceOAuthRuntimeStateForTests();
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        resetMarketplaceOAuthRuntimeStateForTests();
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('keeps embedded plugin assets byte-synchronized with deploy/lmc/figma-bridge/figma-plugin/*', () => {
        const pluginDir = resolve(__dirname, '../../../../../deploy/lmc/figma-bridge/figma-plugin');
        expect(FIGMA_BRIDGE_PLUGIN_MANIFEST.trim()).toBe(readFileSync(join(pluginDir, 'manifest.json'), 'utf8').trim());
        expect(FIGMA_BRIDGE_PLUGIN_CODE_JS.trim()).toBe(readFileSync(join(pluginDir, 'code.js'), 'utf8').trim());
        expect(FIGMA_BRIDGE_PLUGIN_UI_HTML.trim()).toBe(readFileSync(join(pluginDir, 'ui.html'), 'utf8').trim());
    });

    it('produces HMAC yfb1 tokens byte-compatible with deploy/lmc/figma-bridge/server/auth.mjs', async () => {
        const authPath = resolve(__dirname, '../../../../../deploy/lmc/figma-bridge/server/auth.mjs');
        const bridgeAuth = await import(pathToFileURL(authPath).href) as {
            verifyBridgePluginToken: (secret: string, token: string, nowMs?: number) => Record<string, unknown> | null;
        };
        const signed = signFigmaBridgePluginToken(BRIDGE_SECRET, {
            channel: 'corp-design-system',
            kind: 'protected',
            label: 'Design System',
            readReplica: true,
            ttlSeconds: 3600,
        });
        const verifiedByServer = verifyFigmaBridgePluginToken(BRIDGE_SECRET, signed.token);
        const verifiedByBridge = bridgeAuth.verifyBridgePluginToken(BRIDGE_SECRET, signed.token);
        expect(verifiedByServer).toMatchObject({
            channel: 'corp-design-system',
            kind: 'protected',
            readReplica: true,
        });
        expect(verifiedByBridge).toMatchObject({
            channel: 'corp-design-system',
            kind: 'protected',
            readReplica: true,
        });
        // Wrong secret fails verification
        expect(bridgeAuth.verifyBridgePluginToken('wrong-secret-0000000000000', signed.token)).toBeNull();
    });

    it('validates Bridge WebSocket URLs strictly and builds a valid pre-configured plugin ZIP', () => {
        expect(validateBridgeWsUrl('https://bridge.example.com/ws')).toBeNull();
        expect(validateBridgeWsUrl('wss://user:pass@bridge.example.com/ws')).toBeNull();
        expect(validateBridgeWsUrl('wss://bridge.example.com/ws";alert(1)//')).toBeNull();
        expect(validateBridgeWsUrl('wss://bridge.example.com/figma-bridge-ws')).toEqual({
            wsUrl: 'wss://bridge.example.com/figma-bridge-ws',
            wsOrigin: 'wss://bridge.example.com',
            httpOrigin: 'https://bridge.example.com',
            isPlainWs: false,
        });

        const zip = buildCustomizedFigmaPluginZip('wss://bridge.example.com/figma-bridge-ws', 'Acme Figma Bridge');
        const entries = readZipEntries(zip);
        expect(Object.keys(entries).sort()).toEqual([
            'yulor-figma-bridge-plugin/README.txt',
            'yulor-figma-bridge-plugin/code.js',
            'yulor-figma-bridge-plugin/manifest.json',
            'yulor-figma-bridge-plugin/ui.html',
        ]);
        const manifest = JSON.parse(entries['yulor-figma-bridge-plugin/manifest.json']);
        expect(manifest.name).toBe('Acme Figma Bridge');
        expect(manifest.networkAccess.allowedDomains).toEqual([
            'wss://bridge.example.com',
            'https://bridge.example.com',
        ]);
        expect(entries['yulor-figma-bridge-plugin/ui.html']).toContain('const DEFAULT_WS_URL = "wss://bridge.example.com/figma-bridge-ws";');
        expect(entries['yulor-figma-bridge-plugin/ui.html']).not.toContain('__YULOR_BRIDGE_WS_URL__');
    });

    it('enforces figma_bridge read/write/personal-channel isolation and fails closed on unknown tools', () => {
        expect(classifyRelayTool('list_channels', FIGMA_BRIDGE_POLICY)).toBe('read');
        expect(classifyRelayTool('join_channel', FIGMA_BRIDGE_POLICY)).toBe('read');
        expect(classifyRelayTool('get_document_info', FIGMA_BRIDGE_POLICY)).toBe('read');
        expect(classifyRelayTool('export_node_as_image', FIGMA_BRIDGE_POLICY)).toBe('read');
        expect(classifyRelayTool('set_text_content', FIGMA_BRIDGE_POLICY)).toBe('write');
        expect(classifyRelayTool('create_frame', FIGMA_BRIDGE_POLICY)).toBe('write');
        expect(classifyRelayTool('unlisted_magic_tool', FIGMA_BRIDGE_POLICY)).toBe('unknown');

        const personalClaims = {
            'u-alice-draft': {
                resourceKey: 'u-alice-draft',
                label: 'Alice Draft',
                ownerAccountId: 'alice',
                ownerName: 'Alice',
                createdAt: 1000,
            },
        };
        const alice = { accountId: 'alice', role: 'member' as const, department: 'Engineering' };
        const bob = { accountId: 'bob', role: 'member' as const, department: 'Design' };

        // Read on protected read_only channel is allowed for both
        expect(evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, alice, 'get_document_info', { channel: 'corp-design-system' }).allowed).toBe(true);
        // Write on protected read_only channel is denied
        const roDeny = evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, bob, 'set_text_content', { channel: 'corp-design-system', nodeId: '1:1', text: 'x' });
        expect(roDeny.allowed).toBe(false);
        expect(roDeny.reason).toBe('resource_read_only');

        // Restricted write allows Design dept (Bob), denies Engineering (Alice)
        expect(evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, bob, 'create_frame', { channel: 'corp-campaign' }).allowed).toBe(true);
        expect(evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, alice, 'create_frame', { channel: 'corp-campaign' }).allowed).toBe(false);

        // Personal channel: Alice can read & write; Bob CANNOT read, join, OR write!
        expect(evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, alice, 'get_document_info', { channel: 'u-alice-draft' }).allowed).toBe(true);
        expect(evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, alice, 'create_frame', { channel: 'u-alice-draft' }).allowed).toBe(true);
        const bobReadDeny = evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, bob, 'get_document_info', { channel: 'u-alice-draft' });
        expect(bobReadDeny.allowed).toBe(false);
        expect(bobReadDeny.reason).toBe('personal_resource_owned_by_other');
        const bobJoinDeny = evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, bob, 'join_channel', { channel: 'u-alice-draft' });
        expect(bobJoinDeny.allowed).toBe(false);
        expect(bobJoinDeny.reason).toBe('personal_resource_owned_by_other');
        const bobWriteDeny = evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, bob, 'create_frame', { channel: 'u-alice-draft' });
        expect(bobWriteDeny.allowed).toBe(false);
        expect(bobWriteDeny.reason).toBe('personal_resource_owned_by_other');

        // Missing channel on write fails closed
        const missingCh = evaluateRelayToolCall(FIGMA_BRIDGE_POLICY, personalClaims, alice, 'create_frame', { name: 'NoChannel' });
        expect(missingCh.allowed).toBe(false);
        expect(missingCh.reason).toBe('missing_resource_key');

        // Derived personal channel IDs are deterministic and safe
        expect(derivePersonalBridgeChannel('alice_01', 'Home Redesign!')).toMatch(/^u-alice_01-[a-f0-9]{6}-home-redesign$/);
    });

    it('serves relay-policy CRUD, token minting, ACL-filtered bridge channels, plugin ZIP, and header-injected mcp-relay end-to-end', async () => {
        const receivedMcpHeaders: Array<Record<string, string | string[] | undefined>> = [];
        const disconnectedChannels: Array<{ channel: string; minRev: number | null }> = [];
        const syncedRevPayloads: Array<{ authoritative?: boolean; minChannelRev?: Record<string, number> }> = [];
        let failNextDisconnect = false;
        let bridgeDegraded = false;

        const mockBridge: Server = createServer((req, res) => {
            const secret = req.headers['x-yulor-bridge-secret'];
            if (secret !== BRIDGE_SECRET) {
                res.writeHead(401, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ error: 'unauthorized' }));
                return;
            }
            if (req.method === 'GET' && req.url === '/internal/channels') {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({
                    ok: true,
                    revocationStoreDegraded: bridgeDegraded,
                    channels: [
                        { id: 'corp-design-system', kind: 'protected', ownerAccountId: null, label: 'Design System', documentName: 'DS v2', connected: true, writable: true, primaryCount: 1, replicaCount: 2, totalClients: 3, inFlight: 0, writeQueueDepth: 0, readCount: 40, writeCount: 0, cacheHits: 28, lastActiveAt: Date.now() },
                        { id: 'u-alice-lab', kind: 'personal', ownerAccountId: 'alice', label: 'Alice Lab', documentName: 'Alice', connected: true, writable: true, primaryCount: 1, replicaCount: 0, totalClients: 1, inFlight: 0, writeQueueDepth: 0, readCount: 3, writeCount: 1, cacheHits: 0, lastActiveAt: Date.now() },
                        { id: 'u-bob-secret', kind: 'personal', ownerAccountId: 'bob', label: 'Bob Secret', documentName: 'Bob', connected: true, writable: true, primaryCount: 1, replicaCount: 0, totalClients: 1, inFlight: 0, writeQueueDepth: 0, readCount: 1, writeCount: 0, cacheHits: 0, lastActiveAt: Date.now() },
                    ],
                }));
                return;
            }
            if (req.method === 'POST' && req.url === '/internal/revocations/sync') {
                const chunks: Buffer[] = [];
                req.on('data', (c) => chunks.push(c));
                req.on('end', () => {
                    let body: { authoritative?: boolean; minChannelRev?: Record<string, number> } = {};
                    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {}
                    syncedRevPayloads.push(body);
                    if (body.authoritative === true) bridgeDegraded = false;
                    res.writeHead(200, { 'content-type': 'application/json' });
                    res.end(JSON.stringify({ ok: true, synced: Object.keys(body.minChannelRev ?? {}).length, disconnectedSockets: 0 }));
                });
                return;
            }
            if (req.method === 'POST' && req.url?.startsWith('/internal/channels/') && req.url.endsWith('/disconnect')) {
                const ch = decodeURIComponent(req.url.slice('/internal/channels/'.length, -'/disconnect'.length));
                const chunks: Buffer[] = [];
                req.on('data', (c) => chunks.push(c));
                req.on('end', () => {
                    if (failNextDisconnect) {
                        failNextDisconnect = false;
                        res.writeHead(503, { 'content-type': 'application/json' });
                        res.end(JSON.stringify({ ok: false, error: 'bridge_temporarily_unavailable' }));
                        return;
                    }
                    let body: { minRev?: number } = {};
                    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {}
                    disconnectedChannels.push({ channel: ch, minRev: typeof body.minRev === 'number' ? body.minRev : null });
                    res.writeHead(200, { 'content-type': 'application/json' });
                    res.end(JSON.stringify({ ok: true, disconnectedSockets: 1, minRev: body.minRev ?? 1 }));
                });
                return;
            }
            if (req.method === 'POST' && req.url === '/mcp') {
                receivedMcpHeaders.push({ ...req.headers });
                const chunks: Buffer[] = [];
                req.on('data', (c) => chunks.push(c));
                req.on('end', () => {
                    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    res.writeHead(200, { 'content-type': 'application/json' });
                    res.end(JSON.stringify({
                        jsonrpc: '2.0',
                        id: body.id ?? 1,
                        result: { content: [{ type: 'text', text: JSON.stringify({ echoedActor: req.headers['x-yulor-actor-id'], visible: req.headers['x-yulor-visible-channels'] }) }] },
                    }));
                });
                return;
            }
            res.writeHead(404);
            res.end();
        });

        await new Promise<void>((r) => mockBridge.listen(0, '127.0.0.1', r));
        const addr = mockBridge.address() as { port: number };
        const mcpUrl = `http://127.0.0.1:${addr.port}/mcp`;

        const created = marketplaceStore.createAdminCatalogItem('admin1', {
            kind: 'mcp',
            name: 'Team Figma Bridge',
            description: 'Shared team Figma plugin bridge',
            category: 'design',
            policy: 'required',
            mcp: {
                serverName: 'figma-bridge',
                transport: 'http',
                url: mcpUrl,
                headers: { 'X-Yulor-Bridge-Secret': BRIDGE_SECRET },
                serverRelay: true,
                relayPolicy: FIGMA_BRIDGE_POLICY,
                fields: [],
            },
        });

        const app = Fastify({ logger: false });
        const ADMIN_WEB = 'A'.repeat(43);
        const ALICE_WEB = 'B'.repeat(43);
        const BOB_WEB = 'D'.repeat(43);
        const ALICE_SESS = 'C'.repeat(43);
        registerMarketplaceRoutes(app, {
            origin: 'https://yulor.example.com',
            verifyToken: async (tok) => {
                if (tok === ADMIN_WEB) return { userId: 'admin1', kind: 'web' };
                if (tok === ALICE_WEB) return { userId: 'alice', kind: 'web' };
                if (tok === BOB_WEB) return { userId: 'bob', kind: 'web' };
                if (tok === ALICE_SESS) return { userId: 'alice', kind: 'session', extras: { sessionId: 'sess-alice' } };
                return null;
            },
            loadAccountRole: async (id) => {
                if (id === 'admin1') return { id: 'admin1', role: 'admin', enabled: true };
                if (id === 'alice' || id === 'bob') return { id, role: 'member', enabled: true };
                return null;
            },
            loadAccountIdentity: async (id) => ({
                accountId: id,
                displayName: id.toUpperCase(),
                topDeptName: id === 'bob' ? 'Design' : 'Engineering',
                deptPath: id === 'bob' ? 'Design' : 'Engineering',
            }),
        });

        try {
            // 1. Alice mints personal bridge token & auto-registers claim
            const aliceTokRes = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/items/${created.id}/bridge-token`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
                payload: { channel: 'u-alice-lab', label: 'Alice Lab' },
            });
            expect(aliceTokRes.statusCode).toBe(200);
            const aliceTokBody = aliceTokRes.json();
            expect(aliceTokBody.channel).toBe('u-alice-lab');
            expect(verifyFigmaBridgePluginToken(BRIDGE_SECRET, aliceTokBody.token)).toMatchObject({
                channel: 'u-alice-lab',
                kind: 'personal',
                ownerAccountId: 'alice',
                readReplica: false,
            });

            // 2. Bob cannot mint token on Alice's channel or protected channel
            const bobHijack = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/items/${created.id}/bridge-token`,
                headers: { authorization: `Bearer ${BOB_WEB}` },
                payload: { channel: 'u-alice-lab' },
            });
            expect(bobHijack.statusCode).toBe(409);

            const bobAdminMint = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/admin/items/${created.id}/bridge-token`,
                headers: { authorization: `Bearer ${BOB_WEB}` },
                payload: { channel: 'corp-design-system', readReplica: true },
            });
            expect(bobAdminMint.statusCode).toBe(403);

            // 3. Admin mints readReplica protected token
            const adminMint = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/admin/items/${created.id}/bridge-token`,
                headers: { authorization: `Bearer ${ADMIN_WEB}` },
                payload: { channel: 'corp-design-system', readReplica: true },
            });
            expect(adminMint.statusCode).toBe(200);
            expect(verifyFigmaBridgePluginToken(BRIDGE_SECRET, adminMint.json().token)).toMatchObject({
                channel: 'corp-design-system',
                kind: 'protected',
                readReplica: true,
            });

            // 4. Bridge live channels endpoint filters strictly by ACL (Alice sees protected + own personal, NOT Bob's)
            const aliceChannels = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/items/${created.id}/bridge-channels`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
            });
            expect(aliceChannels.statusCode).toBe(200);
            expect(aliceChannels.json().bridgeOnline).toBe(true);
            expect(aliceChannels.json().channels.map((c: any) => c.id)).toEqual(['corp-design-system', 'u-alice-lab']);

            const adminChannels = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/items/${created.id}/bridge-channels`,
                headers: { authorization: `Bearer ${ADMIN_WEB}` },
            });
            expect(adminChannels.json().channels.map((c: any) => c.id)).toEqual(['corp-design-system', 'u-alice-lab', 'u-bob-secret']);

            // 5. Plugin ZIP endpoint returns valid customized archive
            const zipRes = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/items/${created.id}/bridge-plugin.zip`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
            });
            expect(zipRes.statusCode).toBe(200);
            expect(zipRes.headers['content-type']).toBe('application/zip');
            const zipEntries = readZipEntries(zipRes.rawPayload);
            expect(JSON.parse(zipEntries['yulor-figma-bridge-plugin/manifest.json']).networkAccess.allowedDomains).toEqual([
                'wss://bridge.example.com',
                'https://bridge.example.com',
            ]);

            // 6. MCP Relay injects authoritative X-Yulor-Actor-* headers (cannot be spoofed) & blocks write to read-only channel
            const readRes = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/mcp-relay/${created.id}`,
                headers: {
                    authorization: `Bearer ${ALICE_SESS}`,
                    'content-type': 'application/json',
                    'x-yulor-actor-id': 'admin1',
                    'x-yulor-actor-role': 'admin',
                },
                payload: {
                    jsonrpc: '2.0',
                    id: 11,
                    method: 'tools/call',
                    params: { name: 'get_document_info', arguments: { channel: 'corp-design-system' } },
                },
            });
            expect(readRes.statusCode).toBe(200);
            expect(receivedMcpHeaders).toHaveLength(1);
            expect(receivedMcpHeaders[0]['x-yulor-actor-id']).toBe('alice');
            expect(receivedMcpHeaders[0]['x-yulor-actor-role']).toBe('member');
            expect(String(receivedMcpHeaders[0]['x-yulor-visible-channels']).split(',').sort()).toEqual([
                'corp-campaign',
                'corp-design-system',
                'u-alice-lab',
            ]);

            const denyWrite = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/mcp-relay/${created.id}`,
                headers: { authorization: `Bearer ${ALICE_SESS}`, 'content-type': 'application/json' },
                payload: {
                    jsonrpc: '2.0',
                    id: 12,
                    method: 'tools/call',
                    params: { name: 'set_text_content', arguments: { channel: 'corp-design-system', nodeId: '1:1', text: 'hijack' } },
                },
            });
            expect(denyWrite.statusCode).toBe(200);
            expect(denyWrite.json().error.code).toBe(-32003);
            expect(receivedMcpHeaders).toHaveLength(1); // Never reached upstream!
            expect(mcpRelayAuditStore.list({ itemId: created.id, decision: 'deny' })).toHaveLength(1);

            // 7. Admin promoting `u-alice-lab` to a protected rule evicts Alice's personal claim & disconnects bridge channel!
            const updateRes = await app.inject({
                method: 'PUT',
                url: `/v1/lmc/marketplace/admin/items/${created.id}/relay-policy`,
                headers: { authorization: `Bearer ${ADMIN_WEB}` },
                payload: {
                    ...FIGMA_BRIDGE_POLICY,
                    resourceRules: [
                        ...FIGMA_BRIDGE_POLICY.resourceRules,
                        { resourceKey: 'u-alice-lab', label: 'Promoted Team Channel', mode: 'read_only' },
                    ],
                },
            });
            expect(updateRes.statusCode).toBe(200);
            expect(updateRes.json().evictedPersonalKeys).toEqual(['u-alice-lab']);
            expect(disconnectedChannels).toContainEqual({ channel: 'u-alice-lab', minRev: 1 });

            // 8. Releasing a personal channel bumps channel rev, disconnects with minRev: 1, and re-minted tokens carry rev: 1
            const firstTemp = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/items/${created.id}/bridge-token`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
                payload: { channel: 'u-alice-temp', label: 'Temp' },
            });
            expect(verifyFigmaBridgePluginToken(BRIDGE_SECRET, firstTemp.json().token)?.rev).toBe(0);

            const delRes = await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/marketplace/items/${created.id}/relay-resources/u-alice-temp`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
            });
            expect(delRes.statusCode).toBe(200);
            expect(delRes.json().removed).toBe(true);
            expect(disconnectedChannels).toContainEqual({ channel: 'u-alice-temp', minRev: 1 });

            const secondTemp = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/items/${created.id}/bridge-token`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
                payload: { channel: 'u-alice-temp', label: 'Temp Reclaimed' },
            });
            expect(secondTemp.statusCode).toBe(200);
            expect(verifyFigmaBridgePluginToken(BRIDGE_SECRET, secondTemp.json().token)?.rev).toBe(1);

            // 9. Failed disconnect during Bridge outage is compensated via /internal/revocations/sync on next Bridge call & X-Yulor-Channel-Min-Revs on /mcp-relay
            failNextDisconnect = true;
            const prevSyncCount = syncedRevPayloads.length;
            const delAgain = await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/marketplace/items/${created.id}/relay-resources/u-alice-temp`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
            });
            expect(delAgain.statusCode).toBe(200);
            expect(syncedRevPayloads.length).toBe(prevSyncCount); // Failed disconnect didn't falsely mark synced

            const compensateRes = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/items/${created.id}/bridge-channels`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
            });
            expect(compensateRes.statusCode).toBe(200);
            expect(syncedRevPayloads.length).toBeGreaterThan(prevSyncCount);
            expect(syncedRevPayloads[syncedRevPayloads.length - 1]).toMatchObject({
                authoritative: true,
                minChannelRev: {
                    'u-alice-lab': 1,
                    'u-alice-temp': 2,
                },
            });

            // 10. Even when Yulor Server already cached the same digest, a degraded Bridge restart triggers forced authoritative sync recovery
            const countBeforeDegraded = syncedRevPayloads.length;
            bridgeDegraded = true;
            const degradedProbe = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/items/${created.id}/bridge-channels`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
            });
            expect(degradedProbe.statusCode).toBe(200);
            expect(syncedRevPayloads.length).toBe(countBeforeDegraded + 1);
            expect(syncedRevPayloads[syncedRevPayloads.length - 1].authoritative).toBe(true);
            expect(bridgeDegraded).toBe(false);

            await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/mcp-relay/${created.id}`,
                headers: { authorization: `Bearer ${ALICE_SESS}`, 'content-type': 'application/json' },
                payload: {
                    jsonrpc: '2.0',
                    id: 19,
                    method: 'tools/call',
                    params: { name: 'get_document_info', arguments: { channel: 'corp-design-system' } },
                },
            });
            expect(receivedMcpHeaders[receivedMcpHeaders.length - 1]['x-yulor-channel-min-revs']).toBe('u-alice-lab:1,u-alice-temp:2');

            // 11. create_page is classified as write: blocked on read_only team channel, allowed on writable personal channel
            expect(classifyRelayTool('create_page', FIGMA_BRIDGE_POLICY)).toBe('write');
            const createPageDenied = evaluateRelayToolCall(
                FIGMA_BRIDGE_POLICY,
                {},
                { accountId: 'alice', role: 'member', department: 'Engineering' },
                'create_page',
                { channel: 'corp-design-system', name: 'Illegal Page' },
            );
            expect(createPageDenied.allowed).toBe(false);
            expect(createPageDenied.reason).toBe('resource_read_only');

            const createPageAllowed = evaluateRelayToolCall(
                FIGMA_BRIDGE_POLICY,
                { 'u-alice-lab': { resourceKey: 'u-alice-lab', ownerAccountId: 'alice', ownerName: 'Alice', label: 'Alice Lab', createdAt: Date.now() } },
                { accountId: 'alice', role: 'member', department: 'Engineering' },
                'create_page',
                { channel: 'u-alice-lab', name: 'Draft Page' },
            );
            expect(createPageAllowed.allowed).toBe(true);
        } finally {
            await app.close();
            await new Promise<void>((r) => mockBridge.close(() => r()));
        }
    });
});
