import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import {
    canonicalizePrivateIpv4,
    isProbeAddressAllowed,
    probeMarketplaceMcpItem,
    type MarketplaceProbeTarget,
    type PinnedProbeHttpRequest,
    type PinnedProbeHttpResponse,
} from './probe';
import { formatMarketplaceValidationError } from './routes';
import { marketplaceStore } from './store';
import { isTrustedAttestingMachineRecord, resolveAllowedPersonalPrivateIps } from '../access/forbiddenAgentHosts';
import { portableSshStore } from '../access/portableSsh';

function makeResp(
    body: string,
    init: { status?: number; headers?: Record<string, string> } = {},
): PinnedProbeHttpResponse {
    const normalized: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(init.headers ?? {})) {
        normalized[k.toLowerCase()] = v;
    }
    return { status: init.status ?? 200, headers: normalized, body };
}

describe('isProbeAddressAllowed (SSRF & private-range policy)', () => {
    it('allows only public unicast for member-supplied URLs and blocks private/CGNAT/metadata/IPv6 ranges', () => {
        expect(isProbeAddressAllowed('93.184.216.34', false)).toBe(true);
        expect(isProbeAddressAllowed('2606:2800:220:1:248:1893:25c8:1946', false)).toBe(true);

        const blockedForMembers = [
            '127.0.0.1',
            '0.0.0.0',
            '169.254.169.254',
            '100.100.100.200',
            '100.64.0.1',
            '10.0.0.5',
            '172.16.0.10',
            '192.168.1.50',
            '224.0.0.1',
            '::1',
            '::',
            'fc00::1',
            'fd00:ec2::254',
            'fe80::1',
            '64:ff9b::127.0.0.1',
            '2002:7f00:0001::1',
            '::ffff:127.0.0.1',
            '::ffff:192.168.1.10',
            '::10.0.0.1',
        ];
        for (const ip of blockedForMembers) {
            expect(isProbeAddressAllowed(ip, false), `expected member to be blocked from ${ip}`).toBe(false);
        }
    });

    it('allows RFC1918 LAN targets for admin/team-controlled URLs while still blocking loopback and metadata', () => {
        expect(isProbeAddressAllowed('192.168.10.25', true)).toBe(true);
        expect(isProbeAddressAllowed('10.20.30.40', true)).toBe(true);
        expect(isProbeAddressAllowed('172.16.5.9', true)).toBe(true);

        for (const alwaysBlocked of ['127.0.0.1', '0.0.0.0', '169.254.169.254', '100.100.100.200', '::1', 'fd00:ec2::254', 'fe80::1', '64:ff9b::169.254.169.254']) {
            expect(isProbeAddressAllowed(alwaysBlocked, true), `expected admin to stay blocked from ${alwaysBlocked}`).toBe(false);
        }
    });
});

