import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type os from 'node:os';
import {
    applyChromeProfileAntiRiskPreferences,
    auditHostNetworkEnv,
    classifyDnsResolvers,
    createDefaultHostNetworkProfile,
    detectGlobalIpv6Addresses,
    generateHostHardeningScript,
    getHostNetworkPaths,
    hostNetworkEnvHandler,
    ianaToWindowsTimezone,
    readHostNetworkProfile,
    REGION_PRESETS,
    resolveHostNetworkBrowserOptions,
    resolveHostNetworkCliEnv,
    sanitizeProfileForResponse,
    saveHostNetworkProfile,
    validateHostNetworkProfile,
    writeHostFrpcConfig,
    type AuditDeps,
    type CommandResult,
    type HostNetworkProfile,
} from './hostNetworkEnv';
import { buildSessionChildEnvironment } from './sessionEnvironment';

const OK = (stdout = ''): CommandResult => ({ ok: true, stdout, stderr: '', exitCode: 0, timedOut: false });
const FAIL = (stderr = 'not found', exitCode = 1): CommandResult => ({
    ok: false,
    stdout: '',
    stderr,
    exitCode,
    timedOut: false,
});

function createCleanMacDeps(overrides: Partial<AuditDeps> = {}): AuditDeps {
    return {
        platform: 'darwin',
        hostname: 'mac-mini-us',
        serverUrl: 'https://yulor.example.com',
        env: { LANG: 'en_US.UTF-8' },
        now: () => 1_750_000_000_000,
        intlTimeZone: () => 'America/Los_Angeles',
        readLink: (p) => (p === '/etc/localtime' ? '/var/db/timezone/zoneinfo/America/Los_Angeles' : null),
        readTextFile: () => null,
        fileExists: () => false,
        networkInterfaces: () => ({
            lo0: [
                { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' },
                { address: '::1', netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', family: 'IPv6', mac: '00:00:00:00:00:00', internal: true, cidr: '::1/128', scopeid: 0 },
            ],
            en0: [
                { address: '192.168.1.50', netmask: '255.255.255.0', family: 'IPv4', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: '192.168.1.50/24' },
                { address: 'fe80::1234:5678:abcd:ef01', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: 'fe80::1234:5678:abcd:ef01/64', scopeid: 4 },
                { address: 'fd12:3456:789a::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: 'fd12:3456:789a::1/64', scopeid: 0 },
            ],
        }),
        probeCentre: async (url) => ({
            url: `${url}/health`,
            reachable: true,
            statusCode: 200,
            latencyMs: 42,
        }),
        probeEgress: async () => ({
            ip: '198.51.100.25',
            country: 'United States',
            countryCode: 'US',
            region: 'California',
            city: 'Los Angeles',
            timezone: 'America/Los_Angeles',
            org: 'Clean US ISP',
            source: 'ipwho.is',
        }),
        execCommand: async (cmd, args) => {
            if (cmd === 'which' && args[0] === 'tailscale') return OK('/usr/local/bin/tailscale\n');
            if (cmd === '/usr/local/bin/tailscale' && args[0] === 'status') {
                return OK(
                    JSON.stringify({
                        BackendState: 'Running',
                        TailscaleIPs: ['100.64.0.10'],
                        CurrentTailnet: { Name: 'team.ts.net' },
                    }),
                );
            }
            if (cmd === 'defaults' && args[1] === 'NSGlobalDomain' && args[2] === 'AppleLanguages') {
                return OK('(\n    "en-US"\n)\n');
            }
            if (cmd === 'defaults' && args[1]?.includes('com.apple.locationd')) {
                return OK('0\n');
            }
            if (cmd === 'scutil' && args[0] === '--dns') {
                return OK('resolver #1\n  nameserver[0] : 1.1.1.1\n  nameserver[1] : 8.8.8.8\n');
            }
            return FAIL();
        },
        ...overrides,
    };
}

describe('hostNetworkEnv', () => {
    const tempDirs: string[] = [];
    const makeTempDir = (prefix = 'yulor-host-env-') => {
        const dir = mkdtempSync(join(tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(() => {
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    describe('REGION_PRESETS & timezone mapping', () => {
        it('exports expected region presets and maps IANA to Windows timezones', () => {
            expect(REGION_PRESETS['us-west']).toMatchObject({
                timezone: 'America/Los_Angeles',
                windowsTimezone: 'Pacific Standard Time',
                locale: 'en_US.UTF-8',
                browserLang: 'en-US',
            });
            expect(REGION_PRESETS['us-east']).toMatchObject({
                timezone: 'America/New_York',
                windowsTimezone: 'Eastern Standard Time',
            });
            expect(REGION_PRESETS.sg).toMatchObject({
                timezone: 'Asia/Singapore',
                windowsTimezone: 'Singapore Standard Time',
            });
            expect(REGION_PRESETS.jp).toMatchObject({
                timezone: 'Asia/Tokyo',
                windowsTimezone: 'Tokyo Standard Time',
            });
            expect(REGION_PRESETS.gb).toMatchObject({
                timezone: 'Europe/London',
                windowsTimezone: 'GMT Standard Time',
                locale: 'en_GB.UTF-8',
                browserLang: 'en-GB',
            });
            expect(REGION_PRESETS.de).toMatchObject({
                timezone: 'Europe/Berlin',
                windowsTimezone: 'W. Europe Standard Time',
            });

            expect(ianaToWindowsTimezone('America/Los_Angeles')).toBe('Pacific Standard Time');
            expect(ianaToWindowsTimezone('US/Eastern')).toBe('Eastern Standard Time');
            expect(ianaToWindowsTimezone('Asia/Singapore')).toBe('Singapore Standard Time');
            expect(ianaToWindowsTimezone('Asia/Tokyo')).toBe('Tokyo Standard Time');
            expect(ianaToWindowsTimezone('Europe/London')).toBe('GMT Standard Time');
            expect(ianaToWindowsTimezone('Europe/Berlin')).toBe('W. Europe Standard Time');
            expect(ianaToWindowsTimezone('Unknown/Zone')).toBe('UTC');
        });
    });

    describe('DNS leak classification', () => {
        it('classifies mainland China public & ISP DNS as high risk', () => {
            for (const risky of [
                ['114.114.114.114'],
                ['223.5.5.5', '1.1.1.1'],
                ['119.29.29.29'],
                ['180.76.76.76'],
                ['1.2.4.8'],
                ['202.96.128.86'],
                ['202.106.0.20'],
                ['211.136.112.50'],
                ['221.130.33.52'],
            ]) {
                const res = classifyDnsResolvers(risky);
                expect(res.leakRisk).toBe('high');
                expect(res.riskyServers).toContain(risky[0]);
            }
        });

        it('classifies raw RFC1918 LAN router DNS without proxy/encrypted DNS as medium risk', () => {
            for (const lan of [['192.168.1.1'], ['10.0.0.1'], ['172.16.10.1'], ['172.31.255.1']]) {
                const res = classifyDnsResolvers(lan);
                expect(res.leakRisk).toBe('medium');
                expect(res.riskyServers).toEqual(lan);
            }
        });

        it('classifies clean proxy/Fake-IP and trusted global DNS as low risk', () => {
            for (const clean of [
                ['1.1.1.1', '8.8.8.8'],
                ['198.18.0.2'],
                ['127.0.0.1'],
                ['100.100.100.100'],
                ['9.9.9.9'],
                ['198.18.0.2', '192.168.1.1'],
            ]) {
                const res = classifyDnsResolvers(clean);
                expect(res.leakRisk).toBe('low');
                expect(res.riskyServers).toEqual([]);
            }
        });
    });

    describe('IPv6 leak detection & real host audit', () => {
        it('excludes link-local, loopback, and ULA while flagging global unicast IPv6', () => {
            const ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
                lo: [
                    { address: '::1', netmask: 'ffff::', family: 'IPv6', mac: '00:00:00:00:00:00', internal: true, cidr: '::1/128', scopeid: 0 },
                ],
                en0: [
                    { address: 'fe80::abc:def%en0', netmask: 'ffff::', family: 'IPv6', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: 'fe80::/64', scopeid: 4 },
                    { address: 'fc00::1234', netmask: 'ffff::', family: 'IPv6', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: 'fc00::/7', scopeid: 0 },
                    { address: 'fd80::99', netmask: 'ffff::', family: 'IPv6', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: 'fd80::/8', scopeid: 0 },
                    { address: '240e:3b4:1111::22', netmask: 'ffff::', family: 'IPv6', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: '240e:3b4:1111::22/64', scopeid: 0 },
                ],
            };
            expect(detectGlobalIpv6Addresses(ifaces)).toEqual(['240e:3b4:1111::22']);
        });

        it('returns 100/100 and 9 passing checks for a clean aligned host', async () => {
            const lmcHome = makeTempDir();
            const profile: HostNetworkProfile = {
                ...createDefaultHostNetworkProfile(),
                regionPreset: 'us-west',
                timezone: 'America/Los_Angeles',
                locale: 'en_US.UTF-8',
                browserLang: 'en-US',
                tunnelProvider: 'tailscale',
            };

            const audit = await auditHostNetworkEnv({
                lmcHomeDir: lmcHome,
                profile,
                deps: createCleanMacDeps({ lmcHomeDir: lmcHome }),
            });

            expect(audit.checks).toHaveLength(9);
            expect(audit.checks.map((c) => c.id)).toEqual([
                'centre',
                'tunnel',
                'egress',
                'timezone',
                'locale',
                'location',
                'dns',
                'ipv6',
                'browser',
            ]);
            expect(audit.summary).toEqual({ pass: 9, warn: 0, fail: 0 });
            expect(audit.score).toBe(100);
            expect(audit.timezone.timezoneMatchesEgress).toBe(true);
            expect(audit.dns.leakRisk).toBe('low');
            expect(audit.ipv6.ipv6Leak).toBe(false);
            expect(audit.tunnel.tailscale).toMatchObject({
                installed: true,
                running: true,
                ip: '100.64.0.10',
                tailnet: 'team.ts.net',
            });
        });

        it('detects timezone mismatch, CN DNS leak, IPv6 leak, location enabled, and computes score accurately', async () => {
            const lmcHome = makeTempDir();
            const profile: HostNetworkProfile = {
                ...createDefaultHostNetworkProfile(),
                regionPreset: 'us-west',
                timezone: 'America/Los_Angeles',
                disableIpv6: true,
                disableLocationServices: true,
                blockBrowserGeolocation: false,
                disableWebRtcLeak: false,
            };

            const deps = createCleanMacDeps({
                lmcHomeDir: lmcHome,
                readLink: () => '/var/db/timezone/zoneinfo/Asia/Shanghai',
                intlTimeZone: () => 'Asia/Shanghai',
                networkInterfaces: () => ({
                    en0: [
                        { address: '240e:3b4:9999::88', netmask: 'ffff::', family: 'IPv6', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: '240e:3b4:9999::88/64', scopeid: 0 },
                    ],
                }),
                probeCentre: async (url) => ({
                    url: `${url}/health`,
                    reachable: false,
                    error: 'ECONNREFUSED',
                }),
                execCommand: async (cmd, args) => {
                    if (cmd === 'defaults' && args[1] === 'NSGlobalDomain') return OK('(\n    "zh-Hans-CN"\n)\n');
                    if (cmd === 'defaults' && args[1]?.includes('com.apple.locationd')) return OK('1\n');
                    if (cmd === 'scutil') return OK('  nameserver[0] : 223.5.5.5\n  nameserver[1] : 114.114.114.114\n');
                    return FAIL();
                },
            });

            const audit = await auditHostNetworkEnv({ lmcHomeDir: lmcHome, profile, deps });

            expect(audit.timezone.osTimezone).toBe('Asia/Shanghai');
            expect(audit.timezone.egressTimezone).toBe('America/Los_Angeles');
            expect(audit.timezone.timezoneMatchesEgress).toBe(false);
            expect(audit.dns.leakRisk).toBe('high');
            expect(audit.dns.riskyServers).toEqual(['223.5.5.5', '114.114.114.114']);
            expect(audit.ipv6.ipv6Leak).toBe(true);
            expect(audit.location.status).toBe('enabled');

            const byId = Object.fromEntries(audit.checks.map((c) => [c.id, c]));
            expect(byId.centre.status).toBe('fail');
            expect(byId.timezone.status).toBe('fail');
            expect(byId.location.status).toBe('fail');
            expect(byId.dns.status).toBe('fail');
            expect(byId.ipv6.status).toBe('fail');
            expect(byId.browser.status).toBe('fail');
            expect(byId.locale.status).toBe('warn');
            expect(audit.score).toBe(Math.round(((audit.summary.pass + audit.summary.warn * 0.5) / 9) * 100));
            expect(audit.score).toBeLessThan(35);
        });

        it('audits Linux and Windows hosts cleanly including offline egress fallback', async () => {
            const lmcHome = makeTempDir();
            const linuxAudit = await auditHostNetworkEnv({
                lmcHomeDir: lmcHome,
                profile: { ...createDefaultHostNetworkProfile(), tunnelProvider: 'frp' },
                deps: {
                    platform: 'linux',
                    hostname: 'ubuntu-node',
                    serverUrl: 'http://127.0.0.1:4193',
                    env: { LANG: 'en_US.UTF-8' },
                    readTextFile: (p) => {
                        if (p === '/etc/timezone') return 'Asia/Singapore\n';
                        if (p === '/etc/resolv.conf') return 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n';
                        return null;
                    },
                    readLink: () => null,
                    fileExists: (p) => p.endsWith('frpc.toml'),
                    networkInterfaces: () => ({}),
                    intlTimeZone: () => 'Asia/Singapore',
                    probeCentre: async (u) => ({ url: `${u}/health`, reachable: true, statusCode: 200, latencyMs: 5 }),
                    probeEgress: async () => ({ probeError: 'offline timeout' }),
                    execCommand: async (cmd, args) => {
                        if (cmd === 'which' && args[0] === 'frpc') return OK('/usr/local/bin/frpc\n');
                        if (cmd === 'pgrep' && args[1] === 'frpc') return OK('12345\n');
                        if (cmd === 'systemctl' && args[1] === 'geoclue.service') return FAIL('Unit geoclue.service could not be found.', 4);
                        return FAIL();
                    },
                },
            });

            expect(linuxAudit.tunnel.frp).toMatchObject({ installed: true, running: true, configExists: true });
            expect(linuxAudit.location.status).toBe('disabled');
            expect(linuxAudit.timezone.osTimezone).toBe('Asia/Singapore');
            expect(linuxAudit.egress.probeError).toBe('offline timeout');
            expect(linuxAudit.dns.leakRisk).toBe('low');

            const winAudit = await auditHostNetworkEnv({
                lmcHomeDir: lmcHome,
                profile: { ...createDefaultHostNetworkProfile(), regionPreset: 'jp', timezone: 'Asia/Tokyo' },
                deps: {
                    platform: 'win32',
                    hostname: 'WIN-WORKSTATION',
                    serverUrl: 'https://yulor.example.com',
                    env: {},
                    readTextFile: () => null,
                    readLink: () => null,
                    fileExists: () => false,
                    networkInterfaces: () => ({}),
                    intlTimeZone: () => 'Asia/Tokyo',
                    probeCentre: async (u) => ({ url: `${u}/health`, reachable: true, statusCode: 200, latencyMs: 18 }),
                    probeEgress: async () => ({
                        ip: '203.0.113.9',
                        country: 'Japan',
                        countryCode: 'JP',
                        timezone: 'Asia/Tokyo',
                        source: 'ipapi.co',
                    }),
                    execCommand: async (cmd, args) => {
                        if (cmd === 'tzutil' && args[0] === '/g') return OK('Tokyo Standard Time\r\n');
                        if (cmd === 'powershell' && args[2]?.includes('Get-Culture')) return OK('en-US\r\n');
                        if (cmd === 'powershell' && args[2]?.includes('ConsentStore')) return OK('Deny|Stopped\r\n');
                        if (cmd === 'powershell' && args[2]?.includes('Get-DnsClientServerAddress')) return OK('1.1.1.1\r\n8.8.8.8\r\n');
                        return FAIL();
                    },
                },
            });

            expect(winAudit.timezone.osTimezone).toBe('Asia/Tokyo');
            expect(winAudit.timezone.windowsTimezone).toBe('Tokyo Standard Time');
            expect(winAudit.timezone.timezoneMatchesEgress).toBe(true);
            expect(winAudit.location.status).toBe('disabled');
            expect(winAudit.score).toBe(100);
        });
    });

    describe('profile storage, secret masking, CLI env, and browser anti-risk helpers', () => {
        it('persists profile.json and frpc.toml with 0600 permissions and strips secrets in responses', () => {
            const lmcHome = makeTempDir();
            const profile: HostNetworkProfile = {
                ...createDefaultHostNetworkProfile(),
                regionPreset: 'us-west',
                timezone: 'America/Los_Angeles',
                locale: 'en_US.UTF-8',
                browserLang: 'en-US',
                proxyUrl: 'socks5h://127.0.0.1:7890',
                injectCliEnv: true,
                tunnelProvider: 'frp',
                frp: {
                    serverAddr: 'frp.example.com',
                    serverPort: 7000,
                    authToken: 'super-secret-frp-token',
                    remotePort: 14193,
                    localPort: 4193,
                    proxyName: 'macmini-us',
                    tlsEnable: true,
                },
                tailscale: {
                    acceptDns: false,
                    authKey: 'test-tailscale-auth-placeholder-123',
                },
                cloudflared: {
                    hostname: 'node.example.com',
                    tunnelToken: 'cf-secret-token-xyz',
                },
            };

            saveHostNetworkProfile(profile, lmcHome);
            writeHostFrpcConfig(profile.frp!, lmcHome);

            const { profilePath, frpcConfigPath } = getHostNetworkPaths(lmcHome);
            expect(existsSync(profilePath)).toBe(true);
            expect(existsSync(frpcConfigPath)).toBe(true);
            if (process.platform !== 'win32') {
                expect(statSync(profilePath).mode & 0o777).toBe(0o600);
                expect(statSync(frpcConfigPath).mode & 0o777).toBe(0o600);
            }

            const toml = readFileSync(frpcConfigPath, 'utf8');
            expect(toml).toContain('serverAddr = "frp.example.com"');
            expect(toml).toContain('token = "super-secret-frp-token"');
            expect(toml).toContain('remotePort = 14193');

            const loaded = readHostNetworkProfile(lmcHome);
            expect(loaded.frp?.authToken).toBe('super-secret-frp-token');

            const sanitized = sanitizeProfileForResponse(loaded);
            expect(sanitized.frp?.hasAuthToken).toBe(true);
            expect('authToken' in (sanitized.frp ?? {})).toBe(false);
            expect(sanitized.tailscale?.hasAuthKey).toBe(true);
            expect('authKey' in (sanitized.tailscale ?? {})).toBe(false);
            expect(sanitized.cloudflared?.hasTunnelToken).toBe(true);
            expect('tunnelToken' in (sanitized.cloudflared ?? {})).toBe(false);
            expect(JSON.stringify(sanitized)).not.toContain('super-secret-frp-token');
            expect(JSON.stringify(sanitized)).not.toContain('test-tailscale-auth-placeholder-123');
            expect(JSON.stringify(sanitized)).not.toContain('cf-secret-token-xyz');
        });

        it('resolves CLI env only when injectCliEnv is true and explicit session env always wins', () => {
            const lmcHome = makeTempDir();
            // Missing profile -> empty
            expect(resolveHostNetworkCliEnv(lmcHome)).toEqual({});

            saveHostNetworkProfile(
                {
                    ...createDefaultHostNetworkProfile(),
                    timezone: 'America/Los_Angeles',
                    locale: 'en_US.UTF-8',
                    proxyUrl: 'http://127.0.0.1:7890',
                    noProxy: 'localhost,127.0.0.1',
                    injectCliEnv: false,
                },
                lmcHome,
            );
            expect(resolveHostNetworkCliEnv(lmcHome)).toEqual({});

            saveHostNetworkProfile(
                {
                    ...createDefaultHostNetworkProfile(),
                    timezone: 'America/Los_Angeles',
                    locale: 'en_US.UTF-8',
                    proxyUrl: 'http://127.0.0.1:7890',
                    noProxy: 'localhost,127.0.0.1',
                    injectCliEnv: true,
                },
                lmcHome,
            );

            expect(resolveHostNetworkCliEnv(lmcHome)).toEqual({
                TZ: 'America/Los_Angeles',
                LANG: 'en_US.UTF-8',
                LC_ALL: 'en_US.UTF-8',
                HTTP_PROXY: 'http://127.0.0.1:7890',
                HTTPS_PROXY: 'http://127.0.0.1:7890',
                ALL_PROXY: 'http://127.0.0.1:7890',
                NO_PROXY: 'localhost,127.0.0.1',
            });

            const childEnv = buildSessionChildEnvironment(
                { AMBIENT: '1', TZ: 'Asia/Shanghai', CODEX_THREAD_ID: 'stale' },
                { TZ: 'Europe/London' },
                lmcHome,
            );
            expect(childEnv.AMBIENT).toBe('1');
            expect(childEnv.CODEX_THREAD_ID).toBeUndefined();
            expect(childEnv.LANG).toBe('en_US.UTF-8');
            expect(childEnv.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
            // Explicit session env overrides host-network profile env
            expect(childEnv.TZ).toBe('Europe/London');
        });

        it('resolves browser anti-risk options and merges Chrome Default/Preferences safely', () => {
            const lmcHome = makeTempDir();
            saveHostNetworkProfile(
                {
                    ...createDefaultHostNetworkProfile(),
                    timezone: 'Asia/Tokyo',
                    browserLang: 'en-US',
                    blockBrowserGeolocation: true,
                    disableWebRtcLeak: true,
                    proxyUrl: 'socks5://127.0.0.1:1080',
                    noProxy: 'localhost,127.0.0.1',
                },
                lmcHome,
            );

            const browserOpts = resolveHostNetworkBrowserOptions(lmcHome);
            expect(browserOpts).toEqual({
                env: { TZ: 'Asia/Tokyo' },
                extraArgs: [
                    '--lang=en-US',
                    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
                    '--proxy-server=socks5://127.0.0.1:1080',
                    '--proxy-bypass-list=localhost,127.0.0.1',
                ],
                blockGeolocation: true,
            });

            // Creates Default/Preferences from scratch
            const profileDir = join(lmcHome, 'chrome-profile');
            applyChromeProfileAntiRiskPreferences(profileDir, true);
            const prefsPath = join(profileDir, 'Default', 'Preferences');
            expect(JSON.parse(readFileSync(prefsPath, 'utf8'))).toEqual({
                profile: { default_content_setting_values: { geolocation: 2 } },
            });

            // Preserves existing keys when merging
            writeFileSync(
                prefsPath,
                JSON.stringify({
                    browser: { window_placement: { top: 10 } },
                    profile: {
                        name: 'MemberA',
                        default_content_setting_values: { notifications: 2 },
                    },
                }),
            );
            applyChromeProfileAntiRiskPreferences(profileDir, true);
            expect(JSON.parse(readFileSync(prefsPath, 'utf8'))).toEqual({
                browser: { window_placement: { top: 10 } },
                profile: {
                    name: 'MemberA',
                    default_content_setting_values: {
                        notifications: 2,
                        geolocation: 2,
                    },
                },
            });

            // Never throws on corrupt Preferences JSON
            const corruptDir = join(lmcHome, 'corrupt-profile');
            mkdirSync(join(corruptDir, 'Default'), { recursive: true });
            writeFileSync(join(corruptDir, 'Default', 'Preferences'), '{not-valid-json');
            expect(() => applyChromeProfileAntiRiskPreferences(corruptDir, true)).not.toThrow();
        });
    });

    describe('cross-platform script generation & command-injection prevention', () => {
        const baseProfile: HostNetworkProfile = {
            ...createDefaultHostNetworkProfile(),
            regionPreset: 'us-west',
            timezone: 'America/Los_Angeles',
            locale: 'en_US.UTF-8',
            browserLang: 'en-US',
            disableLocationServices: true,
            dnsMode: 'encrypted_public',
            dnsServers: ['1.1.1.1', '8.8.8.8'],
            disableIpv6: true,
            frp: {
                serverAddr: 'frp.example.com',
                serverPort: 7000,
                remotePort: 14193,
                localPort: 4193,
                proxyName: 'yulor-us',
                tlsEnable: true,
            },
            tailscale: { acceptDns: false, exitNode: 'us-exit-1' },
            cloudflared: { hostname: 'agent.example.com', serviceUrl: 'http://127.0.0.1:4193' },
        };

        it('generates darwin, linux, and win32 scripts across all 3 tunnel providers', () => {
            for (const provider of ['frp', 'tailscale', 'cloudflared'] as const) {
                const profile: HostNetworkProfile = { ...baseProfile, tunnelProvider: provider };

                const mac = generateHostHardeningScript({ profile, targetPlatform: 'darwin' });
                expect(mac.filename).toBe('yulor-host-env-macos.sh');
                expect(mac.shell).toBe('bash');
                expect(mac.content).toContain("systemsetup -settimezone 'America/Los_Angeles'");
                expect(mac.content).toContain("AppleLanguages -array 'en-US'");
                expect(mac.content).toContain('com.apple.locationd');
                expect(mac.content).toContain("networksetup -setdnsservers \"$svc\" '1.1.1.1' '8.8.8.8'");
                expect(mac.content).toContain('networksetup -setv6off');
                expect(mac.content).toContain('mDNSResponder');
                expect(mac.content).toContain('Post-Apply Self-Check');

                const linux = generateHostHardeningScript({ profile, targetPlatform: 'linux' });
                expect(linux.filename).toBe('yulor-host-env-linux.sh');
                expect(linux.shell).toBe('bash');
                expect(linux.content).toContain("timedatectl set-timezone 'America/Los_Angeles'");
                expect(linux.content).toContain("localectl set-locale 'LANG=en_US.UTF-8' 'LC_ALL=en_US.UTF-8'");
                expect(linux.content).toContain('systemctl mask geoclue.service');
                expect(linux.content).toContain('/etc/systemd/resolved.conf.d/99-yulor-antidns.conf');
                expect(linux.content).toContain('DNSOverTLS=opportunistic');
                expect(linux.content).toContain('net.ipv6.conf.all.disable_ipv6 = 1');
                expect(linux.content).toContain('Post-Apply Self-Check');

                const win = generateHostHardeningScript({ profile, targetPlatform: 'win32' });
                expect(win.filename).toBe('yulor-host-env-windows.ps1');
                expect(win.shell).toBe('powershell');
                expect(win.content).toContain("Set-TimeZone -Id 'Pacific Standard Time'");
                expect(win.content).toContain("Set-WinUserLanguageList -LanguageList 'en-US' -Force");
                expect(win.content).toContain("Set-Service -Name 'lfsvc' -StartupType Disabled");
                expect(win.content).toContain("ConsentStore\\location");
                expect(win.content).toContain("Set-DnsClientServerAddress");
                expect(win.content).toContain("Add-DnsClientDohServerAddress -ServerAddress '1.1.1.1'");
                expect(win.content).toContain("Disable-NetAdapterBinding -Name $adapter.Name -ComponentID 'ms_tcpip6'");
                expect(win.content).toContain('Clear-DnsClientCache');
                expect(win.content).toContain('Post-Apply Self-Check');

                if (provider === 'frp') {
                    expect(mac.content).toContain('/Library/LaunchDaemons/com.yulor.frpc.plist');
                    expect(linux.content).toContain('/etc/systemd/system/yulor-frpc.service');
                    expect(win.content).toContain("Register-ScheduledTask -TaskName 'Yulor-FRPC'");
                } else if (provider === 'tailscale') {
                    expect(mac.content).toContain("'--accept-dns=false'");
                    expect(mac.content).toContain("'--exit-node=us-exit-1'");
                    expect(linux.content).toContain('tailscale.com/install.sh');
                    expect(win.content).toContain("Tailscale.Tailscale");
                } else {
                    expect(mac.content).toContain('cloudflared service install');
                    expect(linux.content).toContain('cloudflared service install');
                    expect(win.content).toContain('cloudflared service install');
                }
            }
        });

        it('rejects command-injection payloads across timezone, locale, DNS, proxy, and FRP fields', () => {
            const badProfiles: HostNetworkProfile[] = [
                { ...baseProfile, timezone: 'America/Los_Angeles; rm -rf /' },
                { ...baseProfile, timezone: '../../etc/passwd' },
                { ...baseProfile, locale: 'en_US.UTF-8$(id)' },
                { ...baseProfile, browserLang: 'en-US`whoami`' },
                { ...baseProfile, dnsServers: ['1.1.1.1; cat /etc/shadow'] },
                { ...baseProfile, proxyUrl: 'file:///etc/passwd' },
                { ...baseProfile, proxyUrl: 'http://127.0.0.1:7890\nEVIL=1' },
                { ...baseProfile, frp: { serverAddr: 'frp.example.com$(id)', serverPort: 7000 } },
                { ...baseProfile, frp: { serverAddr: '-oProxyCommand=evil', serverPort: 7000 } },
                { ...baseProfile, frp: { serverAddr: 'frp.example.com', serverPort: 70000 } },
                { ...baseProfile, frp: { serverAddr: 'frp.example.com', serverPort: 7000, authToken: 'abc\ndef' } },
                { ...baseProfile, tailscale: { exitNode: '--evil;id' } },
                { ...baseProfile, cloudflared: { serviceUrl: 'javascript:alert(1)' } },
            ];

            for (const bad of badProfiles) {
                expect(() => validateHostNetworkProfile(bad)).toThrow();
                expect(() => generateHostHardeningScript({ profile: bad, targetPlatform: 'darwin' })).toThrow();
                expect(() => generateHostHardeningScript({ profile: bad, targetPlatform: 'linux' })).toThrow();
                expect(() => generateHostHardeningScript({ profile: bad, targetPlatform: 'win32' })).toThrow();
            }
        });
    });

    describe('hostNetworkEnvHandler RPC lifecycle', () => {
        it('supports status, apply (with secret retention & masking), script (non-mutating), and reset', async () => {
            const lmcHome = makeTempDir();
            const execSpy = vi.fn(async (cmd: string, args: string[]) => {
                if (cmd === 'defaults' && args[0] === 'write') return OK();
                if (cmd === 'defaults' && args[1] === 'NSGlobalDomain') return OK('(\n    "en-US"\n)\n');
                if (cmd === 'defaults' && args[1]?.includes('com.apple.locationd')) return OK('0\n');
                if (cmd === 'scutil') return OK('  nameserver[0] : 1.1.1.1\n');
                return FAIL();
            });
            const deps = createCleanMacDeps({ lmcHomeDir: lmcHome, execCommand: execSpy });
            const handler = hostNetworkEnvHandler({ lmcHomeDir: lmcHome, deps });

            // 1. status
            const statusRes = await handler({ action: 'status' });
            expect(statusRes.ok).toBe(true);
            expect(statusRes.profile.regionPreset).toBe('auto');
            if (!('audit' in statusRes) || !statusRes.audit) throw new Error('Expected audit in status response');
            expect(statusRes.audit.checks).toHaveLength(9);

            // 2. apply with FRP secret + macOS user locale
            const applyRes = await handler({
                action: 'apply',
                profile: {
                    regionPreset: 'us-west',
                    tunnelProvider: 'frp',
                    injectCliEnv: true,
                    frp: {
                        serverAddr: 'frp.team.internal',
                        serverPort: 7000,
                        remotePort: 14193,
                        localPort: 4193,
                    },
                },
                secrets: {
                    frpAuthToken: 'top-secret-frp-token-999',
                },
                applyMacosUserLocale: true,
                targetPlatform: 'darwin',
            });

            expect(applyRes.ok).toBe(true);
            if (!('appliedActions' in applyRes)) throw new Error('Expected apply response');
            expect(applyRes.appliedActions).toEqual(
                expect.arrayContaining(['saved_profile', 'wrote_frpc_toml', 'applied_macos_apple_languages']),
            );
            expect(applyRes.profile.timezone).toBe('America/Los_Angeles');
            expect(applyRes.profile.frp?.hasAuthToken).toBe(true);
            expect('authToken' in (applyRes.profile.frp ?? {})).toBe(false);
            // Secret MUST NOT leak in RPC profile OR generated script
            expect(JSON.stringify(applyRes)).not.toContain('top-secret-frp-token-999');

            const { profilePath, frpcConfigPath } = getHostNetworkPaths(lmcHome);
            expect(readFileSync(frpcConfigPath, 'utf8')).toContain('top-secret-frp-token-999');

            // 3. second apply without sending authToken preserves saved secret!
            const applyRes2 = await handler({
                action: 'apply',
                profile: {
                    regionPreset: 'jp',
                    tunnelProvider: 'frp',
                    frp: {
                        serverAddr: 'frp.team.internal',
                        serverPort: 7001,
                    },
                },
            });
            expect(applyRes2.profile.timezone).toBe('Asia/Tokyo');
            expect(applyRes2.profile.frp?.serverPort).toBe(7001);
            expect(applyRes2.profile.frp?.hasAuthToken).toBe(true);
            expect(readFileSync(frpcConfigPath, 'utf8')).toContain('top-secret-frp-token-999');
            expect(readFileSync(frpcConfigPath, 'utf8')).toContain('serverPort = 7001');

            // 4. script action does NOT mutate saved profile.json on disk
            const beforeDisk = readFileSync(profilePath, 'utf8');
            const scriptRes = await handler({
                action: 'script',
                targetPlatform: 'win32',
                profile: { regionPreset: 'gb', tunnelProvider: 'tailscale' },
            });
            expect(scriptRes.ok).toBe(true);
            if (!('script' in scriptRes) || !scriptRes.script) throw new Error('Expected script response');
            expect(scriptRes.script.filename).toBe('yulor-host-env-windows.ps1');
            expect(scriptRes.script.content).toContain("Set-TimeZone -Id 'GMT Standard Time'");
            expect(readFileSync(profilePath, 'utf8')).toBe(beforeDisk);

            // 5. reset deletes profile.json & frpc.toml
            const resetRes = await handler({ action: 'reset' });
            expect(resetRes.ok).toBe(true);
            expect(existsSync(profilePath)).toBe(false);
            expect(existsSync(frpcConfigPath)).toBe(false);
            expect(resetRes.profile.regionPreset).toBe('auto');

            // 6. unsupported action throws
            await expect(handler({ action: 'unknown-action' })).rejects.toThrow(/Unsupported host-network-env action/);
        });

        it('handles apply-egress (proxy, clash, clear-proxy) safely and blocks non-LAN Clash URLs', async () => {
            const http = await import('node:http');
            const received: Array<{ url?: string; auth?: string; body: string }> = [];
            const clashServer = http.createServer((req, res) => {
                let body = '';
                req.on('data', (chunk) => { body += chunk; });
                req.on('end', () => {
                    received.push({ url: req.url, auth: req.headers.authorization, body });
                    res.statusCode = 204;
                    res.end();
                });
            });
            await new Promise<void>((resolve) => clashServer.listen(0, '127.0.0.1', () => resolve()));
            const addr = clashServer.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;

            const tmpDir = makeTempDir();
            try {
                const handler = hostNetworkEnvHandler({ lmcHomeDir: tmpDir });

                // 1. Apply proxy egress
                const proxyRes = await handler({
                    action: 'apply-egress',
                    mode: 'proxy',
                    egressName: 'Office Proxy',
                    proxyUrl: 'http://192.168.10.2:7890',
                });
                expect(proxyRes.ok).toBe(true);
                const loaded1 = readHostNetworkProfile(tmpDir);
                expect(loaded1.proxyUrl).toBe('http://192.168.10.2:7890');
                expect(loaded1.injectCliEnv).toBe(true);
                expect(loaded1.egressManagedProxy).toBe(true);
                expect(loaded1.egressBindingName).toBe('Office Proxy');

                // 2. Apply Clash egress without proxyUrl — switches Clash group AND clears stale egress-managed proxy
                const clashRes = await handler({
                    action: 'apply-egress',
                    mode: 'clash',
                    egressName: 'Office Clash',
                    clashApiUrl: `http://127.0.0.1:${port}`,
                    clashGroup: 'AI Proxy',
                    clashNode: 'Office-SIM',
                    clashSecret: 'clash-secret-123',
                });
                expect(clashRes.ok).toBe(true);
                expect(received).toHaveLength(1);
                expect(received[0].url).toBe('/proxies/AI%20Proxy');
                expect(received[0].auth).toBe('Bearer clash-secret-123');
                expect(JSON.parse(received[0].body)).toEqual({ name: 'Office-SIM' });
                const loaded2 = readHostNetworkProfile(tmpDir);
                expect(loaded2.proxyUrl).toBe('');
                expect(loaded2.injectCliEnv).toBe(false);
                expect(loaded2.egressManagedProxy).toBeUndefined();

                // 3. Rejects public internet Clash URL (SSRF guard)
                await expect(
                    handler({
                        action: 'apply-egress',
                        mode: 'clash',
                        clashApiUrl: 'https://evil.example.com:9090',
                        clashGroup: 'PROXY',
                        clashNode: 'NodeA',
                    }),
                ).rejects.toThrow(/仅允许本机回环或局域网地址/);

                // 4. clear-proxy does NOT clobber manually configured proxyUrl
                saveHostNetworkProfile(
                    {
                        ...createDefaultHostNetworkProfile(),
                        proxyUrl: 'http://127.0.0.1:8888',
                        injectCliEnv: true,
                    },
                    tmpDir,
                );
                const clearManual = await handler({ action: 'apply-egress', mode: 'clear-proxy' });
                expect(clearManual.ok).toBe(true);
                expect(readHostNetworkProfile(tmpDir).proxyUrl).toBe('http://127.0.0.1:8888');
            } finally {
                await new Promise<void>((resolve) => clashServer.close(() => resolve()));
            }
        });
    });
});
