import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessError } from './access/policy';
import { registerHostNetworkRoutes } from './hostNetworkRoutes';
import {
    generateOfflineHostHardeningScript,
    HostNetworkValidationError,
    psQuote,
} from './hostNetworkScript';

const ORIGIN = 'https://yulor.example.com';

const TOKENS: Record<string, { userId: string; kind: string }> = {
    'admin-web': { userId: 'acct_admin', kind: 'web' },
    'member-web': { userId: 'acct_member', kind: 'web' },
    'disabled-web': { userId: 'acct_disabled', kind: 'web' },
    'device-tok': { userId: 'acct_admin', kind: 'device' },
};

const ACCOUNTS: Record<string, { id: string; role: 'admin' | 'member'; enabled: boolean }> = {
    acct_admin: { id: 'acct_admin', role: 'admin', enabled: true },
    acct_member: { id: 'acct_member', role: 'member', enabled: true },
    acct_disabled: { id: 'acct_disabled', role: 'admin', enabled: false },
};

describe('hostNetworkScript & hostNetworkRoutes', () => {
    let tempDataDir: string;
    const prevDataDir = process.env.DATA_DIR;

    beforeEach(() => {
        tempDataDir = mkdtempSync(join(tmpdir(), 'yulor-host-net-test-'));
        process.env.DATA_DIR = tempDataDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) {
            delete process.env.DATA_DIR;
        } else {
            process.env.DATA_DIR = prevDataDir;
        }
        rmSync(tempDataDir, { recursive: true, force: true });
    });

    async function buildApp(options?: {
        callMachineHostNetworkRpc?: (
            actorUserId: string,
            machineId: string,
            payload: Record<string, unknown>,
            timeoutMs?: number,
        ) => Promise<Record<string, unknown>>;
    }) {
        const app = Fastify();
        const audits: Array<{ actorId: string; action: string; detail?: Record<string, unknown> }> = [];
        const rpcMock = vi.fn(
            options?.callMachineHostNetworkRpc
            ?? (async () => ({ ok: true, score: 92, checks: [] })),
        );

        registerHostNetworkRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccount: async (userId) => ACCOUNTS[userId] ?? null,
            callMachineHostNetworkRpc: rpcMock,
            onAudit: (actorId, action, detail) => {
                audits.push({ actorId, action, detail });
            },
        });
        await app.ready();
        return { app, audits, rpcMock };
    }

    it('enforces web admin RBAC, origin checks, and Cache-Control: no-store', async () => {
        const { app } = await buildApp();
        try {
            // Unauthenticated
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/network-env/defaults',
            })).statusCode).toBe(401);

            // Device token rejected
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer device-tok' },
            })).statusCode).toBe(401);

            // Disabled account rejected
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer disabled-web' },
            })).statusCode).toBe(401);

            // Member rejected with 403 admin_required
            const memberRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer member-web' },
            });
            expect(memberRes.statusCode).toBe(403);
            expect(memberRes.json().code).toBe('admin_required');

            // Wrong origin rejected with 403
            const badOrigin = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer admin-web', origin: 'https://evil.example.com' },
                payload: { disableIpv6: true },
            });
            expect(badOrigin.statusCode).toBe(403);
            expect(badOrigin.json().code).toBe('invalid_origin');

            // Admin succeeds with Cache-Control: no-store
            const okRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            });
            expect(okRes.statusCode).toBe(200);
            expect(okRes.headers['cache-control']).toBe('no-store');
        } finally {
            await app.close();
        }
    });

    it('persists org FRP defaults atomically with 0600 permissions and masks authToken across GET/PUT/audits', async () => {
        const { app, audits } = await buildApp();
        try {
            // Initial defaults have no authToken
            const initRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer admin-web' },
            });
            expect(initRes.statusCode).toBe(200);
            expect(initRes.json().defaults.frp.hasAuthToken).toBe(false);
            expect(initRes.json().defaults.frp.authToken).toBeUndefined();

            // Save org defaults including secret authToken
            const secretToken = 'frp_super_secret_token_2026!';
            const putRes = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    regionPreset: 'us-west',
                    dnsMode: 'encrypted_public',
                    dnsServers: ['1.1.1.1', '8.8.8.8'],
                    disableIpv6: true,
                    disableLocationServices: true,
                    tunnelProvider: 'frp',
                    frp: {
                        serverAddr: 'frp.corp.example.com',
                        serverPort: 7443,
                        authToken: secretToken,
                        tlsEnable: true,
                        localPort: 22,
                    },
                },
            });
            expect(putRes.statusCode).toBe(200);
            const putJson = putRes.json();
            expect(putJson.defaults.frp).toMatchObject({
                serverAddr: 'frp.corp.example.com',
                serverPort: 7443,
                hasAuthToken: true,
                tlsEnable: true,
                localPort: 22,
            });
            expect(JSON.stringify(putJson)).not.toContain(secretToken);

            // Persisted file exists with 0600 mode
            const defaultsPath = join(tempDataDir, 'lmc-host-network-defaults.json');
            const mode = statSync(defaultsPath).mode & 0o777;
            expect(mode).toBe(0o600);
            expect(readFileSync(defaultsPath, 'utf8')).toContain(secretToken);

            // Audit log must never contain raw token
            expect(audits).toHaveLength(1);
            expect(audits[0].action).toBe('host_network.defaults_update');
            expect(JSON.stringify(audits[0])).not.toContain(secretToken);

            // Subsequent update without authToken preserves stored authToken
            const updatePortRes = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    frp: {
                        serverPort: 7001,
                    },
                },
            });
            expect(updatePortRes.statusCode).toBe(200);
            expect(updatePortRes.json().defaults.frp.serverPort).toBe(7001);
            expect(updatePortRes.json().defaults.frp.hasAuthToken).toBe(true);
            expect(readFileSync(defaultsPath, 'utf8')).toContain(secretToken);

            // Clear token explicitly
            const clearRes = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    frp: {
                        clearAuthToken: true,
                    },
                },
            });
            expect(clearRes.statusCode).toBe(200);
            expect(clearRes.json().defaults.frp.hasAuthToken).toBe(false);
            expect(readFileSync(defaultsPath, 'utf8')).not.toContain(secretToken);
        } finally {
            await app.close();
        }
    });

    it('generates offline bootstrap scripts for macOS, Linux, and Windows with org FRP token injection', async () => {
        const { app, audits } = await buildApp();
        try {
            // Seed org FRP defaults
            await app.inject({
                method: 'PUT',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    tunnelProvider: 'frp',
                    frp: {
                        serverAddr: 'relay.acme.io',
                        serverPort: 7000,
                        authToken: 'org-frp-tok-9988',
                        tlsEnable: true,
                    },
                },
            });

            // 1. macOS script with FRP org default injection
            const macRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/network-env/bootstrap-script',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    platform: 'darwin',
                    regionPreset: 'us-west',
                    dnsMode: 'encrypted_public',
                    disableIpv6: true,
                    disableLocationServices: true,
                    tunnelProvider: 'frp',
                    useOrgFrpDefaults: true,
                    frp: { remotePort: 60122 },
                    machineLabel: 'mac-studio-01',
                },
            });
            expect(macRes.statusCode).toBe(200);
            const macScript = macRes.json().script;
            expect(macScript).toMatchObject({
                platform: 'darwin',
                filename: 'yulor-host-hardening-macos.sh',
                shell: 'bash',
                requiresAdmin: true,
            });
            expect(macScript.content).toContain("systemsetup -settimezone 'America/Los_Angeles'");
            expect(macScript.content).toContain('LocationServicesEnabled -int 0');
            expect(macScript.content).toContain("networksetup -setdnsservers \"$svc\" '1.1.1.1' '8.8.8.8'");
            expect(macScript.content).toContain('networksetup -setv6off');
            expect(macScript.content).toContain('serverAddr = "relay.acme.io"');
            expect(macScript.content).toContain('auth.token = "org-frp-tok-9988"');
            expect(macScript.content).toContain('remotePort = 60122');

            // 2. Linux script with Tailscale
            const linuxRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/network-env/bootstrap-script',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    platform: 'linux',
                    regionPreset: 'sg',
                    dnsMode: 'custom',
                    dnsServers: ['1.1.1.1', '9.9.9.9'],
                    disableIpv6: true,
                    disableLocationServices: true,
                    tunnelProvider: 'tailscale',
                    tailscale: {
                        acceptDns: false,
                        exitNode: '100.64.0.10',
                    },
                },
            });
            expect(linuxRes.statusCode).toBe(200);
            const linuxScript = linuxRes.json().script;
            expect(linuxScript).toMatchObject({
                platform: 'linux',
                filename: 'yulor-host-hardening-linux.sh',
                shell: 'bash',
                requiresAdmin: true,
            });
            expect(linuxScript.content).toContain("timedatectl set-timezone 'Asia/Singapore'");
            expect(linuxScript.content).toContain('systemctl mask geoclue.service');
            expect(linuxScript.content).toContain('net.ipv6.conf.all.disable_ipv6 = 1');
            expect(linuxScript.content).toContain("tailscale up --accept-dns=false --exit-node='100.64.0.10'");

            // 3. Windows PowerShell script with Cloudflare Tunnel
            const winRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/network-env/bootstrap-script',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    platform: 'win32',
                    regionPreset: 'jp',
                    dnsMode: 'encrypted_public',
                    disableIpv6: true,
                    disableLocationServices: true,
                    tunnelProvider: 'cloudflared',
                    cloudflared: {
                        tunnelToken: 'eyJhIjoiMTIzNDU2IiwidCI6ImFiY2RlZiJ9',
                    },
                },
            });
            expect(winRes.statusCode).toBe(200);
            const winScript = winRes.json().script;
            expect(winScript).toMatchObject({
                platform: 'win32',
                filename: 'yulor-host-hardening-windows.ps1',
                shell: 'powershell',
                requiresAdmin: true,
            });
            expect(winScript.content).toContain('#Requires -RunAsAdministrator');
            expect(winScript.content).toContain("tzutil /s 'Tokyo Standard Time'");
            expect(winScript.content).toContain("Set-ItemProperty -Path $locKey -Name 'Value' -Value 'Deny'");
            expect(winScript.content).toContain("Disable-NetAdapterBinding -Name '*' -ComponentID 'ms_tcpip6'");
            expect(winScript.content).toContain(
                "& cloudflared.exe service install 'eyJhIjoiMTIzNDU2IiwidCI6ImFiY2RlZiJ9'",
            );

            // Bootstrap audit never includes secret tokens
            const scriptAudits = audits.filter((a) => a.action === 'host_network.bootstrap_script');
            expect(scriptAudits).toHaveLength(3);
            expect(JSON.stringify(scriptAudits)).not.toContain('org-frp-tok-9988');
            expect(JSON.stringify(scriptAudits)).not.toContain('eyJhIjoiMTIzNDU2IiwidCI6ImFiY2RlZiJ9');
        } finally {
            await app.close();
        }
    });

    it('rejects command injection payloads across both HTTP routes and direct script generator', async () => {
        const { app } = await buildApp();
        try {
            const badPayloads = [
                { platform: 'darwin', timezone: 'America/Los_Angeles; rm -rf /' },
                { platform: 'linux', locale: 'en_US.UTF-8$(whoami)' },
                { platform: 'linux', dnsMode: 'custom', dnsServers: ['1.1.1.1; id'] },
                { platform: 'darwin', tunnelProvider: 'frp', frp: { serverAddr: 'evil.com`id`', serverPort: 7000 } },
                { platform: 'darwin', tunnelProvider: 'frp', frp: { serverAddr: '1.2.3.4', serverPort: 7000, authToken: "abc\nrm -rf /" } },
                { platform: 'win32', proxyUrl: 'javascript:alert(1)' },
                { platform: 'linux', noProxy: 'localhost;cat /etc/passwd' },
                { platform: 'linux', tunnelProvider: 'tailscale', tailscale: { exitNode: '100.64.0.1 && id' } },
                { platform: 'win32', tunnelProvider: 'cloudflared', cloudflared: { tunnelToken: 'tok; Start-Process calc' } },
            ];

            for (const payload of badPayloads) {
                const res = await app.inject({
                    method: 'POST',
                    url: '/v1/lmc/network-env/bootstrap-script',
                    headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                    payload,
                });
                expect(res.statusCode).toBe(400);
            }
        } finally {
            await app.close();
        }

        // Direct generator validation also rejects malicious inputs
        expect(() =>
            generateOfflineHostHardeningScript({
                platform: 'darwin',
                timezone: 'UTC$(id)',
            }),
        ).toThrow(HostNetworkValidationError);

        expect(() =>
            generateOfflineHostHardeningScript({
                platform: 'linux',
                dnsMode: 'custom',
                dnsServers: ['not-an-ip'],
            }),
        ).toThrow(HostNetworkValidationError);

        expect(() =>
            generateOfflineHostHardeningScript({
                platform: 'win32',
                tunnelProvider: 'frp',
                frp: { serverAddr: '1.2.3.4', serverPort: 7000, authToken: "ok'\nStart-Process calc" },
            }),
        ).toThrow(HostNetworkValidationError);
    });

    it('proxies live machine GET/POST apply/POST script/DELETE reset and gracefully falls back offline', async () => {
        let online = true;
        const { app, audits, rpcMock } = await buildApp({
            callMachineHostNetworkRpc: async (_actorId, _machineId, payload) => {
                if (!online) {
                    throw new AccessError(503, 'machine_offline', '宿主机当前离线');
                }
                if (payload.action === 'status') {
                    return {
                        ok: true,
                        platform: 'darwin',
                        score: 88,
                        audit: {
                            score: 88,
                            egressIp: '203.0.113.5',
                            egressCountry: 'US',
                            checks: [],
                        },
                    };
                }
                if (payload.action === 'apply') {
                    return {
                        ok: true,
                        appliedActions: ['Updated CLI TZ/LANG env', 'Hardened browser flags'],
                        audit: { score: 96, checks: [] },
                    };
                }
                if (payload.action === 'script') {
                    return {
                        ok: true,
                        script: {
                            targetPlatform: 'darwin',
                            filename: 'yulor-host-hardening-macos.sh',
                            shell: 'bash',
                            requiresAdmin: true,
                            content: '#!/usr/bin/env bash\necho from-agent\n',
                            summarySteps: ['Align OS timezone'],
                        },
                    };
                }
                if (payload.action === 'reset') {
                    return { ok: true, reset: true };
                }
                return { ok: true };
            },
        });

        try {
            // Seed org FRP defaults with authToken
            await app.inject({
                method: 'PUT',
                url: '/v1/lmc/network-env/defaults',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    tunnelProvider: 'frp',
                    frp: {
                        serverAddr: 'frp.internal.example.com',
                        serverPort: 7000,
                        authToken: 'secret-org-frp-token',
                        tlsEnable: true,
                    },
                },
            });

            // 1. Live GET status returns RPC payload + sanitized orgDefaults
            const getRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/machines/mach-mac-1/network-env',
                headers: { authorization: 'Bearer admin-web' },
            });
            expect(getRes.statusCode).toBe(200);
            expect(getRes.json()).toMatchObject({
                ok: true,
                score: 88,
                orgDefaults: {
                    frp: {
                        serverAddr: 'frp.internal.example.com',
                        hasAuthToken: true,
                    },
                },
            });
            expect(JSON.stringify(getRes.json())).not.toContain('secret-org-frp-token');

            // 2. POST apply injects org FRP token into secrets and audits without secrets
            const applyRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/machines/mach-mac-1/network-env/apply',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    regionPreset: 'us-west',
                    dnsMode: 'encrypted_public',
                    disableIpv6: true,
                    disableLocationServices: true,
                    blockBrowserGeolocation: true,
                    disableWebRtcLeak: true,
                    injectCliEnv: true,
                    tunnelProvider: 'frp',
                    useOrgFrpDefaults: true,
                    frp: { remotePort: 60222 },
                },
            });
            expect(applyRes.statusCode).toBe(200);
            expect(applyRes.json().appliedActions).toEqual(['Updated CLI TZ/LANG env', 'Hardened browser flags']);

            const applyCall = rpcMock.mock.calls.find((c) => c[2]?.action === 'apply');
            expect(applyCall).toBeDefined();
            expect(applyCall?.[2]).toMatchObject({
                action: 'apply',
                profile: {
                    regionPreset: 'us-west',
                    timezone: 'America/Los_Angeles',
                    tunnelProvider: 'frp',
                    frp: {
                        serverAddr: 'frp.internal.example.com',
                        serverPort: 7000,
                        remotePort: 60222,
                    },
                },
                secrets: {
                    frpAuthToken: 'secret-org-frp-token',
                },
            });
            const applyAudit = audits.find((a) => a.action === 'host_network.apply');
            expect(applyAudit).toBeDefined();
            expect(JSON.stringify(applyAudit)).not.toContain('secret-org-frp-token');

            // 3. POST script returns agent script when online
            const onlineScriptRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/machines/mach-mac-1/network-env/script',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: { platform: 'darwin', regionPreset: 'us-west' },
            });
            expect(onlineScriptRes.statusCode).toBe(200);
            expect(onlineScriptRes.json()).toMatchObject({
                ok: true,
                source: 'agent',
                script: {
                    content: '#!/usr/bin/env bash\necho from-agent\n',
                },
            });

            // 4. DELETE reset proxies to agent and audits
            const resetRes = await app.inject({
                method: 'DELETE',
                url: '/v1/lmc/machines/mach-mac-1/network-env',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            });
            expect(resetRes.statusCode).toBe(200);
            expect(resetRes.json()).toMatchObject({ ok: true, reset: true });
            expect(audits.some((a) => a.action === 'host_network.reset')).toBe(true);

            // 5. Machine goes offline -> GET returns 503 with offline + orgDefaults; POST /script falls back cleanly!
            online = false;
            const offlineGet = await app.inject({
                method: 'GET',
                url: '/v1/lmc/machines/mach-mac-1/network-env',
                headers: { authorization: 'Bearer admin-web' },
            });
            expect(offlineGet.statusCode).toBe(503);
            expect(offlineGet.json()).toMatchObject({
                code: 'machine_offline',
                offline: true,
                orgDefaults: {
                    frp: {
                        serverAddr: 'frp.internal.example.com',
                        hasAuthToken: true,
                    },
                },
            });

            const fallbackScript = await app.inject({
                method: 'POST',
                url: '/v1/lmc/machines/mach-mac-1/network-env/script',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    platform: 'darwin',
                    regionPreset: 'us-east',
                    tunnelProvider: 'frp',
                    useOrgFrpDefaults: true,
                },
            });
            expect(fallbackScript.statusCode).toBe(200);
            expect(fallbackScript.json()).toMatchObject({
                ok: true,
                source: 'server_fallback',
                script: {
                    platform: 'darwin',
                    filename: 'yulor-host-hardening-macos.sh',
                    shell: 'bash',
                    requiresAdmin: true,
                },
            });
            expect(fallbackScript.json().script.content).toContain("systemsetup -settimezone 'America/New_York'");
            expect(fallbackScript.json().script.content).toContain('auth.token = "secret-org-frp-token"');
        } finally {
            await app.close();
        }
    });
});

describe('psQuote', () => {
    it('doubles ASCII and typographic single quotes so PowerShell cannot end the string early', () => {
        expect(psQuote("it's")).toBe("'it''s'");
        for (const q of ['\u2018', '\u2019', '\u201A', '\u201B']) {
            const quoted = psQuote(`a${q}; Remove-Item -Recurse C:\\ ;${q}b`);
            expect(quoted).toBe(`'a${q}${q}; Remove-Item -Recurse C:\\ ;${q}${q}b'`);
            // Every quote-like character inside the literal appears in pairs.
            const inner = quoted.slice(1, -1);
            const runs = inner.match(/['\u2018\u2019\u201A\u201B]+/g) ?? [];
            expect(runs.every((run) => run.length % 2 === 0)).toBe(true);
        }
        expect(psQuote('plain')).toBe("'plain'");
    });

    it('rejects control characters and newlines', () => {
        expect(() => psQuote('a\nb')).toThrow();
        expect(() => psQuote('a\u0000b')).toThrow();
    });
});