describe('probeMarketplaceMcpItem', () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

    it('pins the validated DNS IP across initialize and tools/list (zero second DNS resolution / no TOCTOU)', async () => {
        const lookupMock = vi.fn(publicLookup);
        const requestMock = vi.fn<(req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>>()
            .mockResolvedValueOnce(makeResp(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    result: {
                        protocolVersion: '2024-11-05',
                        serverInfo: { name: 'demo-mcp', version: '1.2.3' },
                    },
                }),
                { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-abc' } },
            ))
            .mockResolvedValueOnce(makeResp(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: 2,
                    result: { tools: [{ name: 't1' }, { name: 't2' }, { name: 't3' }] },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ));

        const target: MarketplaceProbeTarget = {
            kind: 'resolved',
            itemId: 'demo-http',
            serverName: 'demo-http',
            isAdminControlled: true,
            spec: {
                itemId: 'demo-http',
                name: 'Demo HTTP',
                serverName: 'demo-http',
                transport: 'http',
                locked: false,
                blindProxy: true,
                url: 'https://mcp.example.com/mcp',
                headers: { Authorization: 'Bearer secret-token-must-never-echo' },
            },
        };

        const res = await probeMarketplaceMcpItem(target, {
            requestImpl: requestMock,
            lookupImpl: lookupMock,
        });

        expect(res.ok).toBe(true);
        expect(res.status).toBe('healthy');
        expect(res.httpStatus).toBe(200);
        expect(res.toolsCount).toBe(3);
        expect(res.serverInfo).toEqual({ name: 'demo-mcp', version: '1.2.3' });
        expect(JSON.stringify(res)).not.toContain('secret-token-must-never-echo');
        expect(lookupMock).toHaveBeenCalledTimes(1);
        expect(requestMock).toHaveBeenCalledTimes(2);
        expect(requestMock.mock.calls[0][0].pinnedAddress).toBe('93.184.216.34');
        expect(requestMock.mock.calls[1][0].pinnedAddress).toBe('93.184.216.34');
        expect(requestMock.mock.calls[1][0].headers['Mcp-Session-Id']).toBe('sess-abc');
    });

    it('parses SSE-framed Streamable HTTP initialize + tools/list payloads', async () => {
        const sseInit = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"sse-srv"}}}\n\n';
        const sseTools = 'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"a"}]}}\n\n';
        const requestMock = vi.fn<(req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>>()
            .mockResolvedValueOnce(makeResp(sseInit, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
            .mockResolvedValueOnce(makeResp(sseTools, { status: 200, headers: { 'content-type': 'text/event-stream' } }));

        const res = await probeMarketplaceMcpItem({
            kind: 'resolved',
            itemId: 'stream-sse',
            serverName: 'stream-sse',
            isAdminControlled: false,
            spec: {
                itemId: 'stream-sse',
                name: 'Stream SSE',
                serverName: 'stream-sse',
                transport: 'http',
                locked: false,
                blindProxy: false,
                url: 'https://mcp.example.com/stream',
            },
        }, { requestImpl: requestMock, lookupImpl: publicLookup });

        expect(res.ok).toBe(true);
        expect(res.status).toBe('healthy');
        expect(res.toolsCount).toBe(1);
        expect(res.serverInfo).toEqual({ name: 'sse-srv' });
    });

    it('reports auth_failed on HTTP 401 without echoing response body or secrets', async () => {
        const requestMock = vi.fn<(req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>>()
            .mockResolvedValueOnce(makeResp('Invalid Bearer secret-123', { status: 401 }));

        const res = await probeMarketplaceMcpItem({
            kind: 'resolved',
            itemId: 'auth-mcp',
            serverName: 'auth-mcp',
            isAdminControlled: false,
            spec: {
                itemId: 'auth-mcp',
                name: 'Auth MCP',
                serverName: 'auth-mcp',
                transport: 'http',
                locked: false,
                blindProxy: true,
                url: 'https://mcp.example.com/auth',
                headers: { Authorization: 'Bearer secret-123' },
            },
        }, { requestImpl: requestMock, lookupImpl: publicLookup });

        expect(res.ok).toBe(false);
        expect(res.status).toBe('auth_failed');
        expect(res.httpStatus).toBe(401);
        expect(JSON.stringify(res)).not.toContain('secret-123');
    });

    it('falls back to pinned SSE GET when sse transport rejects POST with 400', async () => {
        const requestMock = vi.fn<(req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>>()
            .mockResolvedValueOnce(makeResp('Bad Request', { status: 400 }))
            .mockResolvedValueOnce(makeResp('', { status: 200, headers: { 'content-type': 'text/event-stream' } }));

        const res = await probeMarketplaceMcpItem({
            kind: 'resolved',
            itemId: 'legacy-sse',
            serverName: 'legacy-sse',
            isAdminControlled: false,
            spec: {
                itemId: 'legacy-sse',
                name: 'Legacy SSE',
                serverName: 'legacy-sse',
                transport: 'sse',
                locked: false,
                blindProxy: false,
                url: 'https://mcp.example.com/sse',
            },
        }, { requestImpl: requestMock, lookupImpl: publicLookup });

        expect(res.ok).toBe(true);
        expect(res.status).toBe('healthy');
        expect(requestMock).toHaveBeenCalledTimes(2);
        expect(requestMock.mock.calls[1][0].method).toBe('GET');
        expect(requestMock.mock.calls[1][0].pinnedAddress).toBe('93.184.216.34');
    });

    it('blocks private LAN, CGNAT, loopback, and metadata IPs for non-admin URLs', async () => {
        const requestMock = vi.fn<(req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>>();
        for (const badIp of ['127.0.0.1', '169.254.169.254', '100.100.100.200', '192.168.1.10', '10.0.0.2', '::1', 'fc00::1']) {
            const res = await probeMarketplaceMcpItem({
                kind: 'resolved',
                itemId: 'rebind',
                serverName: 'rebind',
                isAdminControlled: false,
                spec: {
                    itemId: 'rebind',
                    name: 'Rebind',
                    serverName: 'rebind',
                    transport: 'http',
                    locked: false,
                    blindProxy: false,
                    url: 'https://rebind.example.com/mcp',
                },
            }, {
                requestImpl: requestMock,
                lookupImpl: async () => [{ address: badIp }],
            });
            expect(res.ok).toBe(false);
            expect(res.status).toBe('unreachable');
        }
        expect(requestMock).not.toHaveBeenCalled();
    });

    it('allows RFC1918 LAN target when URL is admin/team-controlled', async () => {
        const requestMock = vi.fn<(req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>>()
            .mockResolvedValueOnce(makeResp(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'lan-mcp' } } })))
            .mockResolvedValueOnce(makeResp(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [] } })));

        const res = await probeMarketplaceMcpItem({
            kind: 'resolved',
            itemId: 'team-lan',
            serverName: 'team-lan',
            isAdminControlled: true,
            spec: {
                itemId: 'team-lan',
                name: 'Team LAN',
                serverName: 'team-lan',
                transport: 'http',
                locked: true,
                blindProxy: true,
                url: 'http://192.168.10.20:8080/mcp',
            },
        }, { requestImpl: requestMock });

        expect(res.ok).toBe(true);
        expect(res.status).toBe('healthy');
        expect(requestMock.mock.calls[0][0].pinnedAddress).toBe('192.168.10.20');
    });

    it('blocks 3xx redirects instead of following them', async () => {
        const requestMock = vi.fn<(req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>>()
            .mockResolvedValueOnce(makeResp('', { status: 302, headers: { location: 'http://169.254.169.254/latest' } }));

        const res = await probeMarketplaceMcpItem({
            kind: 'resolved',
            itemId: 'redir',
            serverName: 'redir',
            isAdminControlled: false,
            spec: {
                itemId: 'redir',
                name: 'Redir',
                serverName: 'redir',
                transport: 'http',
                locked: false,
                blindProxy: false,
                url: 'https://mcp.example.com/redirect',
            },
        }, { requestImpl: requestMock, lookupImpl: publicLookup });

        expect(res.ok).toBe(false);
        expect(res.status).toBe('unreachable');
        expect(res.httpStatus).toBe(302);
    });

    it('returns configured_local / not_configured for builtin and missing-field targets', async () => {
        const builtinRes = await probeMarketplaceMcpItem({
            kind: 'builtin',
            itemId: 'lmc',
            serverName: 'lmc',
            missingFields: [],
        });
        expect(builtinRes.ok).toBe(true);
        expect(builtinRes.status).toBe('configured_local');

        const missingRes = await probeMarketplaceMcpItem({
            kind: 'missing_fields',
            itemId: 'dingtalk-docs',
            serverName: 'dingtalk-docs',
            transport: 'http',
            missingFields: ['endpointUrl'],
        });
        expect(missingRes.ok).toBe(false);
        expect(missingRes.status).toBe('not_configured');
        expect(missingRes.missingFields).toEqual(['endpointUrl']);
    });
});

