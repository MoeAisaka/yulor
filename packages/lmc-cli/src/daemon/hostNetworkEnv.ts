import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import axios from 'axios';
import { configuration } from '@/configuration';

export type HostNetworkRegionPreset =
    | 'auto'
    | 'us-west'
    | 'us-east'
    | 'sg'
    | 'jp'
    | 'gb'
    | 'de'
    | 'custom';

export type HostDnsMode = 'proxy_local' | 'encrypted_public' | 'custom';

export type HostTunnelProvider = 'none' | 'frp' | 'tailscale' | 'cloudflared';

export type HostNetworkTargetPlatform = 'darwin' | 'linux' | 'win32';

export type HostNetworkCheckStatus = 'pass' | 'warn' | 'fail';

export type HostNetworkCheckId =
    | 'centre'
    | 'tunnel'
    | 'egress'
    | 'timezone'
    | 'locale'
    | 'location'
    | 'dns'
    | 'ipv6'
    | 'browser';

export interface HostNetworkFrpConfig {
    serverAddr: string;
    serverPort: number;
    authToken?: string;
    hasAuthToken?: boolean;
    remotePort?: number;
    localPort?: number;
    proxyName?: string;
    tlsEnable?: boolean;
}

export interface HostNetworkTailscaleConfig {
    acceptDns?: boolean;
    exitNode?: string;
    authKey?: string;
    hasAuthKey?: boolean;
}

export interface HostNetworkCloudflaredConfig {
    hostname?: string;
    serviceUrl?: string;
    tunnelToken?: string;
    hasTunnelToken?: boolean;
}

export interface HostNetworkProfile {
    updatedAt: number;
    regionPreset: HostNetworkRegionPreset;
    timezone: string;
    locale: string;
    browserLang: string;
    disableLocationServices: boolean;
    blockBrowserGeolocation: boolean;
    disableWebRtcLeak: boolean;
    dnsMode: HostDnsMode;
    dnsServers: string[];
    disableIpv6: boolean;
    proxyUrl: string;
    noProxy: string;
    injectCliEnv: boolean;
    egressManagedProxy?: boolean;
    egressBindingName?: string;
    tunnelProvider: HostTunnelProvider;
    frp?: HostNetworkFrpConfig;
    tailscale?: HostNetworkTailscaleConfig;
    cloudflared?: HostNetworkCloudflaredConfig;
}

export interface HostNetworkSecrets {
    frpAuthToken?: string | null;
    tailscaleAuthKey?: string | null;
    cloudflaredTunnelToken?: string | null;
    frp?: { authToken?: string | null };
    tailscale?: { authKey?: string | null };
    cloudflared?: { tunnelToken?: string | null };
}

export interface RegionPresetDefinition {
    id: Exclude<HostNetworkRegionPreset, 'auto' | 'custom'>;
    label: string;
    timezone: string;
    windowsTimezone: string;
    locale: string;
    browserLang: string;
    countryCode: string;
}

export const REGION_PRESETS: Record<
    Exclude<HostNetworkRegionPreset, 'auto' | 'custom'>,
    RegionPresetDefinition
> = {
    'us-west': {
        id: 'us-west',
        label: 'US West (Los Angeles)',
        timezone: 'America/Los_Angeles',
        windowsTimezone: 'Pacific Standard Time',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        countryCode: 'US',
    },
    'us-east': {
        id: 'us-east',
        label: 'US East (New York)',
        timezone: 'America/New_York',
        windowsTimezone: 'Eastern Standard Time',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        countryCode: 'US',
    },
    sg: {
        id: 'sg',
        label: 'Singapore',
        timezone: 'Asia/Singapore',
        windowsTimezone: 'Singapore Standard Time',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        countryCode: 'SG',
    },
    jp: {
        id: 'jp',
        label: 'Japan (Tokyo)',
        timezone: 'Asia/Tokyo',
        windowsTimezone: 'Tokyo Standard Time',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        countryCode: 'JP',
    },
    gb: {
        id: 'gb',
        label: 'United Kingdom (London)',
        timezone: 'Europe/London',
        windowsTimezone: 'GMT Standard Time',
        locale: 'en_GB.UTF-8',
        browserLang: 'en-GB',
        countryCode: 'GB',
    },
    de: {
        id: 'de',
        label: 'Germany (Berlin)',
        timezone: 'Europe/Berlin',
        windowsTimezone: 'W. Europe Standard Time',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        countryCode: 'DE',
    },
};

const IANA_ALIASES: Record<string, string> = {
    'US/Pacific': 'America/Los_Angeles',
    'US/Eastern': 'America/New_York',
    'US/Central': 'America/Chicago',
    'US/Mountain': 'America/Denver',
    'Asia/Chongqing': 'Asia/Shanghai',
    'Asia/Harbin': 'Asia/Shanghai',
    'Asia/Chungking': 'Asia/Shanghai',
    'Asia/Urumqi': 'Asia/Shanghai',
    'PRC': 'Asia/Shanghai',
    'Asia/Calcutta': 'Asia/Kolkata',
    'Asia/Saigon': 'Asia/Ho_Chi_Minh',
    'Etc/UTC': 'UTC',
    'Etc/GMT': 'UTC',
    'GMT': 'UTC',
    'Europe/Kiev': 'Europe/Kyiv',
    'Japan': 'Asia/Tokyo',
    'Singapore': 'Asia/Singapore',
    'GB': 'Europe/London',
};

const IANA_TO_WINDOWS_TZ: Record<string, string> = {
    'America/Los_Angeles': 'Pacific Standard Time',
    'America/Vancouver': 'Pacific Standard Time',
    'America/Tijuana': 'Pacific Standard Time',
    'America/Denver': 'Mountain Standard Time',
    'America/Phoenix': 'US Mountain Standard Time',
    'America/Chicago': 'Central Standard Time',
    'America/Mexico_City': 'Central Standard Time (Mexico)',
    'America/New_York': 'Eastern Standard Time',
    'America/Toronto': 'Eastern Standard Time',
    'America/Anchorage': 'Alaskan Standard Time',
    'Pacific/Honolulu': 'Hawaiian Standard Time',
    'America/Sao_Paulo': 'E. South America Standard Time',
    'Europe/London': 'GMT Standard Time',
    'Europe/Dublin': 'GMT Standard Time',
    'Europe/Lisbon': 'GMT Standard Time',
    'Europe/Berlin': 'W. Europe Standard Time',
    'Europe/Amsterdam': 'W. Europe Standard Time',
    'Europe/Zurich': 'W. Europe Standard Time',
    'Europe/Rome': 'W. Europe Standard Time',
    'Europe/Stockholm': 'W. Europe Standard Time',
    'Europe/Vienna': 'W. Europe Standard Time',
    'Europe/Paris': 'Romance Standard Time',
    'Europe/Madrid': 'Romance Standard Time',
    'Europe/Brussels': 'Romance Standard Time',
    'Europe/Warsaw': 'Central European Standard Time',
    'Europe/Prague': 'Central Europe Standard Time',
    'Europe/Athens': 'GTB Standard Time',
    'Europe/Helsinki': 'FLE Standard Time',
    'Europe/Kyiv': 'FLE Standard Time',
    'Europe/Moscow': 'Russian Standard Time',
    'Europe/Istanbul': 'Turkey Standard Time',
    'Asia/Dubai': 'Arabian Standard Time',
    'Asia/Kolkata': 'India Standard Time',
    'Asia/Bangkok': 'SE Asia Standard Time',
    'Asia/Ho_Chi_Minh': 'SE Asia Standard Time',
    'Asia/Jakarta': 'SE Asia Standard Time',
    'Asia/Singapore': 'Singapore Standard Time',
    'Asia/Kuala_Lumpur': 'Singapore Standard Time',
    'Asia/Manila': 'Singapore Standard Time',
    'Asia/Shanghai': 'China Standard Time',
    'Asia/Hong_Kong': 'China Standard Time',
    'Asia/Taipei': 'Taipei Standard Time',
    'Asia/Tokyo': 'Tokyo Standard Time',
    'Asia/Seoul': 'Korea Standard Time',
    'Australia/Sydney': 'AUS Eastern Standard Time',
    'Australia/Melbourne': 'AUS Eastern Standard Time',
    'Australia/Brisbane': 'E. Australia Standard Time',
    'Australia/Perth': 'W. Australia Standard Time',
    'Pacific/Auckland': 'New Zealand Standard Time',
    'UTC': 'UTC',
};

const WINDOWS_TO_IANA_TZ: Record<string, string> = {
    'Pacific Standard Time': 'America/Los_Angeles',
    'Mountain Standard Time': 'America/Denver',
    'US Mountain Standard Time': 'America/Phoenix',
    'Central Standard Time': 'America/Chicago',
    'Eastern Standard Time': 'America/New_York',
    'Alaskan Standard Time': 'America/Anchorage',
    'Hawaiian Standard Time': 'Pacific/Honolulu',
    'E. South America Standard Time': 'America/Sao_Paulo',
    'GMT Standard Time': 'Europe/London',
    'W. Europe Standard Time': 'Europe/Berlin',
    'Romance Standard Time': 'Europe/Paris',
    'Central European Standard Time': 'Europe/Warsaw',
    'Central Europe Standard Time': 'Europe/Prague',
    'FLE Standard Time': 'Europe/Helsinki',
    'Russian Standard Time': 'Europe/Moscow',
    'Arabian Standard Time': 'Asia/Dubai',
    'India Standard Time': 'Asia/Kolkata',
    'SE Asia Standard Time': 'Asia/Bangkok',
    'Singapore Standard Time': 'Asia/Singapore',
    'China Standard Time': 'Asia/Shanghai',
    'Taipei Standard Time': 'Asia/Taipei',
    'Tokyo Standard Time': 'Asia/Tokyo',
    'Korea Standard Time': 'Asia/Seoul',
    'AUS Eastern Standard Time': 'Australia/Sydney',
    'New Zealand Standard Time': 'Pacific/Auckland',
    'UTC': 'UTC',
};

export function canonicalizeIanaTimezone(iana: string): string {
    const trimmed = iana.trim();
    return IANA_ALIASES[trimmed] ?? trimmed;
}

export function ianaToWindowsTimezone(iana: string): string {
    const canonical = canonicalizeIanaTimezone(iana);
    return IANA_TO_WINDOWS_TZ[canonical] ?? 'UTC';
}

export function windowsToIanaTimezone(windowsTz: string): string | null {
    const trimmed = windowsTz.trim();
    if (!trimmed) return null;
    return WINDOWS_TO_IANA_TZ[trimmed] ?? null;
}

export const DEFAULT_PROBE_TIMEOUT_MS = 3500;
export const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';