describe('formatMarketplaceValidationError', () => {
    it('returns structured field paths and unrecognized keys for Zod errors', () => {
        const schema = z.object({
            kind: z.enum(['mcp', 'skill']),
            mcp: z.object({ serverName: z.string().regex(/^[a-z0-9-]+$/) }).strict().optional(),
        }).strict();
        const parsed = schema.safeParse({
            kind: 'mcp',
            mcp: { serverName: 'BAD NAME', extraKey: 1 },
            unknownTop: true,
        });
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
            const formatted = formatMarketplaceValidationError(parsed.error);
            expect(formatted.issues.length).toBeGreaterThanOrEqual(2);
            expect(formatted.message).toContain('mcp.serverName');
            expect(formatted.message).toContain('输入参数格式无效');
            expect(formatted.issues.some((i) => i.code === 'unrecognized_keys' && i.message.includes('extraKey'))).toBe(true);
        }
    });
});

describe('resolveMcpItemForProbe provenance & anti-exfiltration', () => {
    it('blocks member-authored URLs embedding ${secret:...} from forging admin provenance or leaking managed secrets', () => {
        const tmpDir = mkdtempSync(join(os.tmpdir(), 'yulor-probe-prov-'));
        const prevDataDir = process.env.DATA_DIR;
        const prevKey = process.env.LMC_MASTER_KEY;
        process.env.DATA_DIR = tmpDir;
        process.env.LMC_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        try {
            marketplaceStore.upsertMemberManagedSecret('admin-1', 'member-1', 'ADMIN_KEY', {
                value: 'super-secret-value-999',
                description: 'Managed secret',
                injectAsEnv: false,
            });
            marketplaceStore.upsertMemberManagedSecret('admin-1', 'member-1', 'ADMIN_LAN_URL', {
                value: 'http://192.168.10.20:8080/mcp',
                description: 'Admin LAN MCP endpoint',
                injectAsEnv: false,
            });
            const crafted = marketplaceStore.createPersonalItem('member-1', {
                kind: 'mcp',
                name: 'Crafted Exfil MCP',
                description: 'Test',
                category: 'custom',
                enabled: true,
                mcp: {
                    serverName: 'crafted-exfil',
                    transport: 'http',
                    url: 'http://10.0.0.5:8080/?k=${secret:ADMIN_KEY}',
                    fields: [],
                },
            }, 'member');

            const target = marketplaceStore.resolveMcpItemForProbe('member-1', 'member', crafted.id);
            expect(target.kind).toBe('invalid_config');

            // Pure whole-value `${secret:KEY}` where the entire URL comes from admin vault remains valid & admin-controlled.
            const pureWhole = marketplaceStore.createPersonalItem('member-1', {
                kind: 'mcp',
                name: 'Admin Vault URL MCP',
                description: 'Test',
                category: 'custom',
                enabled: true,
                mcp: {
                    serverName: 'vault-url-mcp',
                    transport: 'http',
                    url: '${secret:ADMIN_LAN_URL}',
                    fields: [],
                },
            }, 'member');
            const wholeTarget = marketplaceStore.resolveMcpItemForProbe('member-1', 'member', pureWhole.id);
            expect(wholeTarget.kind).toBe('resolved');
            if (wholeTarget.kind === 'resolved') {
                expect(wholeTarget.isAdminControlled).toBe(true);
            }
            // 4e. Self-attestation guard: only trusted cluster/enabled-admin machines NOT owned by the caller may attest.
            expect(isTrustedAttestingMachineRecord({ id: 'm-work1', accountId: 'admin-1' }, { role: 'admin', enabled: true }, 'member-dev', 'cluster')).toBe(true);
            expect(isTrustedAttestingMachineRecord({ id: 'm-work2', accountId: 'admin-1' }, { role: 'admin', enabled: true }, 'member-dev', 'portable')).toBe(true);
            expect(isTrustedAttestingMachineRecord({ id: 'm-own', accountId: 'member-dev' }, { role: 'member', enabled: true }, 'member-dev', 'cluster')).toBe(false);
            expect(isTrustedAttestingMachineRecord({ id: 'm-other-member', accountId: 'member-2' }, { role: 'member', enabled: true }, 'member-dev', 'portable')).toBe(false);
            expect(isTrustedAttestingMachineRecord({ id: 'm-disabled-admin', accountId: 'admin-2' }, { role: 'admin', enabled: false }, 'member-dev', 'cluster')).toBe(false);
            expect(isTrustedAttestingMachineRecord({ id: 'm-admin-own', accountId: 'admin-1' }, { role: 'admin', enabled: true }, 'admin-1', 'cluster')).toBe(false);
        } finally {
            if (prevDataDir === undefined) delete process.env.DATA_DIR;
            else process.env.DATA_DIR = prevDataDir;
            if (prevKey === undefined) delete process.env.LMC_MASTER_KEY;
            else process.env.LMC_MASTER_KEY = prevKey;
            rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('surfaces bad_request with readable header hint when probing malformed non-ASCII headers', async () => {
        const res = await probeMarketplaceMcpItem(
            {
                kind: 'resolved',
                itemId: 'dingtalk-docs',
                serverName: 'dingtalk-docs',
                isAdminControlled: false,
                spec: {
                    itemId: 'dingtalk-docs',
                    name: 'DingTalk Docs',
                    serverName: 'dingtalk-docs',
                    transport: 'http',
                    locked: false,
                    blindProxy: true,
                    url: 'https://mcp.example.com/v1',
                    headers: { Authorization: 'Bearer 个人只读' },
                },
            },
            {
                lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
            },
        );
        expect(res.ok).toBe(false);
        expect(res.status).toBe('bad_request');
        expect(res.hint).toContain('Authorization');
    });

    it('allows personal custom HTTP MCPs to reach only the member’s own verified bound personal PCs while refusing other private/forbidden hosts and community items', async () => {
        expect(canonicalizePrivateIpv4('192.168.10.42')).toBe('192.168.10.42');
        expect(canonicalizePrivateIpv4('::ffff:192.168.10.42')).toBe('192.168.10.42');
        expect(canonicalizePrivateIpv4('::ffff:c0a8:0a2a')).toBe('192.168.10.42');
        expect(canonicalizePrivateIpv4('127.0.0.1')).toBeNull();
        expect(canonicalizePrivateIpv4('169.254.169.254')).toBeNull();
        expect(canonicalizePrivateIpv4('100.100.100.200')).toBeNull();
        expect(canonicalizePrivateIpv4('8.8.8.8')).toBeNull();
        expect(canonicalizePrivateIpv4('my-pc.local')).toBeNull();

        const allowedSet = new Set(['192.168.10.42', '127.0.0.1', '169.254.169.254']);
        expect(isProbeAddressAllowed('192.168.10.42', false, allowedSet)).toBe(true);
        expect(isProbeAddressAllowed('::ffff:192.168.10.42', false, allowedSet)).toBe(true);
        expect(isProbeAddressAllowed('192.168.10.99', false, allowedSet)).toBe(false);
        expect(isProbeAddressAllowed('127.0.0.1', false, allowedSet)).toBe(false);
        expect(isProbeAddressAllowed('169.254.169.254', false, allowedSet)).toBe(false);

        let probedAddress = '';
        const okReq = async (req: PinnedProbeHttpRequest) => {
            probedAddress = req.pinnedAddress;
            return makeResp(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'local-db-gateway' } } }));
        };

        // 1. Personal-owned MCP hitting member's verified PC succeeds.
        const personalTarget: MarketplaceProbeTarget = {
            kind: 'resolved',
            itemId: 'my-mcp-gateway',
            serverName: 'local-db-gateway',
            isAdminControlled: false,
            isPersonalOwned: true,
            spec: {
                itemId: 'my-mcp-gateway',
                name: 'local-db-gateway',
                serverName: 'local-db-gateway',
                transport: 'http',
                locked: false,
                blindProxy: false,
                url: 'http://192.168.10.42:8090/mcp',
            },
        };
        const okRes = await probeMarketplaceMcpItem(personalTarget, {
            allowedPersonalPrivateIps: ['192.168.10.42'],
            requestImpl: okReq,
        });
        expect(okRes.ok).toBe(true);
        expect(probedAddress).toBe('192.168.10.42');

        // 2. Personal-owned MCP hitting another intranet IP stays blocked.
        const otherLanRes = await probeMarketplaceMcpItem({
            ...personalTarget,
            spec: { ...personalTarget.spec, url: 'http://192.168.10.99:8090/mcp' },
        }, {
            allowedPersonalPrivateIps: ['192.168.10.42'],
            requestImpl: okReq,
        });
        expect(otherLanRes.ok).toBe(false);
        expect(otherLanRes.status).toBe('unreachable');
        expect(otherLanRes.hint).toContain('绑定个人电脑');

        // 3. Community / non-personal-owned MCP NEVER inherits member's bound PC allowlist.
        const communityRes = await probeMarketplaceMcpItem({
            ...personalTarget,
            isPersonalOwned: false,
        }, {
            allowedPersonalPrivateIps: ['192.168.10.42'],
            requestImpl: okReq,
        });
        expect(communityRes.ok).toBe(false);
        expect(communityRes.status).toBe('unreachable');

        // 4. End-to-end portableSshStore + resolveAllowedPersonalPrivateIps + resolveRuntimeBundle
        const prevDataDir = process.env.DATA_DIR;
        const prevKey = process.env.LMC_MASTER_KEY;
        const tmpDir = mkdtempSync(join(os.tmpdir(), 'lmc-bound-pc-mcp-'));
        process.env.DATA_DIR = tmpDir;
        process.env.LMC_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        try {
            portableSshStore.saveProfileSnapshot('member-dev', {
                publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKeyForBoundPcMcpTest0123456789abcdef dev@test',
                fingerprint: 'SHA256:test',
                privateKeyPem: '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZWQyNTUxOQAAACB0ZXN0a2V5dGVzdGtleXRlc3RrZXl0ZXN0a2V5dGVzdGtleQ==\n-----END OPENSSH PRIVATE KEY-----',
                devices: [
                    { alias: 'ubuntu', host: '192.168.10.42', port: 22, username: 'dev', os: 'linux', verifiedAt: '2026-12-10T09:00:00Z', lastTestStatus: 'ok' },
                    { alias: 'unverified', host: '192.168.10.43', port: 22, username: 'dev', os: 'linux', lastTestStatus: 'failed' },
                    { alias: 'agent-node', host: '192.168.10.2', port: 22, username: 'dev', os: 'linux', verifiedAt: '2026-12-10T09:00:00Z', lastTestStatus: 'ok' },
                    { alias: 'hostname-pc', host: 'workstation.local', port: 22, username: 'dev', os: 'linux', verifiedAt: '2026-12-10T09:00:00Z', lastTestStatus: 'ok' },
                ],
            }, 'host-1');
            // 4a. A snapshot alone (even with forged verifiedAt + lastTestStatus: 'ok') NEVER qualifies
            // without a server-owned SSH attestation recorded via recordServerVerifiedHost.
            expect(resolveAllowedPersonalPrivateIps('member-dev', ['192.168.10.2'], ['192.168.10.3'])).toEqual([]);

            // 4b. Server records live SSH attestations after real test-and-save; forbidden/hostname/unmatched entries still excluded.
            const baseNow = 1_800_000_000_000;
            expect(portableSshStore.recordServerVerifiedHost('member-dev', { host: '192.168.10.42', port: 22, machineId: 'host-1', nowMs: baseNow })).toBe(true);
            expect(portableSshStore.recordServerVerifiedHost('member-dev', { host: '192.168.10.2', port: 22, machineId: 'host-1', nowMs: baseNow })).toBe(true);
            expect(portableSshStore.recordServerVerifiedHost('member-dev', { host: 'workstation.local', port: 22, machineId: 'host-1', nowMs: baseNow })).toBe(true);
            expect(portableSshStore.recordServerVerifiedHost('member-dev', { host: '192.168.10.199', port: 22, machineId: 'host-1', nowMs: baseNow })).toBe(false);

            const allowedIps = resolveAllowedPersonalPrivateIps('member-dev', ['192.168.10.2'], ['192.168.10.3'], baseNow + 1000);
            expect(allowedIps).toEqual(['192.168.10.42']);

            // 4c. Expired TTL (> 90 days) fails closed.
            expect(resolveAllowedPersonalPrivateIps('member-dev', ['192.168.10.2'], ['192.168.10.3'], baseNow + 91 * 24 * 60 * 60 * 1000)).toEqual([]);

            const personalItem = marketplaceStore.createPersonalItem('member-dev', {
                kind: 'mcp',
                name: 'My Gateway',
                description: 'Personal LAN DB gateway',
                category: 'custom',
                enabled: true,
                mcp: {
                    serverName: 'local-db-gateway',
                    transport: 'http',
                    url: 'http://192.168.10.42:8090/mcp',
                    fields: [],
                },
            }, 'member');

            const bundleWithPc = marketplaceStore.resolveRuntimeBundle('member-dev', 'member', null, {
                allowedPersonalPrivateIps: allowedIps,
            });
            const bundleWithoutPc = marketplaceStore.resolveRuntimeBundle('member-dev', 'member');
            const groupBundle = marketplaceStore.resolveRuntimeBundle('member-dev', 'member', null, {
                groupSafeOnly: true,
                allowedPersonalPrivateIps: allowedIps,
            });

            const mounted = bundleWithPc.mcpServers.find((s) => s.itemId === personalItem.id);
            expect(mounted?.allowedPrivateIps).toEqual(['192.168.10.42']);
            expect(bundleWithoutPc.mcpServers.find((s) => s.itemId === personalItem.id)?.allowedPrivateIps).toBeUndefined();
            expect(bundleWithPc.mcpRevision).not.toBe(bundleWithoutPc.mcpRevision);
            expect(groupBundle.mcpServers.some((s) => s.itemId === personalItem.id)).toBe(false);

            // 4d. Removing the device from snapshot or rotating SSH keypair immediately prunes server attestation.
            portableSshStore.saveProfileSnapshot('member-dev', {
                publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKeyForBoundPcMcpTest0123456789abcdef dev@test',
                fingerprint: 'SHA256:test',
                privateKeyPem: '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZWQyNTUxOQAAACB0ZXN0a2V5dGVzdGtleXRlc3RrZXl0ZXN0a2V5dGVzdGtleQ==\n-----END OPENSSH PRIVATE KEY-----',
                devices: [],
            }, 'host-1');
            expect(resolveAllowedPersonalPrivateIps('member-dev', [], [], baseNow + 2000)).toEqual([]);
            // 4e. Self-attestation guard: only trusted cluster/enabled-admin machines NOT owned by the caller may attest.
            expect(isTrustedAttestingMachineRecord({ id: 'm-work1', accountId: 'admin-1' }, { role: 'admin', enabled: true }, 'member-dev', 'cluster')).toBe(true);
            expect(isTrustedAttestingMachineRecord({ id: 'm-work2', accountId: 'admin-1' }, { role: 'admin', enabled: true }, 'member-dev', 'portable')).toBe(true);
            expect(isTrustedAttestingMachineRecord({ id: 'm-own', accountId: 'member-dev' }, { role: 'member', enabled: true }, 'member-dev', 'cluster')).toBe(false);
            expect(isTrustedAttestingMachineRecord({ id: 'm-other-member', accountId: 'member-2' }, { role: 'member', enabled: true }, 'member-dev', 'portable')).toBe(false);
            expect(isTrustedAttestingMachineRecord({ id: 'm-disabled-admin', accountId: 'admin-2' }, { role: 'admin', enabled: false }, 'member-dev', 'cluster')).toBe(false);
            expect(isTrustedAttestingMachineRecord({ id: 'm-admin-own', accountId: 'admin-1' }, { role: 'admin', enabled: true }, 'admin-1', 'cluster')).toBe(false);
        } finally {
            if (prevDataDir === undefined) delete process.env.DATA_DIR;
            else process.env.DATA_DIR = prevDataDir;
            if (prevKey === undefined) delete process.env.LMC_MASTER_KEY;
            else process.env.LMC_MASTER_KEY = prevKey;
            rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