const CONTROL_CHARS_RE = /[\r\n\0\x01-\x1f\x7f]/;
const TIMEZONE_RE = /^[A-Za-z0-9_/+.-]{2,64}$/;
const LOCALE_RE = /^[A-Za-z0-9_.@-]{2,32}$/;
const BROWSER_LANG_RE = /^[A-Za-z0-9_-]{2,32}$/;
const NO_PROXY_RE = /^[A-Za-z0-9._:,;/*\[\]-]{1,512}$/;
const HOSTNAME_RE = /^[A-Za-z0-9.-]{1,253}$/;
const PROXY_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const EXIT_NODE_RE = /^[A-Za-z0-9._:-]{1,128}$/;

const VALID_REGION_PRESETS = new Set<HostNetworkRegionPreset>([
    'auto', 'us-west', 'us-east', 'sg', 'jp', 'gb', 'de', 'custom',
]);
const VALID_DNS_MODES = new Set<HostDnsMode>(['proxy_local', 'encrypted_public', 'custom']);
const VALID_TUNNEL_PROVIDERS = new Set<HostTunnelProvider>(['none', 'frp', 'tailscale', 'cloudflared']);

const CN_HIGH_RISK_DNS_EXACT = new Set([
    '114.114.114.114',
    '114.114.115.115',
    '223.5.5.5',
    '223.6.6.6',
    '119.29.29.29',
    '119.28.28.28',
    '182.254.116.116',
    '180.76.76.76',
    '1.2.4.8',
    '210.2.4.8',
    '2400:3200::1',
    '2400:3200:baba::1',
    '2402:4e00::',
]);

const CN_HIGH_RISK_DNS_PREFIXES = [
    '202.96.',
    '202.106.',
    '211.136.',
    '221.130.',
];

const CLEAN_GLOBAL_OR_LOCAL_DNS_EXACT = new Set([
    '127.0.0.1',
    '127.0.0.53',
    '::1',
    '100.100.100.100',
    '1.1.1.1',
    '1.0.0.1',
    '8.8.8.8',
    '8.8.4.4',
    '9.9.9.9',
    '149.112.112.112',
    '208.67.222.222',
    '208.67.220.220',
    '2606:4700:4700::1111',
    '2606:4700:4700::1001',
    '2001:4860:4860::8888',
    '2001:4860:4860::8844',
    '2620:fe::fe',
]);

export interface CommandResult {
    ok: boolean;
    stdout: string;
    stderr: string;
    exitCode?: number | null;
    timedOut?: boolean;
}

export interface CentreProbeResult {
    url: string;
    reachable: boolean;
    statusCode?: number;
    latencyMs?: number;
    error?: string;
}

export interface EgressGeoInfo {
    ip?: string;
    country?: string;
    countryCode?: string;
    region?: string;
    city?: string;
    timezone?: string;
    isp?: string;
    org?: string;
    asn?: string;
    source?: string;
    probeError?: string;
}

export interface HostTunnelAudit {
    activeProvider: HostTunnelProvider;
    configuredProvider: HostTunnelProvider;
    tailscale: {
        installed: boolean;
        running: boolean;
        ip?: string;
        tailnet?: string;
        exitNode?: string;
    };
    frp: {
        installed: boolean;
        running: boolean;
        configExists: boolean;
        configPath: string;
    };
    cloudflared: {
        installed: boolean;
        running: boolean;
    };
}

export interface HostNetworkCheckItem {
    id: HostNetworkCheckId;
    label: string;
    status: HostNetworkCheckStatus;
    value: string;
    detail: string;
    recommendation?: string;
}

export interface HostNetworkAuditResult {
    auditedAt: number;
    platform: NodeJS.Platform;
    hostname: string;
    score: number;
    summary: {
        pass: number;
        warn: number;
        fail: number;
    };
    centre: CentreProbeResult;
    tunnel: HostTunnelAudit;
    egress: EgressGeoInfo;
    timezone: {
        osTimezone: string | null;
        processTimezone: string;
        windowsTimezone?: string | null;
        egressTimezone: string | null;
        timezoneMatchesEgress: boolean | null;
    };
    locale: {
        osLocale: string | null;
        langEnv: string | null;
        appleLanguages?: string[];
    };
    location: {
        status: 'disabled' | 'enabled' | 'unknown';
        detail?: string;
    };
    dns: {
        servers: string[];
        leakRisk: 'low' | 'medium' | 'high';
        riskyServers: string[];
        reason: string;
    };
    ipv6: {
        globalAddresses: string[];
        ipv6Leak: boolean;
    };
    browser: {
        blockGeolocation: boolean;
        disableWebRtcLeak: boolean;
        browserLang: string;
        timezone: string;
        proxyConfigured: boolean;
    };
    checks: HostNetworkCheckItem[];
}

export interface AuditDeps {
    platform?: NodeJS.Platform;
    hostname?: string;
    serverUrl?: string;
    lmcHomeDir?: string;
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    execCommand?: (cmd: string, args: string[], timeoutMs?: number) => Promise<CommandResult>;
    readTextFile?: (filePath: string) => string | null;
    readLink?: (filePath: string) => string | null;
    fileExists?: (filePath: string) => boolean;
    networkInterfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
    intlTimeZone?: () => string;
    probeCentre?: (serverUrl: string, timeoutMs: number) => Promise<CentreProbeResult>;
    probeEgress?: (timeoutMs: number, env: NodeJS.ProcessEnv) => Promise<EgressGeoInfo>;
}

export interface GenerateScriptOptions {
    profile: HostNetworkProfile;
    targetPlatform?: HostNetworkTargetPlatform | 'macos' | 'windows';
    includeSecrets?: boolean;
    secrets?: HostNetworkSecrets;
    lmcHomeDir?: string;
}

export interface GeneratedHardeningScript {
    platform: HostNetworkTargetPlatform;
    targetPlatform: HostNetworkTargetPlatform;
    filename: string;
    shell: 'bash' | 'powershell';
    content: string;
    requiresAdmin: boolean;
    summarySteps: string[];
}

export interface HostNetworkBrowserOptions {
    env: Record<string, string>;
    extraArgs: string[];
    blockGeolocation: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function createDefaultHostNetworkProfile(): HostNetworkProfile {
    return {
        updatedAt: 0,
        regionPreset: 'auto',
        timezone: '',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        disableLocationServices: true,
        blockBrowserGeolocation: true,
        disableWebRtcLeak: true,
        dnsMode: 'encrypted_public',
        dnsServers: ['1.1.1.1', '8.8.8.8'],
        disableIpv6: true,
        proxyUrl: '',
        noProxy: DEFAULT_NO_PROXY,
        injectCliEnv: false,
        tunnelProvider: 'none',
    };
}

export function getHostNetworkPaths(lmcHomeDir?: string): {
    dir: string;
    profilePath: string;
    frpcConfigPath: string;
} {
    const resolvedLmcHome = resolve(lmcHomeDir ?? configuration.lmcHomeDir);
    const dir = join(resolvedLmcHome, 'host-network');
    return {
        dir,
        profilePath: join(dir, 'profile.json'),
        frpcConfigPath: join(dir, 'frpc.toml'),
    };
}

function writeFileAtomic0600(filePath: string, content: string): void {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    writeFileSync(tmpPath, content, { mode: 0o600 });
    try {
        renameSync(tmpPath, filePath);
    } catch {
        writeFileSync(filePath, content, { mode: 0o600 });
        try { unlinkSync(tmpPath); } catch {}
    }
    try {
        chmodSync(filePath, 0o600);
    } catch {
        // Ignore chmod errors on Windows.
    }
}

export function isValidTimezone(tz: string): boolean {
    if (!tz || CONTROL_CHARS_RE.test(tz)) return false;
    if (tz.startsWith('-') || tz.startsWith('/') || tz.includes('..')) return false;
    return TIMEZONE_RE.test(tz);
}

export function isValidLocale(locale: string): boolean {
    if (!locale || CONTROL_CHARS_RE.test(locale) || locale.startsWith('-')) return false;
    return LOCALE_RE.test(locale);
}

export function isValidBrowserLang(lang: string): boolean {
    if (!lang || CONTROL_CHARS_RE.test(lang) || lang.startsWith('-')) return false;
    return BROWSER_LANG_RE.test(lang);
}

export function isValidDnsIp(ip: string): boolean {
    if (!ip || CONTROL_CHARS_RE.test(ip) || /\s/.test(ip)) return false;
    return net.isIP(ip) !== 0;
}

export function isValidProxyUrl(raw: string): boolean {
    if (!raw || CONTROL_CHARS_RE.test(raw) || /\s/.test(raw)) return false;
    try {
        const parsed = new URL(raw);
        if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsed.protocol)) {
            return false;
        }
        return Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

export function isValidNoProxy(raw: string): boolean {
    if (!raw || CONTROL_CHARS_RE.test(raw)) return false;
    return NO_PROXY_RE.test(raw);
}

export function isValidHostname(host: string): boolean {
    if (!host || CONTROL_CHARS_RE.test(host)) return false;
    if (host.startsWith('-') || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return false;
    return HOSTNAME_RE.test(host);
}

export function isValidPort(port: unknown): port is number {
    return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function isValidProxyName(name: string): boolean {
    if (!name || CONTROL_CHARS_RE.test(name) || name.startsWith('-')) return false;
    return PROXY_NAME_RE.test(name);
}

export function isValidSecretValue(secret: string): boolean {
    if (CONTROL_CHARS_RE.test(secret)) return false;
    return secret.length <= 2048;
}

export function isValidExitNode(node: string): boolean {
    if (!node || CONTROL_CHARS_RE.test(node) || node.startsWith('-')) return false;
    return EXIT_NODE_RE.test(node);
}

export function isValidHttpServiceUrl(raw: string): boolean {
    if (!raw || CONTROL_CHARS_RE.test(raw) || /\s/.test(raw)) return false;
    try {
        const parsed = new URL(raw);
        return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

export function validateHostNetworkProfile(profile: HostNetworkProfile): void {
    if (!VALID_REGION_PRESETS.has(profile.regionPreset)) {
        throw new Error(`Invalid regionPreset: ${String(profile.regionPreset)}`);
    }
    if (profile.timezone && !isValidTimezone(profile.timezone)) {
        throw new Error(`Invalid timezone: ${profile.timezone}`);
    }
    if (profile.locale && !isValidLocale(profile.locale)) {
        throw new Error(`Invalid locale: ${profile.locale}`);
    }
    if (profile.browserLang && !isValidBrowserLang(profile.browserLang)) {
        throw new Error(`Invalid browserLang: ${profile.browserLang}`);
    }
    if (!VALID_DNS_MODES.has(profile.dnsMode)) {
        throw new Error(`Invalid dnsMode: ${String(profile.dnsMode)}`);
    }
    if (!Array.isArray(profile.dnsServers)) {
        throw new Error('dnsServers must be an array of IP addresses');
    }
    for (const ip of profile.dnsServers) {
        if (typeof ip !== 'string' || !isValidDnsIp(ip)) {
            throw new Error(`Invalid DNS server IP: ${String(ip)}`);
        }
    }
    if (profile.proxyUrl && !isValidProxyUrl(profile.proxyUrl)) {
        throw new Error(`Invalid proxyUrl (only http/https/socks5/socks5h allowed): ${profile.proxyUrl}`);
    }
    if (profile.noProxy && !isValidNoProxy(profile.noProxy)) {
        throw new Error(`Invalid noProxy value: ${profile.noProxy}`);
    }
    if (!VALID_TUNNEL_PROVIDERS.has(profile.tunnelProvider)) {
        throw new Error(`Invalid tunnelProvider: ${String(profile.tunnelProvider)}`);
    }

    if (profile.frp) {
        if (profile.frp.serverAddr && !isValidHostname(profile.frp.serverAddr)) {
            throw new Error(`Invalid FRP serverAddr: ${profile.frp.serverAddr}`);
        }
        if (profile.frp.serverPort !== undefined && !isValidPort(profile.frp.serverPort)) {
            throw new Error(`Invalid FRP serverPort: ${String(profile.frp.serverPort)}`);
        }
        if (profile.frp.remotePort !== undefined && !isValidPort(profile.frp.remotePort)) {
            throw new Error(`Invalid FRP remotePort: ${String(profile.frp.remotePort)}`);
        }
        if (profile.frp.localPort !== undefined && !isValidPort(profile.frp.localPort)) {
            throw new Error(`Invalid FRP localPort: ${String(profile.frp.localPort)}`);
        }
        if (profile.frp.proxyName && !isValidProxyName(profile.frp.proxyName)) {
            throw new Error(`Invalid FRP proxyName: ${profile.frp.proxyName}`);
        }
        if (profile.frp.authToken !== undefined && !isValidSecretValue(profile.frp.authToken)) {
            throw new Error('Invalid FRP authToken (control characters or oversized value)');
        }
    }

    if (profile.tailscale) {
        if (profile.tailscale.exitNode && !isValidExitNode(profile.tailscale.exitNode)) {
            throw new Error(`Invalid Tailscale exitNode: ${profile.tailscale.exitNode}`);
        }
        if (profile.tailscale.authKey !== undefined && !isValidSecretValue(profile.tailscale.authKey)) {
            throw new Error('Invalid Tailscale authKey (control characters or oversized value)');
        }
    }

    if (profile.cloudflared) {
        if (profile.cloudflared.hostname && !isValidHostname(profile.cloudflared.hostname)) {
            throw new Error(`Invalid Cloudflared hostname: ${profile.cloudflared.hostname}`);
        }
        if (profile.cloudflared.serviceUrl && !isValidHttpServiceUrl(profile.cloudflared.serviceUrl)) {
            throw new Error(`Invalid Cloudflared serviceUrl: ${profile.cloudflared.serviceUrl}`);
        }
        if (profile.cloudflared.tunnelToken !== undefined && !isValidSecretValue(profile.cloudflared.tunnelToken)) {
            throw new Error('Invalid Cloudflared tunnelToken (control characters or oversized value)');
        }
    }
}

export function sanitizeProfileForResponse(profile: HostNetworkProfile): HostNetworkProfile {
    const sanitized: HostNetworkProfile = {
        updatedAt: profile.updatedAt,
        regionPreset: profile.regionPreset,
        timezone: profile.timezone,
        locale: profile.locale,
        browserLang: profile.browserLang,
        disableLocationServices: profile.disableLocationServices,
        blockBrowserGeolocation: profile.blockBrowserGeolocation,
        disableWebRtcLeak: profile.disableWebRtcLeak,
        dnsMode: profile.dnsMode,
        dnsServers: [...profile.dnsServers],
        disableIpv6: profile.disableIpv6,
        proxyUrl: profile.proxyUrl,
        noProxy: profile.noProxy,
        injectCliEnv: profile.injectCliEnv,
        ...(profile.egressManagedProxy ? { egressManagedProxy: true } : {}),
        ...(profile.egressBindingName ? { egressBindingName: profile.egressBindingName } : {}),
        tunnelProvider: profile.tunnelProvider,
    };

    if (profile.frp) {
        const { authToken, ...rest } = profile.frp;
        sanitized.frp = {
            ...rest,
            hasAuthToken: Boolean((typeof authToken === 'string' && authToken.length > 0) || profile.frp.hasAuthToken),
        };
    }

    if (profile.tailscale) {
        const { authKey, ...rest } = profile.tailscale;
        sanitized.tailscale = {
            ...rest,
            hasAuthKey: Boolean((typeof authKey === 'string' && authKey.length > 0) || profile.tailscale.hasAuthKey),
        };
    }

    if (profile.cloudflared) {
        const { tunnelToken, ...rest } = profile.cloudflared;
        sanitized.cloudflared = {
            ...rest,
            hasTunnelToken: Boolean(
                (typeof tunnelToken === 'string' && tunnelToken.length > 0) || profile.cloudflared.hasTunnelToken,
            ),
        };
    }

    return sanitized;
}

function normalizeLoadedProfile(raw: unknown): HostNetworkProfile {
    const defaults = createDefaultHostNetworkProfile();
    if (!isPlainRecord(raw)) return defaults;

    const regionPreset: HostNetworkRegionPreset =
        typeof raw.regionPreset === 'string' && VALID_REGION_PRESETS.has(raw.regionPreset as HostNetworkRegionPreset)
            ? (raw.regionPreset as HostNetworkRegionPreset)
            : defaults.regionPreset;

    const dnsMode: HostDnsMode =
        typeof raw.dnsMode === 'string' && VALID_DNS_MODES.has(raw.dnsMode as HostDnsMode)
            ? (raw.dnsMode as HostDnsMode)
            : defaults.dnsMode;

    const tunnelProvider: HostTunnelProvider =
        typeof raw.tunnelProvider === 'string' && VALID_TUNNEL_PROVIDERS.has(raw.tunnelProvider as HostTunnelProvider)
            ? (raw.tunnelProvider as HostTunnelProvider)
            : defaults.tunnelProvider;

    const dnsServers = Array.isArray(raw.dnsServers)
        ? raw.dnsServers.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
        : defaults.dnsServers;

    const profile: HostNetworkProfile = {
        updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : defaults.updatedAt,
        regionPreset,
        timezone: typeof raw.timezone === 'string' ? raw.timezone.trim() : defaults.timezone,
        locale: typeof raw.locale === 'string' ? raw.locale.trim() : defaults.locale,
        browserLang: typeof raw.browserLang === 'string' ? raw.browserLang.trim() : defaults.browserLang,
        disableLocationServices:
            typeof raw.disableLocationServices === 'boolean'
                ? raw.disableLocationServices
                : defaults.disableLocationServices,
        blockBrowserGeolocation:
            typeof raw.blockBrowserGeolocation === 'boolean'
                ? raw.blockBrowserGeolocation
                : defaults.blockBrowserGeolocation,
        disableWebRtcLeak:
            typeof raw.disableWebRtcLeak === 'boolean' ? raw.disableWebRtcLeak : defaults.disableWebRtcLeak,
        dnsMode,
        dnsServers,
        disableIpv6: typeof raw.disableIpv6 === 'boolean' ? raw.disableIpv6 : defaults.disableIpv6,
        proxyUrl: typeof raw.proxyUrl === 'string' ? raw.proxyUrl.trim() : defaults.proxyUrl,
        noProxy: typeof raw.noProxy === 'string' ? raw.noProxy.trim() : defaults.noProxy,
        injectCliEnv: typeof raw.injectCliEnv === 'boolean' ? raw.injectCliEnv : defaults.injectCliEnv,
        ...(raw.egressManagedProxy === true ? { egressManagedProxy: true } : {}),
        ...(typeof raw.egressBindingName === 'string' && raw.egressBindingName.trim()
            ? { egressBindingName: raw.egressBindingName.trim().slice(0, 48) }
            : {}),
        tunnelProvider,
    };

    if (isPlainRecord(raw.frp)) {
        const f = raw.frp;
        const authToken = typeof f.authToken === 'string' && f.authToken.length > 0 ? f.authToken : undefined;
        profile.frp = {
            serverAddr: typeof f.serverAddr === 'string' ? f.serverAddr.trim() : '',
            serverPort: typeof f.serverPort === 'number' && Number.isFinite(f.serverPort) ? Math.floor(f.serverPort) : 7000,
            ...(authToken ? { authToken } : {}),
            hasAuthToken: Boolean(authToken || f.hasAuthToken === true),
            ...(typeof f.remotePort === 'number' && Number.isFinite(f.remotePort) ? { remotePort: Math.floor(f.remotePort) } : {}),
            ...(typeof f.localPort === 'number' && Number.isFinite(f.localPort) ? { localPort: Math.floor(f.localPort) } : {}),
            ...(typeof f.proxyName === 'string' && f.proxyName.trim() ? { proxyName: f.proxyName.trim() } : {}),
            ...(typeof f.tlsEnable === 'boolean' ? { tlsEnable: f.tlsEnable } : {}),
        };
    }

    if (isPlainRecord(raw.tailscale)) {
        const t = raw.tailscale;
        const authKey = typeof t.authKey === 'string' && t.authKey.length > 0 ? t.authKey : undefined;
        profile.tailscale = {
            ...(typeof t.acceptDns === 'boolean' ? { acceptDns: t.acceptDns } : {}),
            ...(typeof t.exitNode === 'string' && t.exitNode.trim() ? { exitNode: t.exitNode.trim() } : {}),
            ...(authKey ? { authKey } : {}),
            hasAuthKey: Boolean(authKey || t.hasAuthKey === true),
        };
    }

    if (isPlainRecord(raw.cloudflared)) {
        const c = raw.cloudflared;
        const tunnelToken = typeof c.tunnelToken === 'string' && c.tunnelToken.length > 0 ? c.tunnelToken : undefined;
        profile.cloudflared = {
            ...(typeof c.hostname === 'string' && c.hostname.trim() ? { hostname: c.hostname.trim() } : {}),
            ...(typeof c.serviceUrl === 'string' && c.serviceUrl.trim() ? { serviceUrl: c.serviceUrl.trim() } : {}),
            ...(tunnelToken ? { tunnelToken } : {}),
            hasTunnelToken: Boolean(tunnelToken || c.hasTunnelToken === true),
        };
    }

    return profile;
}

export function readHostNetworkProfile(lmcHomeDir?: string): HostNetworkProfile {
    try {
        const { profilePath } = getHostNetworkPaths(lmcHomeDir);
        if (!existsSync(profilePath)) {
            return createDefaultHostNetworkProfile();
        }
        const parsed = JSON.parse(readFileSync(profilePath, 'utf8'));
        return normalizeLoadedProfile(parsed);
    } catch {
        return createDefaultHostNetworkProfile();
    }
}

export function saveHostNetworkProfile(profile: HostNetworkProfile, lmcHomeDir?: string): HostNetworkProfile {
    validateHostNetworkProfile(profile);
    const { profilePath } = getHostNetworkPaths(lmcHomeDir);
    const toStore: HostNetworkProfile = {
        ...profile,
        updatedAt: profile.updatedAt > 0 ? profile.updatedAt : Date.now(),
    };
    if (toStore.frp) {
        toStore.frp = {
            ...toStore.frp,
            hasAuthToken: Boolean(toStore.frp.authToken && toStore.frp.authToken.length > 0),
        };
    }
    if (toStore.tailscale) {
        toStore.tailscale = {
            ...toStore.tailscale,
            hasAuthKey: Boolean(toStore.tailscale.authKey && toStore.tailscale.authKey.length > 0),
        };
    }
    if (toStore.cloudflared) {
        toStore.cloudflared = {
            ...toStore.cloudflared,
            hasTunnelToken: Boolean(toStore.cloudflared.tunnelToken && toStore.cloudflared.tunnelToken.length > 0),
        };
    }
    writeFileAtomic0600(profilePath, JSON.stringify(toStore, null, 2) + '\n');
    notifyHostNetworkEgressChanged();
    return toStore;
}

const hostNetworkEgressListeners = new Set<() => void>();

/** Subscribe to local host proxy / Clash egress updates so the daemon can re-probe immediately. */
export function onHostNetworkEgressChanged(listener: () => void): () => void {
    hostNetworkEgressListeners.add(listener);
    return () => {
        hostNetworkEgressListeners.delete(listener);
    };
}

function notifyHostNetworkEgressChanged(): void {
    for (const listener of hostNetworkEgressListeners) {
        try {
            listener();
        } catch {
            // Never break profile saves or egress RPCs.
        }
    }
}

export function buildFrpcToml(
    frp: HostNetworkFrpConfig,
    opts: { includeToken?: boolean; tokenPlaceholder?: string } = {},
): string {
    if (!frp.serverAddr || !isValidHostname(frp.serverAddr)) {
        throw new Error(`Invalid FRP serverAddr: ${String(frp.serverAddr)}`);
    }
    const serverPort = frp.serverPort ?? 7000;
    if (!isValidPort(serverPort)) {
        throw new Error(`Invalid FRP serverPort: ${String(serverPort)}`);
    }
    const localPort = frp.localPort ?? 4193;
    const remotePort = frp.remotePort ?? 14193;
    if (!isValidPort(localPort)) {
        throw new Error(`Invalid FRP localPort: ${String(localPort)}`);
    }
    if (!isValidPort(remotePort)) {
        throw new Error(`Invalid FRP remotePort: ${String(remotePort)}`);
    }
    const proxyName = frp.proxyName?.trim() || 'yulor-host';
    if (!isValidProxyName(proxyName)) {
        throw new Error(`Invalid FRP proxyName: ${proxyName}`);
    }
    const tlsEnable = frp.tlsEnable ?? true;
    const rawToken = opts.includeToken === false
        ? (opts.tokenPlaceholder ?? '<YOUR_FRP_AUTH_TOKEN>')
        : (frp.authToken || opts.tokenPlaceholder || '');
    if (rawToken && !isValidSecretValue(rawToken)) {
        throw new Error('Invalid FRP authToken');
    }

    const lines: string[] = [
        '# Generated by Yulor Host Network & Anti-Risk Environment',
        `serverAddr = ${JSON.stringify(frp.serverAddr)}`,
        `serverPort = ${serverPort}`,
        '',
    ];
    if (rawToken) {
        lines.push('[auth]');
        lines.push('method = "token"');
        lines.push(`token = ${JSON.stringify(rawToken)}`);
        lines.push('');
    }
    lines.push('[transport.tls]');
    lines.push(`enable = ${tlsEnable ? 'true' : 'false'}`);
    lines.push('');
    lines.push('[[proxies]]');
    lines.push(`name = ${JSON.stringify(proxyName)}`);
    lines.push('type = "tcp"');
    lines.push('localIP = "127.0.0.1"');
    lines.push(`localPort = ${localPort}`);
    lines.push(`remotePort = ${remotePort}`);
    lines.push('');
    return lines.join('\n');
}

export function writeHostFrpcConfig(frp: HostNetworkFrpConfig, lmcHomeDir?: string): string {
    const { frpcConfigPath } = getHostNetworkPaths(lmcHomeDir);
    const content = buildFrpcToml(frp, { includeToken: true });
    writeFileAtomic0600(frpcConfigPath, content);
    return frpcConfigPath;
}

export function resetHostNetworkProfile(lmcHomeDir?: string): void {
    const { profilePath, frpcConfigPath } = getHostNetworkPaths(lmcHomeDir);
    for (const filePath of [profilePath, frpcConfigPath]) {
        try {
            if (existsSync(filePath)) {
                unlinkSync(filePath);
            }
        } catch {
            // Best-effort cleanup.
        }
    }
}

export function resolveHostNetworkCliEnv(lmcHomeDir?: string): Record<string, string> {
    const profile = readHostNetworkProfile(lmcHomeDir);
    if (profile.injectCliEnv !== true) {
        return {};
    }

    const env: Record<string, string> = {};
    if (profile.timezone && isValidTimezone(profile.timezone)) {
        env.TZ = profile.timezone;
    }
    if (profile.locale && isValidLocale(profile.locale)) {
        env.LANG = profile.locale;
        env.LC_ALL = profile.locale;
    }
    if (profile.proxyUrl && isValidProxyUrl(profile.proxyUrl)) {
        env.HTTP_PROXY = profile.proxyUrl;
        env.HTTPS_PROXY = profile.proxyUrl;
        env.ALL_PROXY = profile.proxyUrl;
    }
    if (profile.noProxy && isValidNoProxy(profile.noProxy)) {
        env.NO_PROXY = profile.noProxy;
    }
    return env;
}

export function resolveHostNetworkBrowserOptions(lmcHomeDir?: string): HostNetworkBrowserOptions {
    const profile = readHostNetworkProfile(lmcHomeDir);
    const env: Record<string, string> = {};
    const extraArgs: string[] = [];

    if (profile.timezone && isValidTimezone(profile.timezone)) {
        env.TZ = profile.timezone;
    }
    if (profile.browserLang && isValidBrowserLang(profile.browserLang)) {
        extraArgs.push(`--lang=${profile.browserLang}`);
    }
    if (profile.disableWebRtcLeak) {
        extraArgs.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
    }
    if (profile.proxyUrl && isValidProxyUrl(profile.proxyUrl)) {
        extraArgs.push(`--proxy-server=${profile.proxyUrl}`);
        if (profile.noProxy && isValidNoProxy(profile.noProxy)) {
            extraArgs.push(`--proxy-bypass-list=${profile.noProxy}`);
        }
    }

    return {
        env,
        extraArgs,
        blockGeolocation: Boolean(profile.blockBrowserGeolocation),
    };
}

export function applyChromeProfileAntiRiskPreferences(profileDir: string, blockGeolocation: boolean): void {
    if (!blockGeolocation || !profileDir) return;
    try {
        const defaultDir = join(profileDir, 'Default');
        const prefsPath = join(defaultDir, 'Preferences');
        mkdirSync(defaultDir, { recursive: true, mode: 0o700 });

        let existing: Record<string, unknown> = {};
        if (existsSync(prefsPath)) {
            try {
                const parsed = JSON.parse(readFileSync(prefsPath, 'utf8'));
                if (isPlainRecord(parsed)) {
                    existing = parsed;
                }
            } catch {
                // Corrupt preferences file: avoid failing browser launch.
                return;
            }
        }

        const profileObj = isPlainRecord(existing.profile) ? { ...existing.profile } : {};
        const contentSettings = isPlainRecord(profileObj.default_content_setting_values)
            ? { ...profileObj.default_content_setting_values }
            : {};

        if (contentSettings.geolocation === 2) {
            return;
        }

        contentSettings.geolocation = 2;
        profileObj.default_content_setting_values = contentSettings;
        existing.profile = profileObj;

        writeFileAtomic0600(prefsPath, JSON.stringify(existing, null, 2) + '\n');
    } catch {
        // Never fail browser launch on preference write error.
    }
}

export function isRfc1918Ipv4(ip: string): boolean {
    const parts = ip.split('.');
    if (parts.length !== 4) return false;
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    if (nums[0] === 10) return true;
    if (nums[0] === 192 && nums[1] === 168) return true;
    if (nums[0] === 172 && nums[1] >= 16 && nums[1] <= 31) return true;
    return false;
}

export function isCnHighRiskDnsServer(ip: string): boolean {
    const normalized = ip.trim().toLowerCase();
    if (CN_HIGH_RISK_DNS_EXACT.has(normalized)) return true;
    return CN_HIGH_RISK_DNS_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function isCleanProxyOrGlobalDnsServer(ip: string): boolean {
    const normalized = ip.trim().toLowerCase();
    if (CLEAN_GLOBAL_OR_LOCAL_DNS_EXACT.has(normalized)) return true;
    if (normalized.startsWith('198.18.') || normalized.startsWith('198.19.')) return true;
    return false;
}

export function classifyDnsResolvers(servers: string[]): {
    leakRisk: 'low' | 'medium' | 'high';
    riskyServers: string[];
    cleanServers: string[];
    reason: string;
} {
    const deduped = Array.from(
        new Set(servers.map((s) => s.trim()).filter((s) => s.length > 0 && net.isIP(s) !== 0)),
    );

    if (deduped.length === 0) {
        return {
            leakRisk: 'medium',
            riskyServers: [],
            cleanServers: [],
            reason: '未检测到系统 DNS 解析器，建议确认网络接口 DNS 设置',
        };
    }

    const highRiskServers = deduped.filter(isCnHighRiskDnsServer);
    const cleanServers = deduped.filter(isCleanProxyOrGlobalDnsServer);
    const lanServers = deduped.filter((ip) => !isCnHighRiskDnsServer(ip) && !isCleanProxyOrGlobalDnsServer(ip) && isRfc1918Ipv4(ip));
    const unknownServers = deduped.filter(
        (ip) => !isCnHighRiskDnsServer(ip) && !isCleanProxyOrGlobalDnsServer(ip) && !isRfc1918Ipv4(ip),
    );

    if (highRiskServers.length > 0) {
        return {
            leakRisk: 'high',
            riskyServers: highRiskServers,
            cleanServers,
            reason: `检测到中国大陆公共/运营商 DNS（${highRiskServers.join(', ')}），存在明显 DNS 泄露风险`,
        };
    }

    if (cleanServers.length > 0) {
        return {
            leakRisk: 'low',
            riskyServers: [],
            cleanServers,
            reason: `已使用干净代理/Fake-IP 或全球加密 DNS（${cleanServers.join(', ')}）`,
        };
    }

    if (lanServers.length > 0) {
        return {
            leakRisk: 'medium',
            riskyServers: lanServers,
            cleanServers: [],
            reason: `仅检测到局域网路由器 DNS（${lanServers.join(', ')}），缺少本机 Fake-IP/代理 DNS 或 1.1.1.1/8.8.8.8`,
        };
    }

    return {
        leakRisk: 'medium',
        riskyServers: unknownServers,
        cleanServers: [],
        reason: `检测到未归类的外部 DNS（${unknownServers.join(', ')}），建议切换至代理本机 DNS 或 1.1.1.1/8.8.8.8`,
    };
}

export function isPublicGlobalIpv6(address: string): boolean {
    const stripped = address.trim().toLowerCase().split('%')[0];
    if (!stripped || net.isIPv6(stripped) === false) return false;
    if (stripped === '::1' || stripped === '::') return false;
    if (/^fe[89ab][0-9a-f]:/.test(stripped)) return false; // Link-local fe80::/10
    if (/^f[cd][0-9a-f]{2}:/.test(stripped)) return false; // ULA fc00::/7
    if (/^ff[0-9a-f]{2}:/.test(stripped)) return false; // Multicast ff00::/8
    if (/^2001:0?db8:/.test(stripped)) return false; // Documentation 2001:db8::/32
    if (stripped.startsWith('::ffff:')) {
        const mappedV4 = stripped.slice('::ffff:'.length);
        if (mappedV4.startsWith('127.') || isRfc1918Ipv4(mappedV4)) return false;
    }
    return true;
}

export function detectGlobalIpv6Addresses(
    ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string[] {
    const found = new Set<string>();
    for (const entries of Object.values(ifaces)) {
        if (!entries) continue;
        for (const info of entries) {
            if (!info || info.internal) continue;
            const fam = String(info.family);
            if (fam !== 'IPv6' && fam !== '6') continue;
            if (isPublicGlobalIpv6(info.address)) {
                found.add(info.address.split('%')[0]);
            }
        }
    }
    return Array.from(found);
}

function defaultExecCommand(cmd: string, args: string[], timeoutMs = DEFAULT_PROBE_TIMEOUT_MS): Promise<CommandResult> {
    return new Promise((resolveCmd) => {
        execFile(
            cmd,
            args,
            {
                timeout: timeoutMs,
                maxBuffer: 1024 * 1024,
                windowsHide: true,
                encoding: 'utf8',
            },
            (error, stdout, stderr) => {
                if (!error) {
                    resolveCmd({
                        ok: true,
                        stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
                        stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
                        exitCode: 0,
                        timedOut: false,
                    });
                    return;
                }
                const errObj = error as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
                resolveCmd({
                    ok: false,
                    stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
                    stderr: typeof stderr === 'string' ? stderr : (errObj.message || ''),
                    exitCode: typeof errObj.code === 'number' ? errObj.code : null,
                    timedOut: Boolean(errObj.killed),
                });
            },
        );
    });
}

async function defaultProbeCentre(serverUrl: string, timeoutMs: number): Promise<CentreProbeResult> {
    const base = serverUrl.replace(/\/+$/, '');
    const healthUrl = `${base}/health`;
    const started = Date.now();
    try {
        const res = await axios.get(healthUrl, {
            timeout: timeoutMs,
            validateStatus: () => true,
            httpAgent: new http.Agent({ keepAlive: false }),
            httpsAgent: new https.Agent({ keepAlive: false }),
        });
        const latencyMs = Math.max(0, Date.now() - started);
        const reachable = res.status >= 200 && res.status < 400;
        return {
            url: healthUrl,
            reachable,
            statusCode: res.status,
            latencyMs,
            ...(reachable ? {} : { error: `HTTP ${res.status}` }),
        };
    } catch (err) {
        const latencyMs = Math.max(0, Date.now() - started);
        return {
            url: healthUrl,
            reachable: false,
            latencyMs,
            error: err instanceof Error ? err.message : String(err),
        };
    }
}

function parseGeoIpPayload(source: 'ipwho.is' | 'ipapi.co', data: unknown): EgressGeoInfo | null {
    if (!isPlainRecord(data)) return null;
    if (source === 'ipwho.is') {
        if (data.success === false || typeof data.ip !== 'string' || !data.ip) return null;
        const tzField = data.timezone;
        const tz = isPlainRecord(tzField) && typeof tzField.id === 'string'
            ? tzField.id
            : (typeof tzField === 'string' ? tzField : undefined);
        const conn = isPlainRecord(data.connection) ? data.connection : undefined;
        return {
            ip: data.ip,
            country: typeof data.country === 'string' ? data.country : undefined,
            countryCode: typeof data.country_code === 'string' ? data.country_code.toUpperCase() : undefined,
            region: typeof data.region === 'string' ? data.region : undefined,
            city: typeof data.city === 'string' ? data.city : undefined,
            timezone: tz,
            isp: conn && typeof conn.isp === 'string' ? conn.isp : undefined,
            org: conn && typeof conn.org === 'string' ? conn.org : undefined,
            asn: conn && (typeof conn.asn === 'number' || typeof conn.asn === 'string') ? String(conn.asn) : undefined,
            source,
        };
    }

    if (data.error || typeof data.ip !== 'string' || !data.ip) return null;
    return {
        ip: data.ip,
        country: typeof data.country_name === 'string' ? data.country_name : undefined,
        countryCode: typeof data.country_code === 'string' ? data.country_code.toUpperCase() : undefined,
        region: typeof data.region === 'string' ? data.region : undefined,
        city: typeof data.city === 'string' ? data.city : undefined,
        timezone: typeof data.timezone === 'string' ? data.timezone : undefined,
        org: typeof data.org === 'string' ? data.org : undefined,
        asn: typeof data.asn === 'string' ? data.asn : undefined,
        source,
    };
}

function getEffectiveProxyFromEnv(env: NodeJS.ProcessEnv): string {
    const raw =
        env.HTTPS_PROXY ||
        env.https_proxy ||
        env.ALL_PROXY ||
        env.all_proxy ||
        env.HTTP_PROXY ||
        env.http_proxy ||
        '';
    const trimmed = raw.trim();
    return isValidProxyUrl(trimmed) ? trimmed : '';
}

async function fetchJsonWithProxyFallback(
    url: string,
    timeoutMs: number,
    proxyUrl: string,
    execCommand: (cmd: string, args: string[], timeoutMs?: number) => Promise<CommandResult>,
): Promise<unknown> {
    if (proxyUrl && (proxyUrl.startsWith('socks5://') || proxyUrl.startsWith('socks5h://'))) {
        const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
        const curlRes = await execCommand(
            'curl',
            ['-4', '-fsSL', '--max-time', String(secs), '--proxy', proxyUrl, url],
            timeoutMs + 500,
        );
        if (!curlRes.ok || !curlRes.stdout.trim()) {
            throw new Error(curlRes.stderr.trim() || 'curl SOCKS5 probe failed');
        }
        return JSON.parse(curlRes.stdout);
    }

    let axiosProxy:
        | { protocol: string; host: string; port: number; auth?: { username: string; password: string } }
        | false
        | undefined;
    if (proxyUrl) {
        const parsed = new URL(proxyUrl);
        axiosProxy = {
            protocol: parsed.protocol.replace(/:$/, ''),
            host: parsed.hostname,
            port: parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80,
            ...(parsed.username || parsed.password
                ? {
                    auth: {
                        username: decodeURIComponent(parsed.username),
                        password: decodeURIComponent(parsed.password),
                    },
                }
                : {}),
        };
    }

    const res = await axios.get(url, {
        timeout: timeoutMs,
        headers: {
            Accept: 'application/json',
            'User-Agent': 'yulor-host-env/1.0',
        },
        ...(axiosProxy !== undefined ? { proxy: axiosProxy } : {}),
        httpAgent: new http.Agent({ keepAlive: false }),
        httpsAgent: new https.Agent({ keepAlive: false }),
    });
    return res.data;
}

async function defaultProbeEgress(
    timeoutMs: number,
    env: NodeJS.ProcessEnv,
    execCommand: (cmd: string, args: string[], timeoutMs?: number) => Promise<CommandResult>,
): Promise<EgressGeoInfo> {
    const proxyUrl = getEffectiveProxyFromEnv(env);
    const endpoints: Array<{ source: 'ipwho.is' | 'ipapi.co'; url: string }> = [
        { source: 'ipwho.is', url: 'https://ipwho.is/' },
        { source: 'ipapi.co', url: 'https://ipapi.co/json/' },
    ];
    let lastError = 'GeoIP probe failed';

    for (const ep of endpoints) {
        try {
            const payload = await fetchJsonWithProxyFallback(ep.url, timeoutMs, proxyUrl, execCommand);
            const parsed = parseGeoIpPayload(ep.source, payload);
            if (parsed) return parsed;
            lastError = `${ep.source}: invalid response`;
        } catch (err) {
            lastError = `${ep.source}: ${err instanceof Error ? err.message : String(err)}`;
        }
    }

    return { probeError: lastError };
}

async function detectCommandPath(
    name: string,
    platform: NodeJS.Platform,
    execCommand: (cmd: string, args: string[], timeoutMs?: number) => Promise<CommandResult>,
    timeoutMs: number,
): Promise<string | null> {
    const locator = platform === 'win32' ? 'where' : 'which';
    const res = await execCommand(locator, [name], timeoutMs);
    if (!res.ok) return null;
    const firstLine = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean);
    return firstLine || null;
}

async function detectProcessRunning(
    processName: string,
    platform: NodeJS.Platform,
    execCommand: (cmd: string, args: string[], timeoutMs?: number) => Promise<CommandResult>,
    timeoutMs: number,
): Promise<boolean> {
    if (platform === 'win32') {
        const res = await execCommand(
            'powershell',
            ['-NoProfile', '-Command', `(Get-Process -Name '${processName}' -ErrorAction SilentlyContinue).Id`],
            timeoutMs,
        );
        return res.ok && /\d+/.test(res.stdout);
    }
    const res = await execCommand('pgrep', ['-x', processName], timeoutMs);
    return res.ok && /\d+/.test(res.stdout);
}

function parseZoneinfoFromLink(target: string | null): string | null {
    if (!target) return null;
    const idx = target.indexOf('zoneinfo/');
    if (idx === -1) return null;
    const tz = target.slice(idx + 'zoneinfo/'.length).trim();
    return tz && isValidTimezone(tz) ? tz : null;
}

function parseAppleLanguages(stdout: string): string[] {
    const matches = stdout.match(/"([^"]+)"/g);
    if (matches && matches.length > 0) {
        return matches.map((m) => m.slice(1, -1).trim()).filter(Boolean);
    }
    return stdout
        .replace(/[()]/g, '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
}

function parseScutilDns(stdout: string): string[] {
    const servers: string[] = [];
    const seen = new Set<string>();
    for (const line of stdout.split(/\r?\n/)) {
        const match = line.match(/^\s*nameserver\[\d+\]\s*:\s*([0-9a-fA-F:.]+)/);
        if (match && net.isIP(match[1]) !== 0 && !seen.has(match[1])) {
            seen.add(match[1]);
            servers.push(match[1]);
        }
    }
    return servers;
}

function parseResolvConf(content: string | null): string[] {
    if (!content) return [];
    const servers: string[] = [];
    const seen = new Set<string>();
    for (const line of content.split(/\r?\n/)) {
        const stripped = line.replace(/#.*$/, '').trim();
        const match = stripped.match(/^nameserver\s+([0-9a-fA-F:.]+)/);
        if (match && net.isIP(match[1]) !== 0 && !seen.has(match[1])) {
            seen.add(match[1]);
            servers.push(match[1]);
        }
    }
    return servers;
}

function extractLangPrefix(localeOrLang: string | null | undefined): string {
    if (!localeOrLang) return '';
    const match = localeOrLang.trim().match(/^([A-Za-z]{2,3})/);
    return match ? match[1].toLowerCase() : '';
}

export async function auditHostNetworkEnv(opts: {
    lmcHomeDir?: string;
    profile?: HostNetworkProfile;
    deps?: AuditDeps;
    timeoutMs?: number;
} = {}): Promise<HostNetworkAuditResult> {
    const deps = opts.deps ?? {};
    const timeoutMs = opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const platform = deps.platform ?? process.platform;
    const hostname = deps.hostname ?? os.hostname();
    const serverUrl = deps.serverUrl ?? configuration.serverUrl;
    const lmcHomeDir = opts.lmcHomeDir ?? deps.lmcHomeDir ?? configuration.lmcHomeDir;
    const env = deps.env ?? process.env;
    const now = deps.now ?? Date.now;
    const execCommand = deps.execCommand ?? defaultExecCommand;
    const readTextFile =
        deps.readTextFile ??
        ((filePath: string) => {
            try {
                return readFileSync(filePath, 'utf8');
            } catch {
                return null;
            }
        });
    const readLink =
        deps.readLink ??
        ((filePath: string) => {
            try {
                return readlinkSync(filePath);
            } catch {
                return null;
            }
        });
    const fileExists = deps.fileExists ?? ((filePath: string) => existsSync(filePath));
    const networkInterfaces = deps.networkInterfaces ?? (() => os.networkInterfaces());
    const intlTimeZone =
        deps.intlTimeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    const probeCentre = deps.probeCentre ?? defaultProbeCentre;
    const probeEgress =
        deps.probeEgress ??
        ((tMs: number, e: NodeJS.ProcessEnv) => defaultProbeEgress(tMs, e, execCommand));

    const profile = opts.profile ?? readHostNetworkProfile(lmcHomeDir);
    const { frpcConfigPath } = getHostNetworkPaths(lmcHomeDir);

    const egressEnv: NodeJS.ProcessEnv =
        profile.proxyUrl && isValidProxyUrl(profile.proxyUrl) && !getEffectiveProxyFromEnv(env)
            ? { ...env, HTTPS_PROXY: profile.proxyUrl, HTTP_PROXY: profile.proxyUrl, ALL_PROXY: profile.proxyUrl }
            : env;

    const [centre, egress, tunnel, timezoneInfo, localeInfo, locationInfo, dnsServers] = await Promise.all([
        // 1. Centre reachability
        probeCentre(serverUrl, timeoutMs),

        // 2. Egress GeoIP
        probeEgress(timeoutMs, egressEnv),

        // 3. Tunnel detection (Tailscale, FRP, Cloudflared)
        (async (): Promise<HostTunnelAudit> => {
            const [tsBinFound, frpcBin, frpcRunning, cfBin, cfRunning] = await Promise.all([
                detectCommandPath('tailscale', platform, execCommand, timeoutMs),
                detectCommandPath('frpc', platform, execCommand, timeoutMs),
                detectProcessRunning('frpc', platform, execCommand, timeoutMs),
                detectCommandPath('cloudflared', platform, execCommand, timeoutMs),
                detectProcessRunning('cloudflared', platform, execCommand, timeoutMs),
            ]);

            const macTsApp = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
            const tsBin = tsBinFound || (platform === 'darwin' && fileExists(macTsApp) ? macTsApp : null);
            const tailscaleAudit: HostTunnelAudit['tailscale'] = {
                installed: Boolean(tsBin),
                running: false,
            };

            if (tsBin) {
                const statusRes = await execCommand(tsBin, ['status', '--json'], timeoutMs);
                if (statusRes.ok && statusRes.stdout.trim()) {
                    try {
                        const parsed = JSON.parse(statusRes.stdout);
                        if (isPlainRecord(parsed)) {
                            tailscaleAudit.running = parsed.BackendState === 'Running';
                            const selfObj = isPlainRecord(parsed.Self) ? parsed.Self : undefined;
                            const ips = Array.isArray(parsed.TailscaleIPs)
                                ? parsed.TailscaleIPs
                                : (selfObj && Array.isArray(selfObj.TailscaleIPs) ? selfObj.TailscaleIPs : []);
                            const firstIp = ips.find((x): x is string => typeof x === 'string' && x.length > 0);
                            if (firstIp) tailscaleAudit.ip = firstIp;

                            const currentTailnet = isPlainRecord(parsed.CurrentTailnet) ? parsed.CurrentTailnet : undefined;
                            if (currentTailnet && typeof currentTailnet.Name === 'string' && currentTailnet.Name) {
                                tailscaleAudit.tailnet = currentTailnet.Name;
                            } else if (typeof parsed.MagicDNSSuffix === 'string' && parsed.MagicDNSSuffix) {
                                tailscaleAudit.tailnet = parsed.MagicDNSSuffix;
                            }

                            const exitStatus = isPlainRecord(parsed.ExitNodeStatus) ? parsed.ExitNodeStatus : undefined;
                            if (exitStatus && typeof exitStatus.ID === 'string' && exitStatus.ID) {
                                tailscaleAudit.exitNode = exitStatus.ID;
                            } else if (exitStatus && Array.isArray(exitStatus.TailscaleIPs) && typeof exitStatus.TailscaleIPs[0] === 'string') {
                                tailscaleAudit.exitNode = exitStatus.TailscaleIPs[0];
                            }
                        }
                    } catch {
                        // Non-JSON tailscale status output.
                    }
                }
            }

            const frpAudit: HostTunnelAudit['frp'] = {
                installed: Boolean(frpcBin),
                running: frpcRunning,
                configExists: fileExists(frpcConfigPath),
                configPath: frpcConfigPath,
            };

            const cloudflaredAudit: HostTunnelAudit['cloudflared'] = {
                installed: Boolean(cfBin),
                running: cfRunning,
            };

            let activeProvider: HostTunnelProvider = 'none';
            if (profile.tunnelProvider === 'tailscale' && tailscaleAudit.running) {
                activeProvider = 'tailscale';
            } else if (profile.tunnelProvider === 'frp' && frpAudit.running) {
                activeProvider = 'frp';
            } else if (profile.tunnelProvider === 'cloudflared' && cloudflaredAudit.running) {
                activeProvider = 'cloudflared';
            } else if (tailscaleAudit.running) {
                activeProvider = 'tailscale';
            } else if (frpAudit.running) {
                activeProvider = 'frp';
            } else if (cloudflaredAudit.running) {
                activeProvider = 'cloudflared';
            }

            return {
                activeProvider,
                configuredProvider: profile.tunnelProvider,
                tailscale: tailscaleAudit,
                frp: frpAudit,
                cloudflared: cloudflaredAudit,
            };
        })(),

        // 4. OS Timezone
        (async (): Promise<{ osTimezone: string | null; processTimezone: string; windowsTimezone?: string | null }> => {
            const processTimezone = intlTimeZone();
            if (platform === 'darwin') {
                const fromLink = parseZoneinfoFromLink(readLink('/etc/localtime'));
                if (fromLink) return { osTimezone: fromLink, processTimezone };
                const res = await execCommand('systemsetup', ['-gettimezone'], timeoutMs);
                const match = res.stdout.match(/Time Zone:\s*([A-Za-z0-9_/+.-]+)/i);
                if (match && isValidTimezone(match[1])) {
                    return { osTimezone: match[1], processTimezone };
                }
                return { osTimezone: processTimezone || null, processTimezone };
            }

            if (platform === 'linux') {
                const etcTz = readTextFile('/etc/timezone')?.trim();
                if (etcTz && isValidTimezone(etcTz)) {
                    return { osTimezone: etcTz, processTimezone };
                }
                const fromLink = parseZoneinfoFromLink(readLink('/etc/localtime'));
                if (fromLink) return { osTimezone: fromLink, processTimezone };
                const res = await execCommand('timedatectl', ['show', '-p', 'Timezone', '--value'], timeoutMs);
                const fromCtl = res.stdout.trim();
                if (res.ok && fromCtl && isValidTimezone(fromCtl)) {
                    return { osTimezone: fromCtl, processTimezone };
                }
                return { osTimezone: processTimezone || null, processTimezone };
            }

            // Windows
            const winRes = await execCommand('tzutil', ['/g'], timeoutMs);
            const winTz = winRes.ok ? winRes.stdout.trim() : null;
            const mapped = winTz ? windowsToIanaTimezone(winTz) : null;
            return {
                osTimezone: mapped || processTimezone || null,
                processTimezone,
                windowsTimezone: winTz,
            };
        })(),

        // 5. OS Locale
        (async (): Promise<{ osLocale: string | null; langEnv: string | null; appleLanguages?: string[] }> => {
            const langEnv = (env.LC_ALL || env.LANG || '').trim() || null;
            if (platform === 'darwin') {
                const res = await execCommand('defaults', ['read', 'NSGlobalDomain', 'AppleLanguages'], timeoutMs);
                const langs = res.ok ? parseAppleLanguages(res.stdout) : [];
                return {
                    osLocale: langs[0] || langEnv,
                    langEnv,
                    appleLanguages: langs,
                };
            }
            if (platform === 'win32') {
                const res = await execCommand('powershell', ['-NoProfile', '-Command', '(Get-Culture).Name'], timeoutMs);
                const culture = res.ok ? res.stdout.trim() : '';
                return {
                    osLocale: culture || langEnv,
                    langEnv,
                };
            }
            let fileLocale: string | null = null;
            const confText = readTextFile('/etc/locale.conf') ?? readTextFile('/etc/default/locale');
            if (confText) {
                const m = confText.match(/^(?:LC_ALL|LANG)=["']?([^"'\r\n]+)["']?/m);
                if (m) fileLocale = m[1].trim();
            }
            return {
                osLocale: langEnv || fileLocale,
                langEnv,
            };
        })(),

        // 6. Location services
        (async (): Promise<{ status: 'disabled' | 'enabled' | 'unknown'; detail?: string }> => {
            if (platform === 'darwin') {
                const res = await execCommand(
                    'defaults',
                    ['read', '/var/db/locationd/Library/Preferences/ByHost/com.apple.locationd', 'LocationServicesEnabled'],
                    timeoutMs,
                );
                if (res.ok) {
                    const val = res.stdout.trim();
                    if (val === '0') return { status: 'disabled', detail: 'macOS locationd 已关闭' };
                    if (val === '1') return { status: 'enabled', detail: 'macOS locationd 定位服务已开启' };
                }
                return {
                    status: 'unknown',
                    detail: '无权限读取 locationd 配置（需 root 或在系统设置中手动确认定位已关闭）',
                };
            }

            if (platform === 'linux') {
                const res = await execCommand('systemctl', ['is-active', 'geoclue.service'], timeoutMs);
                const out = res.stdout.trim().toLowerCase();
                const err = res.stderr.trim().toLowerCase();
                if (out === 'active') {
                    return { status: 'enabled', detail: 'geoclue.service 正在运行' };
                }
                if (
                    out === 'inactive' ||
                    out === 'failed' ||
                    out === 'dead' ||
                    out === 'deactivating' ||
                    out === 'unknown' ||
                    err.includes('could not be found') ||
                    err.includes('not-found')
                ) {
                    return { status: 'disabled', detail: 'geoclue.service 未运行或未安装' };
                }
                return { status: 'unknown', detail: '无法查询 geoclue.service 状态' };
            }

            // Windows
            const res = await execCommand(
                'powershell',
                [
                    '-NoProfile',
                    '-Command',
                    "$v=(Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location' -Name Value -ErrorAction SilentlyContinue).Value; $s=(Get-Service lfsvc -ErrorAction SilentlyContinue).Status; Write-Output \"$v|$s\"",
                ],
                timeoutMs,
            );
            if (res.ok && res.stdout.includes('|')) {
                const [consentRaw, svcRaw] = res.stdout.trim().split('|');
                const consent = (consentRaw || '').trim().toLowerCase();
                const svc = (svcRaw || '').trim().toLowerCase();
                if (consent === 'deny' && svc !== 'running') {
                    return { status: 'disabled', detail: 'Windows ConsentStore=Deny 且 lfsvc 未运行' };
                }
                if (consent === 'allow' || svc === 'running') {
                    return { status: 'enabled', detail: `Windows 定位服务活跃（Consent=${consentRaw || 'unknown'}, lfsvc=${svcRaw || 'unknown'}）` };
                }
            }
            return { status: 'unknown', detail: '无法读取 Windows 定位服务状态' };
        })(),

        // 7. DNS resolvers
        (async (): Promise<string[]> => {
            if (platform === 'darwin') {
                const res = await execCommand('scutil', ['--dns'], timeoutMs);
                return res.ok ? parseScutilDns(res.stdout) : [];
            }
            if (platform === 'linux') {
                return parseResolvConf(readTextFile('/etc/resolv.conf'));
            }
            const res = await execCommand(
                'powershell',
                [
                    '-NoProfile',
                    '-Command',
                    "(Get-DnsClientServerAddress -AddressFamily IPv4,IPv6 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ServerAddresses) -join \"`n\"",
                ],
                timeoutMs,
            );
            if (!res.ok) return [];
            return Array.from(
                new Set(
                    res.stdout
                        .split(/\r?\n/)
                        .map((s) => s.trim())
                        .filter((s) => net.isIP(s) !== 0),
                ),
            );
        })(),
    ]);

    // Timezone comparison
    const canonicalOsTz = timezoneInfo.osTimezone ? canonicalizeIanaTimezone(timezoneInfo.osTimezone) : null;
    const canonicalEgressTz = egress.timezone ? canonicalizeIanaTimezone(egress.timezone) : null;
    const timezoneMatchesEgress =
        canonicalOsTz && canonicalEgressTz ? canonicalOsTz === canonicalEgressTz : null;

    // DNS classification
    const dnsClassified = classifyDnsResolvers(dnsServers);

    // IPv6 leak detection
    const globalIpv6Addresses = detectGlobalIpv6Addresses(networkInterfaces());
    const proxyExpected = Boolean(
        profile.proxyUrl || getEffectiveProxyFromEnv(env),
    );
    const ipv6Leak = globalIpv6Addresses.length > 0 && (profile.disableIpv6 || proxyExpected);

    // Browser anti-risk state
    const browserState = {
        blockGeolocation: Boolean(profile.blockBrowserGeolocation),
        disableWebRtcLeak: Boolean(profile.disableWebRtcLeak),
        browserLang: profile.browserLang,
        timezone: profile.timezone,
        proxyConfigured: Boolean(profile.proxyUrl),
    };

    // Build 9 HostNetworkCheckItem checks
    const checks: HostNetworkCheckItem[] = [];

    // 1. centre
    checks.push({
        id: 'centre',
        label: 'Yulor 中心连通性',
        status: centre.reachable ? 'pass' : 'fail',
        value: centre.reachable
            ? `${centre.statusCode ?? 200} (${centre.latencyMs ?? 0}ms)`
            : (centre.error || '不可达'),
        detail: centre.reachable
            ? `已连通 ${centre.url}，延迟 ${centre.latencyMs ?? 0}ms`
            : `无法访问 ${centre.url}：${centre.error || '连接失败'}`,
        ...(centre.reachable ? {} : { recommendation: '检查 Yulor 中心服务地址、网络代理或配置 FRP/Tailscale/Cloudflared 隧道' }),
    });

    // 2. tunnel
    let tunnelStatus: HostNetworkCheckStatus = 'pass';
    let tunnelValue = '直连模式';
    let tunnelDetail = '未启用内网穿透，宿主机直连中心';
    let tunnelRec: string | undefined;
    if (profile.tunnelProvider !== 'none') {
        const provider = profile.tunnelProvider;
        const isRunning =
            provider === 'tailscale'
                ? tunnel.tailscale.running
                : provider === 'frp'
                    ? tunnel.frp.running
                    : tunnel.cloudflared.running;
        const isInstalled =
            provider === 'tailscale'
                ? tunnel.tailscale.installed
                : provider === 'frp'
                    ? tunnel.frp.installed || tunnel.frp.configExists
                    : tunnel.cloudflared.installed;
        if (isRunning) {
            tunnelStatus = 'pass';
            tunnelValue = `${provider} 运行中`;
            tunnelDetail = provider === 'tailscale' && tunnel.tailscale.ip
                ? `Tailscale 已上线（${tunnel.tailscale.ip}${tunnel.tailscale.tailnet ? ` · ${tunnel.tailscale.tailnet}` : ''}）`
                : `${provider} 隧道进程在线`;
        } else if (isInstalled) {
            tunnelStatus = 'warn';
            tunnelValue = `${provider} 未启动`;
            tunnelDetail = `已检测到 ${provider} 安装或配置，但当前进程未运行`;
            tunnelRec = `运行一键环境脚本启动并常驻 ${provider} 隧道服务`;
        } else {
            tunnelStatus = 'fail';
            tunnelValue = `${provider} 未安装`;
            tunnelDetail = `已配置隧道方案 ${provider}，但本机未安装对应客户端`;
            tunnelRec = `执行一键环境脚本安装并注册 ${provider} 服务`;
        }
    } else if (tunnel.activeProvider !== 'none') {
        tunnelStatus = 'pass';
        tunnelValue = `${tunnel.activeProvider} 运行中`;
        tunnelDetail = `检测到 ${tunnel.activeProvider} 隧道在线`;
    } else if (!centre.reachable) {
        tunnelStatus = 'warn';
        tunnelValue = '未配置隧道';
        tunnelDetail = '中心直连不可达且未检测到活跃穿透隧道';
        tunnelRec = '建议启用 FRP、Tailscale 或 Cloudflare Tunnel 以确保稳定回连';
    }
    checks.push({
        id: 'tunnel',
        label: '内网穿透隧道',
        status: tunnelStatus,
        value: tunnelValue,
        detail: tunnelDetail,
        ...(tunnelRec ? { recommendation: tunnelRec } : {}),
    });

    // 3. egress
    let egressStatus: HostNetworkCheckStatus = 'pass';
    let egressValue = egress.ip ? `${egress.ip} (${egress.countryCode || '??'})` : '探测失败';
    let egressDetail = egress.ip
        ? `出口 ${egress.ip} · ${[egress.country, egress.region, egress.city].filter(Boolean).join(' / ') || '未知地区'}${egress.org || egress.isp ? ` · ${egress.org || egress.isp}` : ''}`
        : `无法获取公网出口信息：${egress.probeError || '离线或超时'}`;
    let egressRec: string | undefined;
    if (!egress.ip || egress.probeError) {
        egressStatus = 'warn';
        egressRec = '检查外网连通性或代理地址（支持 http/https/socks5）';
    } else if (egress.countryCode === 'CN') {
        egressStatus = 'warn';
        egressRec = '当前出口为中国大陆 IP，访问海外 AI 服务可能受限或触发风控，建议切换海外纯净出口';
    } else if (profile.regionPreset !== 'auto' && profile.regionPreset !== 'custom') {
        const expectedCountry = REGION_PRESETS[profile.regionPreset].countryCode;
        if (egress.countryCode && egress.countryCode !== expectedCountry) {
            egressStatus = 'warn';
            egressDetail += `（目标预设区域为 ${expectedCountry}）`;
            egressRec = `出口国家 ${egress.countryCode} 与目标预设 ${profile.regionPreset} (${expectedCountry}) 不一致，请切换出口节点或调整区域预设`;
        }
    }
    checks.push({
        id: 'egress',
        label: '出口 IP 与地理归属',
        status: egressStatus,
        value: egressValue,
        detail: egressDetail,
        ...(egressRec ? { recommendation: egressRec } : {}),
    });

    // 4. timezone
    let tzStatus: HostNetworkCheckStatus = 'pass';
    let tzValue = timezoneInfo.osTimezone || timezoneInfo.processTimezone || 'unknown';
    let tzDetail = `系统时区 ${tzValue}`;
    let tzRec: string | undefined;
    if (timezoneMatchesEgress === false) {
        tzStatus = 'fail';
        tzDetail = `系统时区（${canonicalOsTz}）与出口 IP 时区（${canonicalEgressTz}）不一致，容易触发环境异常风控`;
        tzRec = `将宿主机时区对齐为 ${canonicalEgressTz} 并开启 CLI TZ 注入`;
    } else if (profile.timezone && canonicalOsTz && canonicalOsTz !== canonicalizeIanaTimezone(profile.timezone)) {
        tzStatus = 'warn';
        tzDetail = `系统时区（${canonicalOsTz}）与目标配置时区（${profile.timezone}）不一致`;
        tzRec = `执行一键脚本将系统时区设为 ${profile.timezone}`;
    } else if (timezoneMatchesEgress === true) {
        tzStatus = 'pass';
        tzDetail = `系统时区（${canonicalOsTz}）与出口 IP 时区完全一致`;
    } else {
        tzStatus = 'pass';
        tzDetail = `系统时区为 ${tzValue}（未能获取出口时区以交叉比对）`;
    }
    checks.push({
        id: 'timezone',
        label: '系统时区对齐',
        status: tzStatus,
        value: tzValue,
        detail: tzDetail,
        ...(tzRec ? { recommendation: tzRec } : {}),
    });

    // 5. locale
    let localeStatus: HostNetworkCheckStatus = 'pass';
    const currentLocale = localeInfo.osLocale || localeInfo.langEnv || 'unknown';
    let localeDetail = `当前系统语言 ${currentLocale}`;
    let localeRec: string | undefined;
    const currentLangPrefix = extractLangPrefix(currentLocale);
    const targetLangPrefix = extractLangPrefix(profile.browserLang || profile.locale);
    if (!localeInfo.osLocale && !localeInfo.langEnv) {
        localeStatus = 'warn';
        localeDetail = '未检测到系统语言或 LANG 环境变量';
        localeRec = '配置 en_US.UTF-8 并在会话环境中注入 LANG/LC_ALL';
    } else if (targetLangPrefix && currentLangPrefix && currentLangPrefix !== targetLangPrefix) {
        localeStatus = 'warn';
        localeDetail = `当前系统语言（${currentLocale}）与目标语言（${profile.browserLang || profile.locale}）不一致`;
        localeRec = `执行一键脚本将系统语言/Locale 对齐为 ${profile.locale || profile.browserLang}`;
    } else if (egress.countryCode && egress.countryCode !== 'CN' && currentLangPrefix === 'zh') {
        localeStatus = 'warn';
        localeDetail = `海外出口（${egress.countryCode}）下系统仍为中文语言（${currentLocale}）`;
        localeRec = '建议将宿主机与浏览器语言调整为 en-US / en_US.UTF-8 以降低指纹差异';
    }
    checks.push({
        id: 'locale',
        label: '系统语言与 Locale',
        status: localeStatus,
        value: currentLocale,
        detail: localeDetail,
        ...(localeRec ? { recommendation: localeRec } : {}),
    });

    // 6. location
    let locStatus: HostNetworkCheckStatus = 'pass';
    let locValue = locationInfo.status === 'disabled' ? '已关闭' : locationInfo.status === 'enabled' ? '已开启' : '未确认';
    let locRec: string | undefined;
    if (locationInfo.status === 'disabled') {
        locStatus = 'pass';
    } else if (locationInfo.status === 'enabled') {
        locStatus = profile.disableLocationServices ? 'fail' : 'warn';
        locRec = '运行一键加固脚本禁用系统定位服务，防止 Wi-Fi/基站地理坐标暴露真实物理位置';
    } else {
        locStatus = 'warn';
        locRec = platform === 'darwin'
            ? 'macOS 需管理员权限读取 locationd，请运行一键脚本或在「系统设置 -> 隐私与安全性 -> 定位服务」中关闭'
            : '请确认系统定位服务已禁用';
    }
    checks.push({
        id: 'location',
        label: '系统定位服务隔离',
        status: locStatus,
        value: locValue,
        detail: locationInfo.detail || locValue,
        ...(locRec ? { recommendation: locRec } : {}),
    });

    // 7. dns
    const dnsStatus: HostNetworkCheckStatus =
        dnsClassified.leakRisk === 'high' ? 'fail' : dnsClassified.leakRisk === 'medium' ? 'warn' : 'pass';
    checks.push({
        id: 'dns',
        label: 'DNS 防泄露状态',
        status: dnsStatus,
        value: dnsServers.length > 0 ? dnsServers.slice(0, 3).join(', ') : '未检测到',
        detail: dnsClassified.reason,
        ...(dnsStatus !== 'pass'
            ? { recommendation: '使用代理本机 Fake-IP DNS（127.0.0.1 / 198.18.x）或全球加密 DNS（1.1.1.1 / 8.8.8.8）并清除大陆运营商 DNS' }
            : {}),
    });

    // 8. ipv6
    const ipv6Status: HostNetworkCheckStatus = ipv6Leak ? 'fail' : 'pass';
    checks.push({
        id: 'ipv6',
        label: 'IPv6 旁路泄露防护',
        status: ipv6Status,
        value: globalIpv6Addresses.length > 0 ? `${globalIpv6Addresses.length} 个公网 IPv6` : '无公网 IPv6',
        detail: ipv6Leak
            ? `检测到活跃公网 IPv6 地址（${globalIpv6Addresses.slice(0, 2).join(', ')}），在 IPv4 代理或防泄露模式下存在直连旁路风险`
            : globalIpv6Addresses.length > 0
                ? `检测到公网 IPv6（${globalIpv6Addresses.slice(0, 2).join(', ')}），当前策略允许 IPv6`
                : '未检测到全局公网 IPv6 地址，无 IPv6 旁路泄露风险',
        ...(ipv6Leak ? { recommendation: '执行一键加固脚本在宿主机禁用 IPv6 或改用全栈 IPv6 代理' } : {}),
    });

    // 9. browser
    let browserStatus: HostNetworkCheckStatus = 'pass';
    let browserValue = '已加固';
    let browserDetail = '隔离浏览器已启用 WebRTC 防泄露与 Geolocation 拒绝策略';
    let browserRec: string | undefined;
    if (!browserState.blockGeolocation && !browserState.disableWebRtcLeak) {
        browserStatus = 'fail';
        browserValue = '未启用防护';
        browserDetail = '浏览器 Geolocation 拦截与 WebRTC 防泄露均未启用';
        browserRec = '开启 blockBrowserGeolocation 与 disableWebRtcLeak 并在隔离浏览器启动时注入';
    } else if (!browserState.blockGeolocation || !browserState.disableWebRtcLeak) {
        browserStatus = 'warn';
        browserValue = '部分启用';
        browserDetail = !browserState.blockGeolocation
            ? '已开启 WebRTC 防泄露，但未禁用浏览器 Geolocation 权限'
            : '已禁用浏览器 Geolocation，但未开启 WebRTC 防泄露参数';
        browserRec = '同时开启浏览器 Geolocation 拦截与 WebRTC 防泄露';
    }
    checks.push({
        id: 'browser',
        label: '隔离浏览器反风控指纹',
        status: browserStatus,
        value: browserValue,
        detail: browserDetail,
        ...(browserRec ? { recommendation: browserRec } : {}),
    });

    const summary = {
        pass: checks.filter((c) => c.status === 'pass').length,
        warn: checks.filter((c) => c.status === 'warn').length,
        fail: checks.filter((c) => c.status === 'fail').length,
    };
    const score = Math.max(
        0,
        Math.min(100, Math.round(((summary.pass + summary.warn * 0.5) / checks.length) * 100)),
    );

    return {
        auditedAt: now(),
        platform,
        hostname,
        score,
        summary,
        centre,
        tunnel,
        egress,
        timezone: {
            osTimezone: timezoneInfo.osTimezone,
            processTimezone: timezoneInfo.processTimezone,
            ...(timezoneInfo.windowsTimezone !== undefined ? { windowsTimezone: timezoneInfo.windowsTimezone } : {}),
            egressTimezone: egress.timezone ?? null,
            timezoneMatchesEgress,
        },
        locale: localeInfo,
        location: locationInfo,
        dns: {
            servers: dnsServers,
            leakRisk: dnsClassified.leakRisk,
            riskyServers: dnsClassified.riskyServers,
            reason: dnsClassified.reason,
        },
        ipv6: {
            globalAddresses: globalIpv6Addresses,
            ipv6Leak,
        },
        browser: browserState,
        checks,
    };
}

function shQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

function psQuote(value: string): string {
    return `'${value.replace(/'/g, `''`)}'`;
}

export function normalizeTargetPlatform(
    raw?: HostNetworkTargetPlatform | 'macos' | 'windows' | string,
): HostNetworkTargetPlatform {
    if (raw === 'darwin' || raw === 'macos' || raw === 'mac') return 'darwin';
    if (raw === 'linux') return 'linux';
    if (raw === 'win32' || raw === 'windows' || raw === 'win') return 'win32';
    if (process.platform === 'darwin' || process.platform === 'linux' || process.platform === 'win32') {
        return process.platform;
    }
    return 'linux';
}

function resolveEffectiveDnsServers(profile: HostNetworkProfile): string[] {
    if (profile.dnsServers.length > 0) {
        return profile.dnsServers;
    }
    if (profile.dnsMode === 'proxy_local') {
        return ['127.0.0.1'];
    }
    return ['1.1.1.1', '8.8.8.8'];
}

function resolveEffectiveScriptProfile(profile: HostNetworkProfile): HostNetworkProfile {
    const preset =
        profile.regionPreset !== 'auto' && profile.regionPreset !== 'custom'
            ? REGION_PRESETS[profile.regionPreset]
            : null;
    const effective: HostNetworkProfile = {
        ...profile,
        timezone: profile.timezone || preset?.timezone || '',
        locale: profile.locale || preset?.locale || 'en_US.UTF-8',
        browserLang: profile.browserLang || preset?.browserLang || 'en-US',
        dnsServers: resolveEffectiveDnsServers(profile),
    };
    validateHostNetworkProfile(effective);
    return effective;
}

function toAppleLocale(locale: string, browserLang: string): string {
    const base = locale.split('.')[0]?.replace(/-/g, '_') || browserLang.replace(/-/g, '_') || 'en_US';
    return /^[A-Za-z0-9_]{2,24}$/.test(base) ? base : 'en_US';
}

function generateMacOsScript(
    profile: HostNetworkProfile,
    opts: { includeSecrets: boolean; secrets?: HostNetworkSecrets; lmcHomeDir?: string },
): GeneratedHardeningScript {
    const summarySteps: string[] = [];
    const lines: string[] = [
        '#!/usr/bin/env bash',
        '# Yulor Host Network & Anti-Risk Environment Hardening Script (macOS)',
        'set -euo pipefail',
        '',
        'if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then',
        '  echo "[ERROR] Please run this script with sudo: sudo bash yulor-host-env-macos.sh" >&2',
        '  exit 1',
        'fi',
        '',
        'TARGET_USER="${SUDO_USER:-$USER}"',
        'TARGET_HOME="$(dscl . -read "/Users/${TARGET_USER}" NFSHomeDirectory 2>/dev/null | awk \'{print $2}\' || true)"',
        'if [[ -z "$TARGET_HOME" ]]; then TARGET_HOME="/Users/${TARGET_USER}"; fi',
        '',
        'echo "==> [1/5] Aligning macOS Timezone & System Locale"',
    ];

    if (profile.timezone) {
        lines.push(`systemsetup -settimezone ${shQuote(profile.timezone)} || true`);
        summarySteps.push(`Set macOS timezone to ${profile.timezone}`);
    } else {
        lines.push('echo "    Skipping timezone change (regionPreset=auto and no explicit timezone)"');
    }

    const appleLocale = toAppleLocale(profile.locale, profile.browserLang);
    lines.push(
        `if [[ -n "$TARGET_USER" && "$TARGET_USER" != "root" ]]; then`,
        `  sudo -u "$TARGET_USER" defaults write NSGlobalDomain AppleLanguages -array ${shQuote(profile.browserLang)}`,
        `  sudo -u "$TARGET_USER" defaults write NSGlobalDomain AppleLocale -string ${shQuote(appleLocale)}`,
        'fi',
        `defaults write NSGlobalDomain AppleLanguages -array ${shQuote(profile.browserLang)} || true`,
        `defaults write NSGlobalDomain AppleLocale -string ${shQuote(appleLocale)} || true`,
        '',
    );
    summarySteps.push(`Set AppleLanguages=${profile.browserLang}, AppleLocale=${appleLocale}`);

    lines.push('echo "==> [2/5] OS Location Services Hardening"');
    if (profile.disableLocationServices) {
        lines.push(
            'defaults write /var/db/locationd/Library/Preferences/ByHost/com.apple.locationd LocationServicesEnabled -int 0 2>/dev/null || true',
            'killall locationd 2>/dev/null || true',
            'echo "    [NOTE] On macOS Sequoia/Sonoma with SIP enabled, also verify Location Services is OFF in System Settings:"',
            'echo "    open \'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices\'"',
        );
        summarySteps.push('Disable macOS locationd location services');
    } else {
        lines.push('echo "    Location services left unchanged per profile"');
    }
    lines.push('');

    lines.push('echo "==> [3/5] Anti-DNS-Leak & IPv6 Hardening"');
    const dnsArgs = profile.dnsServers.map(shQuote).join(' ');
    lines.push(
        'while IFS= read -r svc; do',
        '  [[ -z "$svc" || "$svc" == \\** ]] && continue',
        '  echo "    Configuring interface: $svc"',
        `  networksetup -setdnsservers "$svc" ${dnsArgs} || true`,
    );
    if (profile.disableIpv6) {
        lines.push('  networksetup -setv6off "$svc" || true');
    }
    lines.push(
        'done < <(networksetup -listallnetworkservices | tail -n +2)',
        'dscacheutil -flushcache || true',
        'killall -HUP mDNSResponder 2>/dev/null || true',
        '',
    );
    summarySteps.push(`Configure DNS servers (${profile.dnsServers.join(', ')}) and flush mDNSResponder`);
    if (profile.disableIpv6) summarySteps.push('Disable IPv6 on active macOS network services');

    lines.push('echo "==> [4/5] Tunnel Setup"');
    if (profile.tunnelProvider === 'frp') {
        const frp = profile.frp ?? { serverAddr: 'frp.example.com', serverPort: 7000 };
        const frpAddr = frp.serverAddr || 'frp.example.com';
        const effectiveToken = opts.includeSecrets
            ? (opts.secrets?.frpAuthToken ?? opts.secrets?.frp?.authToken ?? frp.authToken ?? '')
            : '';
        const tomlWithoutAuth = buildFrpcToml(
            { ...frp, serverAddr: frpAddr, authToken: undefined },
            { includeToken: false, tokenPlaceholder: '' },
        );
        lines.push(
            'if ! command -v frpc >/dev/null 2>&1; then',
            '  echo "    Installing frp via Homebrew..."',
            '  sudo -u "$TARGET_USER" brew install frp || { echo "[WARN] Please install frpc manually"; }',
            'fi',
            'FRPC_BIN="$(command -v frpc || echo /opt/homebrew/bin/frpc)"',
            'FRPC_DIR="${TARGET_HOME}/.lmc/agent/host-network"',
            'FRPC_CONF="${FRPC_DIR}/frpc.toml"',
            'mkdir -p "$FRPC_DIR" && chmod 700 "$FRPC_DIR"',
            'if [[ ! -f "$FRPC_CONF" ]]; then',
            `  FRP_TOKEN_VAL=${effectiveToken ? shQuote(effectiveToken) : '"${FRP_AUTH_TOKEN:-<YOUR_FRP_AUTH_TOKEN>}"'}`,
            '  FRP_TOKEN_ESC="${FRP_TOKEN_VAL//\\\\/\\\\\\\\}"',
            '  FRP_TOKEN_ESC="${FRP_TOKEN_ESC//\\"/\\\\\\"}"',
            '  {',
            '    cat <<\'YULOR_FRPC_EOF\'',
            tomlWithoutAuth.trimEnd(),
            'YULOR_FRPC_EOF',
            '    if [[ -n "$FRP_TOKEN_VAL" ]]; then',
            '      printf \'\\n[auth]\\nmethod = "token"\\ntoken = "%s"\\n\' "$FRP_TOKEN_ESC"',
            '    fi',
            '  } > "$FRPC_CONF"',
            '  chmod 600 "$FRPC_CONF"',
            '  chown "$TARGET_USER" "$FRPC_CONF" || true',
            'fi',
            'cat <<YULOR_PLIST_EOF > /Library/LaunchDaemons/com.yulor.frpc.plist',
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
            '<plist version="1.0">',
            '<dict>',
            '  <key>Label</key><string>com.yulor.frpc</string>',
            '  <key>ProgramArguments</key>',
            '  <array>',
            '    <string>${FRPC_BIN}</string>',
            '    <string>-c</string>',
            '    <string>${FRPC_CONF}</string>',
            '  </array>',
            '  <key>RunAtLoad</key><true/>',
            '  <key>KeepAlive</key><true/>',
            '  <key>StandardOutPath</key><string>/var/log/yulor-frpc.log</string>',
            '  <key>StandardErrorPath</key><string>/var/log/yulor-frpc.err.log</string>',
            '</dict>',
            '</plist>',
            'YULOR_PLIST_EOF',
            'chmod 644 /Library/LaunchDaemons/com.yulor.frpc.plist',
            'launchctl bootout system/com.yulor.frpc 2>/dev/null || true',
            'launchctl bootstrap system /Library/LaunchDaemons/com.yulor.frpc.plist || launchctl load -w /Library/LaunchDaemons/com.yulor.frpc.plist',
        );
        summarySteps.push(`Configure FRP client (${frpAddr}:${frp.serverPort ?? 7000}) and launchd service`);
    } else if (profile.tunnelProvider === 'tailscale') {
        const acceptDns = profile.tailscale?.acceptDns === true ? 'true' : 'false';
        const exitNodeArg = profile.tailscale?.exitNode
            ? ` --exit-node=${shQuote(profile.tailscale.exitNode)}`
            : '';
        const tsKey = opts.includeSecrets
            ? (opts.secrets?.tailscaleAuthKey ?? opts.secrets?.tailscale?.authKey ?? profile.tailscale?.authKey ?? '')
            : '';
        lines.push(
            'if ! command -v tailscale >/dev/null 2>&1; then',
            '  sudo -u "$TARGET_USER" brew install tailscale || echo "[WARN] Please install Tailscale manually"',
            'fi',
            'TS_ARGS=("up" ' + shQuote(`--accept-dns=${acceptDns}`) + (exitNodeArg ? ` ${shQuote(`--exit-node=${profile.tailscale!.exitNode}`)}` : '') + ')',
            tsKey
                ? `TS_ARGS+=(${shQuote(`--authkey=${tsKey}`)})`
                : 'if [[ -n "${TAILSCALE_AUTH_KEY:-}" ]]; then TS_ARGS+=("--authkey=${TAILSCALE_AUTH_KEY}"); fi',
            'tailscale "${TS_ARGS[@]}"',
        );
        summarySteps.push(`Configure Tailscale tunnel (--accept-dns=${acceptDns})`);
    } else if (profile.tunnelProvider === 'cloudflared') {
        const cfToken = opts.includeSecrets
            ? (opts.secrets?.cloudflaredTunnelToken ?? opts.secrets?.cloudflared?.tunnelToken ?? profile.cloudflared?.tunnelToken ?? '')
            : '';
        lines.push(
            'if ! command -v cloudflared >/dev/null 2>&1; then',
            '  sudo -u "$TARGET_USER" brew install cloudflared || echo "[WARN] Please install cloudflared manually"',
            'fi',
            `CF_TOKEN=${cfToken ? shQuote(cfToken) : '"${CLOUDFLARED_TUNNEL_TOKEN:-<YOUR_CLOUDFLARED_TUNNEL_TOKEN>}"'}`,
            'if [[ "$CF_TOKEN" == "<YOUR_CLOUDFLARED_TUNNEL_TOKEN>" || -z "$CF_TOKEN" ]]; then',
            '  echo "    [ACTION REQUIRED] Set CLOUDFLARED_TUNNEL_TOKEN env var and run: sudo cloudflared service install <TOKEN>"',
            'else',
            '  cloudflared service install "$CF_TOKEN"',
            'fi',
        );
        if (profile.cloudflared?.hostname) {
            lines.push(`echo ${shQuote(`    Configured hostname: ${profile.cloudflared.hostname}`)}`);
        }
        if (profile.cloudflared?.serviceUrl) {
            lines.push(`echo ${shQuote(`    Configured serviceUrl: ${profile.cloudflared.serviceUrl}`)}`);
        }
        summarySteps.push('Install & register cloudflared service');
    } else {
        lines.push('echo "    Tunnel setup skipped (tunnelProvider=none)"');
    }
    lines.push('');

    lines.push(
        'echo "==> [5/5] Post-Apply Self-Check"',
        'echo "  Timezone : $(readlink /etc/localtime 2>/dev/null || date +%Z)"',
        'echo "  Locale   : $(sudo -u "$TARGET_USER" defaults read NSGlobalDomain AppleLanguages 2>/dev/null | tr \'\\n\' \' \' || true)"',
        'echo "  DNS      : $(scutil --dns | awk \'/nameserver\\[[0-9]+\\]/{print $3}\' | head -n 6 | tr \'\\n\' \' \')"',
        'echo "  Global v6: $(ifconfig | awk \'/inet6 /{print $2}\' | grep -vE \'^(fe80:|::1|fc|fd)\' | tr \'\\n\' \' \' || echo none)"',
        'echo "  Egress   : $(curl -4 -fsSL --max-time 4 https://ipwho.is/ 2>/dev/null | head -c 240 || echo unavailable)"',
        'echo "Done."',
        '',
    );

    return {
        platform: 'darwin',
        targetPlatform: 'darwin',
        filename: 'yulor-host-env-macos.sh',
        shell: 'bash',
        content: lines.join('\n'),
        requiresAdmin: true,
        summarySteps,
    };
}

function generateLinuxScript(
    profile: HostNetworkProfile,
    opts: { includeSecrets: boolean; secrets?: HostNetworkSecrets; lmcHomeDir?: string },
): GeneratedHardeningScript {
    const summarySteps: string[] = [];
    const lines: string[] = [
        '#!/usr/bin/env bash',
        '# Yulor Host Network & Anti-Risk Environment Hardening Script (Linux)',
        'set -euo pipefail',
        '',
        'if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then',
        '  echo "[ERROR] Please run this script as root: sudo bash yulor-host-env-linux.sh" >&2',
        '  exit 1',
        'fi',
        '',
        'echo "==> [1/5] Aligning Linux Timezone & System Locale"',
    ];

    if (profile.timezone) {
        lines.push(
            `if command -v timedatectl >/dev/null 2>&1; then`,
            `  timedatectl set-timezone ${shQuote(profile.timezone)}`,
            'else',
            `  ln -snf ${shQuote(`/usr/share/zoneinfo/${profile.timezone}`)} /etc/localtime`,
            `  printf '%s\\n' ${shQuote(profile.timezone)} > /etc/timezone`,
            'fi',
        );
        summarySteps.push(`Set Linux timezone to ${profile.timezone}`);
    } else {
        lines.push('echo "    Skipping timezone change (regionPreset=auto and no explicit timezone)"');
    }

    lines.push(
        `if command -v localectl >/dev/null 2>&1; then`,
        `  localectl set-locale ${shQuote(`LANG=${profile.locale}`)} ${shQuote(`LC_ALL=${profile.locale}`)} || true`,
        'else',
        `  printf 'LANG=%s\\nLC_ALL=%s\\n' ${shQuote(profile.locale)} ${shQuote(profile.locale)} > /etc/default/locale`,
        'fi',
        '',
    );
    summarySteps.push(`Set Linux locale to ${profile.locale}`);

    lines.push('echo "==> [2/5] Disabling OS Location Services (geoclue)"');
    if (profile.disableLocationServices) {
        lines.push(
            'if command -v systemctl >/dev/null 2>&1; then',
            '  systemctl stop geoclue.service 2>/dev/null || true',
            '  systemctl disable geoclue.service 2>/dev/null || true',
            '  systemctl mask geoclue.service 2>/dev/null || true',
            'fi',
        );
        summarySteps.push('Mask geoclue.service');
    } else {
        lines.push('echo "    Location services left unchanged per profile"');
    }
    lines.push('');

    lines.push('echo "==> [3/5] Anti-DNS-Leak & IPv6 Hardening"');
    const dnsList = profile.dnsServers.join(' ');
    const dotMode = profile.dnsMode === 'proxy_local' ? 'no' : 'opportunistic';
    lines.push(
        'if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet systemd-resolved; then',
        '  mkdir -p /etc/systemd/resolved.conf.d',
        "  cat <<'YULOR_DNS_EOF' > /etc/systemd/resolved.conf.d/99-yulor-antidns.conf",
        '[Resolve]',
        `DNS=${dnsList}`,
        'FallbackDNS=',
        `DNSOverTLS=${dotMode}`,
        'YULOR_DNS_EOF',
        '  systemctl restart systemd-resolved',
        'else',
        '  {',
        '    echo "# Managed by Yulor Host Network Hardening"',
        ...profile.dnsServers.map((ip) => `    echo ${shQuote(`nameserver ${ip}`)}`),
        '  } > /etc/resolv.conf',
        'fi',
    );
    summarySteps.push(`Configure anti-leak DNS (${profile.dnsServers.join(', ')})`);

    if (profile.disableIpv6) {
        lines.push(
            'cat <<\'YULOR_IPV6_EOF\' > /etc/sysctl.d/99-yulor-disable-ipv6.conf',
            'net.ipv6.conf.all.disable_ipv6 = 1',
            'net.ipv6.conf.default.disable_ipv6 = 1',
            'net.ipv6.conf.lo.disable_ipv6 = 0',
            'YULOR_IPV6_EOF',
            'sysctl -p /etc/sysctl.d/99-yulor-disable-ipv6.conf || sysctl --system || true',
        );
        summarySteps.push('Disable IPv6 via sysctl drop-in');
    }
    lines.push('');

    lines.push('echo "==> [4/5] Tunnel Setup"');
    if (profile.tunnelProvider === 'frp') {
        const frp = profile.frp ?? { serverAddr: 'frp.example.com', serverPort: 7000 };
        const frpAddr = frp.serverAddr || 'frp.example.com';
        const effectiveToken = opts.includeSecrets
            ? (opts.secrets?.frpAuthToken ?? opts.secrets?.frp?.authToken ?? frp.authToken ?? '')
            : '';
        const tomlWithoutAuth = buildFrpcToml(
            { ...frp, serverAddr: frpAddr, authToken: undefined },
            { includeToken: false, tokenPlaceholder: '' },
        );
        lines.push(
            'mkdir -p /etc/yulor && chmod 700 /etc/yulor',
            'FRPC_CONF="/etc/yulor/frpc.toml"',
            'if [[ ! -f "$FRPC_CONF" ]]; then',
            `  FRP_TOKEN_VAL=${effectiveToken ? shQuote(effectiveToken) : '"${FRP_AUTH_TOKEN:-<YOUR_FRP_AUTH_TOKEN>}"'}`,
            '  FRP_TOKEN_ESC="${FRP_TOKEN_VAL//\\\\/\\\\\\\\}"',
            '  FRP_TOKEN_ESC="${FRP_TOKEN_ESC//\\"/\\\\\\"}"',
            '  {',
            '    cat <<\'YULOR_FRPC_EOF\'',
            tomlWithoutAuth.trimEnd(),
            'YULOR_FRPC_EOF',
            '    if [[ -n "$FRP_TOKEN_VAL" ]]; then',
            '      printf \'\\n[auth]\\nmethod = "token"\\ntoken = "%s"\\n\' "$FRP_TOKEN_ESC"',
            '    fi',
            '  } > "$FRPC_CONF"',
            '  chmod 600 "$FRPC_CONF"',
            'fi',
            'FRPC_BIN="$(command -v frpc || echo /usr/local/bin/frpc)"',
            'if [[ ! -x "$FRPC_BIN" ]]; then',
            '  echo "    [ACTION REQUIRED] Install frpc binary to /usr/local/bin/frpc (https://github.com/fatedier/frp/releases)"',
            'fi',
            'cat <<YULOR_UNIT_EOF > /etc/systemd/system/yulor-frpc.service',
            '[Unit]',
            'Description=Yulor FRP Client Tunnel',
            'After=network-online.target',
            'Wants=network-online.target',
            '',
            '[Service]',
            'Type=simple',
            'ExecStart=${FRPC_BIN} -c ${FRPC_CONF}',
            'Restart=always',
            'RestartSec=5',
            '',
            '[Install]',
            'WantedBy=multi-user.target',
            'YULOR_UNIT_EOF',
            'if command -v systemctl >/dev/null 2>&1; then',
            '  systemctl daemon-reload',
            '  systemctl enable --now yulor-frpc.service || true',
            'fi',
        );
        summarySteps.push(`Configure FRP client (${frpAddr}:${frp.serverPort ?? 7000}) and systemd service`);
    } else if (profile.tunnelProvider === 'tailscale') {
        const acceptDns = profile.tailscale?.acceptDns === true ? 'true' : 'false';
        const tsKey = opts.includeSecrets
            ? (opts.secrets?.tailscaleAuthKey ?? opts.secrets?.tailscale?.authKey ?? profile.tailscale?.authKey ?? '')
            : '';
        lines.push(
            'if ! command -v tailscale >/dev/null 2>&1; then',
            '  curl -fsSL https://tailscale.com/install.sh | sh',
            'fi',
            'if command -v systemctl >/dev/null 2>&1; then systemctl enable --now tailscaled || true; fi',
            'TS_ARGS=("up" ' + shQuote(`--accept-dns=${acceptDns}`) + (profile.tailscale?.exitNode ? ` ${shQuote(`--exit-node=${profile.tailscale.exitNode}`)}` : '') + ')',
            tsKey
                ? `TS_ARGS+=(${shQuote(`--authkey=${tsKey}`)})`
                : 'if [[ -n "${TAILSCALE_AUTH_KEY:-}" ]]; then TS_ARGS+=("--authkey=${TAILSCALE_AUTH_KEY}"); fi',
            'tailscale "${TS_ARGS[@]}"',
        );
        summarySteps.push(`Install & start Tailscale (--accept-dns=${acceptDns})`);
    } else if (profile.tunnelProvider === 'cloudflared') {
        const cfToken = opts.includeSecrets
            ? (opts.secrets?.cloudflaredTunnelToken ?? opts.secrets?.cloudflared?.tunnelToken ?? profile.cloudflared?.tunnelToken ?? '')
            : '';
        lines.push(
            'if ! command -v cloudflared >/dev/null 2>&1; then',
            '  echo "    [ACTION REQUIRED] Install cloudflared package first (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)"',
            'fi',
            `CF_TOKEN=${cfToken ? shQuote(cfToken) : '"${CLOUDFLARED_TUNNEL_TOKEN:-<YOUR_CLOUDFLARED_TUNNEL_TOKEN>}"'}`,
            'if [[ "$CF_TOKEN" == "<YOUR_CLOUDFLARED_TUNNEL_TOKEN>" || -z "$CF_TOKEN" ]]; then',
            '  echo "    [ACTION REQUIRED] Export CLOUDFLARED_TUNNEL_TOKEN and run: sudo cloudflared service install <TOKEN>"',
            'else',
            '  cloudflared service install "$CF_TOKEN"',
            'fi',
        );
        if (profile.cloudflared?.hostname) {
            lines.push(`echo ${shQuote(`    Configured hostname: ${profile.cloudflared.hostname}`)}`);
        }
        if (profile.cloudflared?.serviceUrl) {
            lines.push(`echo ${shQuote(`    Configured serviceUrl: ${profile.cloudflared.serviceUrl}`)}`);
        }
        summarySteps.push('Install & register cloudflared service');
    } else {
        lines.push('echo "    Tunnel setup skipped (tunnelProvider=none)"');
    }
    lines.push('');

    lines.push(
        'echo "==> [5/5] Post-Apply Self-Check"',
        'echo "  Timezone : $(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || date +%Z)"',
        'echo "  Locale   : $(locale 2>/dev/null | head -n 2 | tr \'\\n\' \' \')"',
        'echo "  DNS      : $(grep -E \'^nameserver\' /etc/resolv.conf 2>/dev/null | awk \'{print $2}\' | tr \'\\n\' \' \')"',
        'echo "  Global v6: $(ip -6 addr show scope global 2>/dev/null | awk \'/inet6/{print $2}\' | tr \'\\n\' \' \' || echo none)"',
        'echo "  Egress   : $(curl -4 -fsSL --max-time 4 https://ipwho.is/ 2>/dev/null | head -c 240 || echo unavailable)"',
        'echo "Done."',
        '',
    );

    return {
        platform: 'linux',
        targetPlatform: 'linux',
        filename: 'yulor-host-env-linux.sh',
        shell: 'bash',
        content: lines.join('\n'),
        requiresAdmin: true,
        summarySteps,
    };
}

function generateWindowsScript(
    profile: HostNetworkProfile,
    opts: { includeSecrets: boolean; secrets?: HostNetworkSecrets; lmcHomeDir?: string },
): GeneratedHardeningScript {
    const summarySteps: string[] = [];
    const winTz = profile.timezone ? ianaToWindowsTimezone(profile.timezone) : '';
    const dnsArrayLiteral = profile.dnsServers.map(psQuote).join(', ');
    const lines: string[] = [
        '#Requires -RunAsAdministrator',
        '# Yulor Host Network & Anti-Risk Environment Hardening Script (Windows PowerShell)',
        "$ErrorActionPreference = 'Stop'",
        '',
        'Write-Host "==> [1/5] Aligning Windows Timezone & System Locale"',
    ];

    if (winTz) {
        lines.push(`Set-TimeZone -Id ${psQuote(winTz)}`);
        summarySteps.push(`Set Windows timezone to ${winTz} (${profile.timezone})`);
    } else {
        lines.push('Write-Host "    Skipping timezone change (regionPreset=auto and no explicit timezone)"');
    }

    lines.push(
        `Set-WinUserLanguageList -LanguageList ${psQuote(profile.browserLang)} -Force`,
        `Set-Culture -CultureInfo ${psQuote(profile.browserLang)}`,
        `Set-WinSystemLocale -SystemLocale ${psQuote(profile.browserLang)}`,
        '',
    );
    summarySteps.push(`Set Windows culture & language list to ${profile.browserLang}`);

    lines.push('Write-Host "==> [2/5] Disabling Windows Location Services"');
    if (profile.disableLocationServices) {
        lines.push(
            "Stop-Service -Name 'lfsvc' -Force -ErrorAction SilentlyContinue",
            "Set-Service -Name 'lfsvc' -StartupType Disabled -ErrorAction SilentlyContinue",
            "$consentPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location'",
            'if (-not (Test-Path $consentPath)) { New-Item -Path $consentPath -Force | Out-Null }',
            "Set-ItemProperty -Path $consentPath -Name 'Value' -Value 'Deny' -Force",
        );
        summarySteps.push('Disable lfsvc and set ConsentStore location to Deny');
    } else {
        lines.push('Write-Host "    Location services left unchanged per profile"');
    }
    lines.push('');

    lines.push('Write-Host "==> [3/5] Anti-DNS-Leak & IPv6 Hardening"');
    lines.push(
        "$activeAdapters = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' }",
        'foreach ($adapter in $activeAdapters) {',
        '  Write-Host ("    Configuring adapter: " + $adapter.Name)',
        `  Set-DnsClientServerAddress -InterfaceIndex $adapter.ifIndex -ServerAddresses @(${dnsArrayLiteral})`,
    );
    if (profile.disableIpv6) {
        lines.push("  Disable-NetAdapterBinding -Name $adapter.Name -ComponentID 'ms_tcpip6' -Confirm:$false -ErrorAction SilentlyContinue");
    }
    lines.push('}');

    if (profile.dnsMode === 'encrypted_public' || profile.dnsServers.includes('1.1.1.1') || profile.dnsServers.includes('8.8.8.8')) {
        if (profile.dnsServers.includes('1.1.1.1')) {
            lines.push(
                "Add-DnsClientDohServerAddress -ServerAddress '1.1.1.1' -DohTemplate 'https://cloudflare-dns.com/dns-query' -AllowFallbackToUdp $false -AutoUpgrade $true -ErrorAction SilentlyContinue",
            );
        }
        if (profile.dnsServers.includes('8.8.8.8')) {
            lines.push(
                "Add-DnsClientDohServerAddress -ServerAddress '8.8.8.8' -DohTemplate 'https://dns.google/dns-query' -AllowFallbackToUdp $false -AutoUpgrade $true -ErrorAction SilentlyContinue",
            );
        }
    }
    lines.push('Clear-DnsClientCache', '');
    summarySteps.push(`Configure Windows DNS (${profile.dnsServers.join(', ')}) + DoH & flush cache`);
    if (profile.disableIpv6) summarySteps.push('Disable IPv6 binding (ms_tcpip6) on active adapters');

    lines.push('Write-Host "==> [4/5] Tunnel Setup"');
    if (profile.tunnelProvider === 'frp') {
        const frp = profile.frp ?? { serverAddr: 'frp.example.com', serverPort: 7000 };
        const frpAddr = frp.serverAddr || 'frp.example.com';
        const effectiveToken = opts.includeSecrets
            ? (opts.secrets?.frpAuthToken ?? opts.secrets?.frp?.authToken ?? frp.authToken ?? '')
            : '';
        const tomlContent = buildFrpcToml(
            { ...frp, serverAddr: frpAddr, authToken: undefined },
            { includeToken: false, tokenPlaceholder: '__FRP_AUTH_TOKEN__' },
        );
        lines.push(
            "$frpDir = Join-Path $env:ProgramData 'Yulor'",
            'New-Item -ItemType Directory -Path $frpDir -Force | Out-Null',
            "$frpConf = Join-Path $frpDir 'frpc.toml'",
            "$frpToken = " + (effectiveToken ? psQuote(effectiveToken) : "if ($env:FRP_AUTH_TOKEN) { $env:FRP_AUTH_TOKEN } else { '<YOUR_FRP_AUTH_TOKEN>' }"),
            "$frpTokenEsc = $frpToken.Replace('\\', '\\\\').Replace('\"', '\\\"')",
            "@'",
            tomlContent.trimEnd(),
            "'@.Replace('__FRP_AUTH_TOKEN__', $frpTokenEsc) | Set-Content -Path $frpConf -Encoding UTF8",
            "$frpcCmd = (Get-Command frpc -ErrorAction SilentlyContinue).Source",
            "if (-not $frpcCmd) { $frpcCmd = Join-Path $frpDir 'frpc.exe' }",
            "$action = New-ScheduledTaskAction -Execute $frpcCmd -Argument ('-c \"' + $frpConf + '\"')",
            '$trigger = New-ScheduledTaskTrigger -AtStartup',
            "$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -RunLevel Highest",
            "Register-ScheduledTask -TaskName 'Yulor-FRPC' -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null",
            "if (Test-Path $frpcCmd) { Start-ScheduledTask -TaskName 'Yulor-FRPC' } else { Write-Warning ('Place frpc.exe at ' + $frpcCmd + ' then start task Yulor-FRPC') }",
        );
        summarySteps.push(`Write Windows frpc.toml (${frpAddr}:${frp.serverPort ?? 7000}) and register Scheduled Task Yulor-FRPC`);
    } else if (profile.tunnelProvider === 'tailscale') {
        const acceptDns = profile.tailscale?.acceptDns === true ? 'true' : 'false';
        const tsKey = opts.includeSecrets
            ? (opts.secrets?.tailscaleAuthKey ?? opts.secrets?.tailscale?.authKey ?? profile.tailscale?.authKey ?? '')
            : '';
        const baseArgs = [psQuote('up'), psQuote(`--accept-dns=${acceptDns}`)];
        if (profile.tailscale?.exitNode) {
            baseArgs.push(psQuote(`--exit-node=${profile.tailscale.exitNode}`));
        }
        lines.push(
            'if (-not (Get-Command tailscale -ErrorAction SilentlyContinue)) {',
            '  winget install --id Tailscale.Tailscale --silent --accept-package-agreements --accept-source-agreements',
            '}',
            `$tsArgs = @(${baseArgs.join(', ')})`,
            tsKey
                ? `$tsArgs += ${psQuote(`--authkey=${tsKey}`)}`
                : "if ($env:TAILSCALE_AUTH_KEY) { $tsArgs += ('--authkey=' + $env:TAILSCALE_AUTH_KEY) }",
            '& tailscale @tsArgs',
        );
        summarySteps.push(`Install & start Tailscale (--accept-dns=${acceptDns})`);
    } else if (profile.tunnelProvider === 'cloudflared') {
        const cfToken = opts.includeSecrets
            ? (opts.secrets?.cloudflaredTunnelToken ?? opts.secrets?.cloudflared?.tunnelToken ?? profile.cloudflared?.tunnelToken ?? '')
            : '';
        lines.push(
            'if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {',
            '  winget install --id Cloudflare.cloudflared --silent --accept-package-agreements --accept-source-agreements',
            '}',
            `$cfToken = ${cfToken ? psQuote(cfToken) : "if ($env:CLOUDFLARED_TUNNEL_TOKEN) { $env:CLOUDFLARED_TUNNEL_TOKEN } else { '<YOUR_CLOUDFLARED_TUNNEL_TOKEN>' }"}`,
            "if ($cfToken -eq '<YOUR_CLOUDFLARED_TUNNEL_TOKEN>' -or [string]::IsNullOrWhiteSpace($cfToken)) {",
            "  Write-Warning 'Set $env:CLOUDFLARED_TUNNEL_TOKEN and run: cloudflared service install <TOKEN>'",
            '} else {',
            '  & cloudflared service install $cfToken',
            '}',
        );
        if (profile.cloudflared?.hostname) {
            lines.push(`Write-Host ${psQuote(`    Configured hostname: ${profile.cloudflared.hostname}`)}`);
        }
        if (profile.cloudflared?.serviceUrl) {
            lines.push(`Write-Host ${psQuote(`    Configured serviceUrl: ${profile.cloudflared.serviceUrl}`)}`);
        }
        summarySteps.push('Install & register cloudflared Windows service');
    } else {
        lines.push('Write-Host "    Tunnel setup skipped (tunnelProvider=none)"');
    }
    lines.push('');

    lines.push(
        'Write-Host "==> [5/5] Post-Apply Self-Check"',
        'Write-Host ("  Timezone : " + (tzutil /g))',
        'Write-Host ("  Culture  : " + (Get-Culture).Name)',
        '$dnsNow = (Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ServerAddresses | Select-Object -Unique) -join ", "',
        'Write-Host ("  DNS      : " + $dnsNow)',
        "$globalV6 = (Get-NetIPAddress -AddressFamily IPv6 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike 'fe80*' -and $_.IPAddress -ne '::1' -and $_.IPAddress -notlike 'fc*' -and $_.IPAddress -notlike 'fd*' } | Select-Object -ExpandProperty IPAddress) -join ', '",
        'Write-Host ("  Global v6: " + ($(if ($globalV6) { $globalV6 } else { "none" })))',
        "try { $eg = Invoke-RestMethod -Uri 'https://ipwho.is/' -TimeoutSec 4; Write-Host (\"  Egress   : \" + $eg.ip + \" (\" + $eg.country_code + \") tz=\" + $eg.timezone.id) } catch { Write-Host '  Egress   : unavailable' }",
        'Write-Host "Done."',
        '',
    );

    return {
        platform: 'win32',
        targetPlatform: 'win32',
        filename: 'yulor-host-env-windows.ps1',
        shell: 'powershell',
        content: lines.join('\n'),
        requiresAdmin: true,
        summarySteps,
    };
}

export function generateHostHardeningScript(options: GenerateScriptOptions): GeneratedHardeningScript {
    const targetPlatform = normalizeTargetPlatform(options.targetPlatform);
    const effectiveProfile = resolveEffectiveScriptProfile(options.profile);
    const includeSecrets = Boolean(options.includeSecrets);
    const commonOpts = { includeSecrets, secrets: options.secrets, lmcHomeDir: options.lmcHomeDir };

    if (targetPlatform === 'darwin') {
        return generateMacOsScript(effectiveProfile, commonOpts);
    }
    if (targetPlatform === 'win32') {
        return generateWindowsScript(effectiveProfile, commonOpts);
    }
    return generateLinuxScript(effectiveProfile, commonOpts);
}

function mergeSecret(
    existingSecret: string | undefined,
    incomingInline: unknown,
    incomingTopLevel: unknown,
    incomingNested: unknown,
): string | undefined {
    // Explicit null clears the stored secret.
    if (incomingTopLevel === null || incomingNested === null || incomingInline === null) {
        return undefined;
    }
    for (const candidate of [incomingTopLevel, incomingNested, incomingInline]) {
        if (typeof candidate === 'string' && candidate.length > 0) {
            return candidate;
        }
    }
    return existingSecret;
}

export function mergeHostNetworkProfileUpdate(
    existing: HostNetworkProfile,
    incomingProfile?: Partial<HostNetworkProfile> | null,
    incomingSecrets?: HostNetworkSecrets | null,
): HostNetworkProfile {
    const patch = isPlainRecord(incomingProfile) ? (incomingProfile as Partial<HostNetworkProfile>) : {};
    const secrets = isPlainRecord(incomingSecrets) ? (incomingSecrets as HostNetworkSecrets) : {};

    const rawRegion = patch.regionPreset as string | undefined;
    const nextRegionPreset: HostNetworkRegionPreset =
        rawRegion !== undefined
            ? ((rawRegion === 'uk' ? 'gb' : rawRegion) as HostNetworkRegionPreset)
            : existing.regionPreset;

    const namedPreset =
        nextRegionPreset !== 'auto' && nextRegionPreset !== 'custom' && nextRegionPreset in REGION_PRESETS
            ? REGION_PRESETS[nextRegionPreset]
            : null;
    const regionChanged = patch.regionPreset !== undefined && patch.regionPreset !== existing.regionPreset;

    let timezone = patch.timezone !== undefined ? String(patch.timezone).trim() : existing.timezone;
    let locale = patch.locale !== undefined ? String(patch.locale).trim() : existing.locale;
    let browserLang = patch.browserLang !== undefined ? String(patch.browserLang).trim() : existing.browserLang;

    if (namedPreset) {
        if (patch.timezone === undefined && (regionChanged || !timezone)) {
            timezone = namedPreset.timezone;
        }
        if (patch.locale === undefined && (regionChanged || !locale)) {
            locale = namedPreset.locale;
        }
        if (patch.browserLang === undefined && (regionChanged || !browserLang)) {
            browserLang = namedPreset.browserLang;
        }
    }

    const nextDnsMode: HostDnsMode = patch.dnsMode !== undefined ? patch.dnsMode : existing.dnsMode;
    let nextDnsServers: string[];
    if (patch.dnsServers !== undefined) {
        nextDnsServers = Array.isArray(patch.dnsServers)
            ? patch.dnsServers.map((s) => String(s).trim()).filter(Boolean)
            : (patch.dnsServers as unknown as string[]);
    } else if (patch.dnsMode !== undefined && patch.dnsMode !== existing.dnsMode) {
        nextDnsServers = nextDnsMode === 'proxy_local' ? ['127.0.0.1'] : ['1.1.1.1', '8.8.8.8'];
    } else {
        nextDnsServers = [...existing.dnsServers];
    }

    const nextProxyUrl = patch.proxyUrl !== undefined ? String(patch.proxyUrl).trim() : existing.proxyUrl;
    const proxyManuallyChanged = patch.proxyUrl !== undefined && nextProxyUrl !== existing.proxyUrl;
    const merged: HostNetworkProfile = {
        updatedAt: Date.now(),
        regionPreset: nextRegionPreset,
        timezone,
        locale,
        browserLang,
        disableLocationServices:
            patch.disableLocationServices !== undefined
                ? Boolean(patch.disableLocationServices)
                : existing.disableLocationServices,
        blockBrowserGeolocation:
            patch.blockBrowserGeolocation !== undefined
                ? Boolean(patch.blockBrowserGeolocation)
                : existing.blockBrowserGeolocation,
        disableWebRtcLeak:
            patch.disableWebRtcLeak !== undefined ? Boolean(patch.disableWebRtcLeak) : existing.disableWebRtcLeak,
        dnsMode: nextDnsMode,
        dnsServers: nextDnsServers,
        disableIpv6: patch.disableIpv6 !== undefined ? Boolean(patch.disableIpv6) : existing.disableIpv6,
        proxyUrl: nextProxyUrl,
        noProxy: patch.noProxy !== undefined ? String(patch.noProxy).trim() : existing.noProxy,
        injectCliEnv: patch.injectCliEnv !== undefined ? Boolean(patch.injectCliEnv) : existing.injectCliEnv,
        ...(!proxyManuallyChanged && existing.egressManagedProxy ? { egressManagedProxy: true } : {}),
        ...(!proxyManuallyChanged && existing.egressBindingName ? { egressBindingName: existing.egressBindingName } : {}),
        tunnelProvider: patch.tunnelProvider !== undefined ? patch.tunnelProvider : existing.tunnelProvider,
    };

    if (patch.frp !== undefined || existing.frp !== undefined || secrets.frpAuthToken !== undefined || secrets.frp !== undefined) {
        const prevFrp = existing.frp;
        const incFrp = isPlainRecord(patch.frp) ? (patch.frp as Partial<HostNetworkFrpConfig>) : {};
        const authToken = mergeSecret(
            prevFrp?.authToken,
            incFrp.authToken,
            secrets.frpAuthToken,
            secrets.frp?.authToken,
        );
        merged.frp = {
            serverAddr: incFrp.serverAddr !== undefined ? String(incFrp.serverAddr).trim() : (prevFrp?.serverAddr ?? ''),
            serverPort: incFrp.serverPort !== undefined ? Number(incFrp.serverPort) : (prevFrp?.serverPort ?? 7000),
            ...(authToken ? { authToken } : {}),
            hasAuthToken: Boolean(authToken),
            ...(incFrp.remotePort !== undefined
                ? { remotePort: Number(incFrp.remotePort) }
                : prevFrp?.remotePort !== undefined
                    ? { remotePort: prevFrp.remotePort }
                    : {}),
            ...(incFrp.localPort !== undefined
                ? { localPort: Number(incFrp.localPort) }
                : prevFrp?.localPort !== undefined
                    ? { localPort: prevFrp.localPort }
                    : {}),
            ...(incFrp.proxyName !== undefined
                ? (String(incFrp.proxyName).trim() ? { proxyName: String(incFrp.proxyName).trim() } : {})
                : prevFrp?.proxyName
                    ? { proxyName: prevFrp.proxyName }
                    : {}),
            ...(incFrp.tlsEnable !== undefined
                ? { tlsEnable: Boolean(incFrp.tlsEnable) }
                : prevFrp?.tlsEnable !== undefined
                    ? { tlsEnable: prevFrp.tlsEnable }
                    : {}),
        };
    }

    if (
        patch.tailscale !== undefined ||
        existing.tailscale !== undefined ||
        secrets.tailscaleAuthKey !== undefined ||
        secrets.tailscale !== undefined
    ) {
        const prevTs = existing.tailscale;
        const incTs = isPlainRecord(patch.tailscale) ? (patch.tailscale as Partial<HostNetworkTailscaleConfig>) : {};
        const authKey = mergeSecret(
            prevTs?.authKey,
            incTs.authKey,
            secrets.tailscaleAuthKey,
            secrets.tailscale?.authKey,
        );
        merged.tailscale = {
            ...(incTs.acceptDns !== undefined
                ? { acceptDns: Boolean(incTs.acceptDns) }
                : prevTs?.acceptDns !== undefined
                    ? { acceptDns: prevTs.acceptDns }
                    : {}),
            ...(incTs.exitNode !== undefined
                ? (String(incTs.exitNode).trim() ? { exitNode: String(incTs.exitNode).trim() } : {})
                : prevTs?.exitNode
                    ? { exitNode: prevTs.exitNode }
                    : {}),
            ...(authKey ? { authKey } : {}),
            hasAuthKey: Boolean(authKey),
        };
    }

    if (
        patch.cloudflared !== undefined ||
        existing.cloudflared !== undefined ||
        secrets.cloudflaredTunnelToken !== undefined ||
        secrets.cloudflared !== undefined
    ) {
        const prevCf = existing.cloudflared;
        const incCf = isPlainRecord(patch.cloudflared) ? (patch.cloudflared as Partial<HostNetworkCloudflaredConfig>) : {};
        const tunnelToken = mergeSecret(
            prevCf?.tunnelToken,
            incCf.tunnelToken,
            secrets.cloudflaredTunnelToken,
            secrets.cloudflared?.tunnelToken,
        );
        merged.cloudflared = {
            ...(incCf.hostname !== undefined
                ? (String(incCf.hostname).trim() ? { hostname: String(incCf.hostname).trim() } : {})
                : prevCf?.hostname
                    ? { hostname: prevCf.hostname }
                    : {}),
            ...(incCf.serviceUrl !== undefined
                ? (String(incCf.serviceUrl).trim() ? { serviceUrl: String(incCf.serviceUrl).trim() } : {})
                : prevCf?.serviceUrl
                    ? { serviceUrl: prevCf.serviceUrl }
                    : {}),
            ...(tunnelToken ? { tunnelToken } : {}),
            hasTunnelToken: Boolean(tunnelToken),
        };
    }

    return merged;
}

export function isValidLocalClashControllerUrl(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 256) return false;
    if (/[\r\n\t\0"'`$;|&<>\\]/.test(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        if (parsed.username || parsed.password) return false;
        const h = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
        if (!h) return false;
        if (h === 'localhost' || h === '::1' || h === '127.0.0.1' || h.endsWith('.local')) {
            return true;
        }
        const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
        if (!ipv4) return false;
        const octets = ipv4.slice(1).map((p) => Number.parseInt(p, 10));
        if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
        const [a, b] = octets;
        if (a === 169 && b === 254) return false;
        if (a === 127 || a === 10) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        return false;
    } catch {
        return false;
    }
}

async function switchLocalClashProxy(params: {
    clashApiUrl: string;
    clashGroup: string;
    clashNode: string;
    clashSecret?: string;
    timeoutMs?: number;
}): Promise<void> {
    const url = `${params.clashApiUrl.replace(/\/+$/, '')}/proxies/${encodeURIComponent(params.clashGroup)}`;
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
    };
    if (params.clashSecret) {
        headers.Authorization = `Bearer ${params.clashSecret}`;
    }
    let res;
    try {
        res = await axios.put(
            url,
            { name: params.clashNode },
            {
                headers,
                proxy: false,
                timeout: params.timeoutMs ?? 8000,
                validateStatus: () => true,
            },
        );
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`无法连接 Clash 控制接口（${params.clashApiUrl}）：${msg}`);
    }
    if (res.status < 200 || res.status >= 300) {
        const apiMsg =
            isPlainRecord(res.data) && typeof res.data.message === 'string'
                ? res.data.message
                : `HTTP ${res.status}`;
        throw new Error(`Clash 切换节点失败（${apiMsg}）`);
    }
}

export function hostNetworkEnvHandler(opts: { lmcHomeDir?: string; deps?: AuditDeps } = {}) {
    return async (input: unknown) => {
        const req = isPlainRecord(input) ? input : {};
        const action = typeof req.action === 'string' && req.action.trim() ? req.action.trim() : 'status';
        const lmcHomeDir = opts.lmcHomeDir ?? opts.deps?.lmcHomeDir ?? configuration.lmcHomeDir;
        const platform = opts.deps?.platform ?? process.platform;
        const execCommand = opts.deps?.execCommand ?? defaultExecCommand;

        if (action === 'status') {
            const profile = readHostNetworkProfile(lmcHomeDir);
            const audit = await auditHostNetworkEnv({ lmcHomeDir, profile, deps: opts.deps });
            return {
                ok: true as const,
                profile: sanitizeProfileForResponse(profile),
                audit,
            };
        }

        if (action === 'apply') {
            const existing = readHostNetworkProfile(lmcHomeDir);
            const incomingProfile = isPlainRecord(req.profile) ? (req.profile as Partial<HostNetworkProfile>) : null;
            const incomingSecrets = isPlainRecord(req.secrets) ? (req.secrets as HostNetworkSecrets) : null;
            const merged = mergeHostNetworkProfileUpdate(existing, incomingProfile, incomingSecrets);
            validateHostNetworkProfile(merged);

            const saved = saveHostNetworkProfile(merged, lmcHomeDir);
            const appliedActions: string[] = ['saved_profile'];

            if (saved.tunnelProvider === 'frp' && saved.frp?.serverAddr) {
                writeHostFrpcConfig(saved.frp, lmcHomeDir);
                appliedActions.push('wrote_frpc_toml');
            }

            const shouldApplyMacOsLang =
                platform === 'darwin' &&
                Boolean(saved.browserLang) &&
                (req.applyMacosUserLocale === true || req.applyLocalSafeDefaults === true);
            if (shouldApplyMacOsLang && isValidBrowserLang(saved.browserLang)) {
                const res = await execCommand(
                    'defaults',
                    ['write', 'NSGlobalDomain', 'AppleLanguages', '-array', saved.browserLang],
                    DEFAULT_PROBE_TIMEOUT_MS,
                );
                if (res.ok) {
                    appliedActions.push('applied_macos_apple_languages');
                }
            }

            const sanitized = sanitizeProfileForResponse(saved);
            const audit = await auditHostNetworkEnv({ lmcHomeDir, profile: saved, deps: opts.deps });
            const targetPlatform = normalizeTargetPlatform(
                typeof req.targetPlatform === 'string'
                    ? req.targetPlatform
                    : typeof req.platform === 'string'
                        ? req.platform
                        : platform,
            );
            const script = generateHostHardeningScript({
                profile: sanitized,
                targetPlatform,
                includeSecrets: false,
                lmcHomeDir,
            });

            return {
                ok: true as const,
                profile: sanitized,
                audit,
                appliedActions,
                script,
            };
        }

        if (action === 'script') {
            const existing = readHostNetworkProfile(lmcHomeDir);
            const incomingProfile = isPlainRecord(req.profile) ? (req.profile as Partial<HostNetworkProfile>) : null;
            const effective = incomingProfile
                ? mergeHostNetworkProfileUpdate(existing, incomingProfile, null)
                : existing;
            validateHostNetworkProfile(effective);
            const sanitized = sanitizeProfileForResponse(effective);
            const targetPlatform = normalizeTargetPlatform(
                typeof req.targetPlatform === 'string'
                    ? req.targetPlatform
                    : typeof req.platform === 'string'
                        ? req.platform
                        : platform,
            );
            const script = generateHostHardeningScript({
                profile: sanitized,
                targetPlatform,
                includeSecrets: false,
                lmcHomeDir,
            });
            return {
                ok: true as const,
                profile: sanitized,
                script,
            };
        }

        if (action === 'apply-egress') {
            const mode = typeof req.mode === 'string' ? req.mode.trim() : '';
            const egressName = typeof req.egressName === 'string' ? req.egressName.trim().slice(0, 48) : '';
            const existing = readHostNetworkProfile(lmcHomeDir);

            if (mode === 'clear-proxy') {
                if (existing.egressManagedProxy !== true) {
                    return {
                        ok: true as const,
                        mode,
                        appliedActions: ['not_egress_managed'],
                        detail: '宿主机当前代理非流量出口托管，已保持原样',
                        profile: sanitizeProfileForResponse(existing),
                    };
                }
                const nextProfile: HostNetworkProfile = {
                    ...existing,
                    updatedAt: Date.now(),
                    proxyUrl: '',
                    injectCliEnv: false,
                    egressManagedProxy: false,
                    egressBindingName: undefined,
                };
                saveHostNetworkProfile(nextProfile, lmcHomeDir);
                return {
                    ok: true as const,
                    mode,
                    appliedActions: ['cleared_egress_proxy'],
                    detail: '已清理流量出口托管的 CLI 代理配置',
                    profile: sanitizeProfileForResponse(nextProfile),
                };
            }

            if (mode === 'proxy') {
                const proxyUrl = typeof req.proxyUrl === 'string' ? req.proxyUrl.trim() : '';
                const noProxy = typeof req.noProxy === 'string' ? req.noProxy.trim() : '';
                if (!proxyUrl || !isValidProxyUrl(proxyUrl)) {
                    throw new Error('无效的代理地址（仅支持 http/https/socks5/socks5h）');
                }
                if (noProxy && !isValidNoProxy(noProxy)) {
                    throw new Error('NO_PROXY 包含非法字符');
                }
                const nextProfile: HostNetworkProfile = {
                    ...existing,
                    updatedAt: Date.now(),
                    proxyUrl,
                    noProxy: noProxy || existing.noProxy || DEFAULT_NO_PROXY,
                    injectCliEnv: true,
                    egressManagedProxy: true,
                    ...(egressName ? { egressBindingName: egressName } : {}),
                };
                validateHostNetworkProfile(nextProfile);
                saveHostNetworkProfile(nextProfile, lmcHomeDir);
                return {
                    ok: true as const,
                    mode,
                    appliedActions: ['saved_egress_proxy'],
                    detail: `${egressName ? `${egressName} · ` : ''}已下发 CLI 代理 ${proxyUrl}`,
                    profile: sanitizeProfileForResponse(nextProfile),
                };
            }

            if (mode === 'clash') {
                const clashApiUrl = typeof req.clashApiUrl === 'string' ? req.clashApiUrl.trim().replace(/\/+$/, '') : '';
                const clashGroup = typeof req.clashGroup === 'string' ? req.clashGroup.trim() : '';
                const clashNode = typeof req.clashNode === 'string' ? req.clashNode.trim() : '';
                const clashSecret = typeof req.clashSecret === 'string' ? req.clashSecret.trim() : '';
                const proxyUrl = typeof req.proxyUrl === 'string' ? req.proxyUrl.trim() : '';
                const noProxy = typeof req.noProxy === 'string' ? req.noProxy.trim() : '';

                if (!clashApiUrl || !isValidLocalClashControllerUrl(clashApiUrl)) {
                    throw new Error('Clash 控制接口仅允许本机回环或局域网地址');
                }
                if (!clashGroup || !clashNode) {
                    throw new Error('Clash 模式需要提供策略组与目标节点名称');
                }
                if (proxyUrl && !isValidProxyUrl(proxyUrl)) {
                    throw new Error('无效的代理地址（仅支持 http/https/socks5/socks5h）');
                }
                if (noProxy && !isValidNoProxy(noProxy)) {
                    throw new Error('NO_PROXY 包含非法字符');
                }

                await switchLocalClashProxy({
                    clashApiUrl,
                    clashGroup,
                    clashNode,
                    clashSecret: clashSecret || undefined,
                });
                notifyHostNetworkEgressChanged();

                const appliedActions: string[] = ['switched_clash_proxy'];
                let nextProfile = existing;
                if (proxyUrl) {
                    nextProfile = {
                        ...existing,
                        updatedAt: Date.now(),
                        proxyUrl,
                        noProxy: noProxy || existing.noProxy || DEFAULT_NO_PROXY,
                        injectCliEnv: true,
                        egressManagedProxy: true,
                        ...(egressName ? { egressBindingName: egressName } : {}),
                    };
                    validateHostNetworkProfile(nextProfile);
                    saveHostNetworkProfile(nextProfile, lmcHomeDir);
                    appliedActions.push('saved_egress_proxy');
                } else if (existing.egressManagedProxy === true) {
                    nextProfile = {
                        ...existing,
                        updatedAt: Date.now(),
                        proxyUrl: '',
                        injectCliEnv: false,
                        egressManagedProxy: false,
                        egressBindingName: undefined,
                    };
                    saveHostNetworkProfile(nextProfile, lmcHomeDir);
                    appliedActions.push('cleared_stale_egress_proxy');
                }

                return {
                    ok: true as const,
                    mode,
                    appliedActions,
                    detail: `Clash 策略组「${clashGroup}」已切换至「${clashNode}」${proxyUrl ? ` · 代理 ${proxyUrl}` : ''}`,
                    profile: sanitizeProfileForResponse(nextProfile),
                };
            }

            throw new Error(`Unsupported apply-egress mode: ${mode}`);
        }

        if (action === 'reset') {
            resetHostNetworkProfile(lmcHomeDir);
            const defaultProfile = createDefaultHostNetworkProfile();
            const audit = await auditHostNetworkEnv({ lmcHomeDir, profile: defaultProfile, deps: opts.deps });
            return {
                ok: true as const,
                profile: sanitizeProfileForResponse(defaultProfile),
                audit,
            };
        }

        throw new Error(`Unsupported host-network-env action: ${action}`);
    };
}
