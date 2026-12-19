import { isIP } from 'node:net';

export type HostScriptPlatform = 'darwin' | 'linux' | 'win32';
export type HostRegionPreset = 'auto' | 'us-west' | 'us-east' | 'sg' | 'jp' | 'gb' | 'de' | 'custom';
export type HostDnsMode = 'proxy_local' | 'encrypted_public' | 'custom';
export type HostTunnelProvider = 'none' | 'frp' | 'tailscale' | 'cloudflared';

export interface HostRegionPresetSpec {
    timezone: string;
    locale: string;
    browserLang: string;
    labelZh: string;
    labelEn: string;
}

export const HOST_REGION_PRESETS: Record<Exclude<HostRegionPreset, 'auto' | 'custom'>, HostRegionPresetSpec> = {
    'us-west': {
        timezone: 'America/Los_Angeles',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        labelZh: '美西 (洛杉矶)',
        labelEn: 'US West (Los Angeles)',
    },
    'us-east': {
        timezone: 'America/New_York',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        labelZh: '美东 (纽约)',
        labelEn: 'US East (New York)',
    },
    sg: {
        timezone: 'Asia/Singapore',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        labelZh: '新加坡',
        labelEn: 'Singapore',
    },
    jp: {
        timezone: 'Asia/Tokyo',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        labelZh: '日本 (东京)',
        labelEn: 'Japan (Tokyo)',
    },
    gb: {
        timezone: 'Europe/London',
        locale: 'en_GB.UTF-8',
        browserLang: 'en-GB',
        labelZh: '英国 (伦敦)',
        labelEn: 'UK (London)',
    },
    de: {
        timezone: 'Europe/Berlin',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        labelZh: '德国 (柏林)',
        labelEn: 'Germany (Berlin)',
    },
};

export function normalizeRegionPreset(value?: string): HostRegionPreset {
    if (value === 'uk') return 'gb';
    if (
        value === 'auto'
        || value === 'us-west'
        || value === 'us-east'
        || value === 'sg'
        || value === 'jp'
        || value === 'gb'
        || value === 'de'
        || value === 'custom'
    ) {
        return value;
    }
    return 'auto';
}

export const ENCRYPTED_PUBLIC_DNS_SERVERS = ['1.1.1.1', '8.8.8.8'] as const;

const IANA_TO_WINDOWS_TZ: Record<string, string> = {
    'America/Los_Angeles': 'Pacific Standard Time',
    'America/Vancouver': 'Pacific Standard Time',
    'America/Denver': 'Mountain Standard Time',
    'America/Chicago': 'Central Standard Time',
    'America/New_York': 'Eastern Standard Time',
    'America/Toronto': 'Eastern Standard Time',
    'Asia/Singapore': 'Singapore Standard Time',
    'Asia/Tokyo': 'Tokyo Standard Time',
    'Asia/Seoul': 'Korea Standard Time',
    'Asia/Shanghai': 'China Standard Time',
    'Asia/Hong_Kong': 'China Standard Time',
    'Asia/Taipei': 'Taipei Standard Time',
    'Europe/London': 'GMT Standard Time',
    'Europe/Berlin': 'W. Europe Standard Time',
    'Europe/Paris': 'Romance Standard Time',
    'Europe/Amsterdam': 'W. Europe Standard Time',
    'Europe/Zurich': 'W. Europe Standard Time',
    'Australia/Sydney': 'AUS Eastern Standard Time',
    UTC: 'UTC',
    'Etc/UTC': 'UTC',
};

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const IANA_TIMEZONE_RE = /^[A-Za-z][A-Za-z0-9_+-]{0,31}(?:\/[A-Za-z0-9_+-]{1,32}){0,2}$/;
const LOCALE_RE = /^[a-z]{2,3}(?:[_-][A-Z0-9]{2,4})?(?:\.[A-Za-z0-9_-]{1,24})?$/;
const BROWSER_LANG_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3}$/;
const HOSTNAME_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const NO_PROXY_RE = /^[A-Za-z0-9._:,;/*\[\]-]{0,512}$/;
const PROXY_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const TAILSCALE_NODE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const TAILSCALE_AUTH_KEY_RE = /^[A-Za-z0-9._:-]{1,256}$/;
const CLOUDFLARED_TOKEN_RE = /^[A-Za-z0-9._+=/-]{1,2048}$/;
const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);
const ALLOWED_SERVICE_PROTOCOLS = new Set(['http:', 'https:']);

export class HostNetworkValidationError extends Error {
    readonly code = 'invalid_input';
    constructor(message: string) {
        super(message);
        this.name = 'HostNetworkValidationError';
    }
}

export interface OfflineFrpScriptOptions {
    serverAddr?: string;
    serverPort?: number;
    authToken?: string;
    tlsEnable?: boolean;
    remotePort?: number;
    localPort?: number;
    proxyName?: string;
}

export interface OfflineTailscaleScriptOptions {
    acceptDns?: boolean;
    exitNode?: string;
    authKey?: string;
}

export interface OfflineCloudflaredScriptOptions {
    tunnelToken?: string;
    hostname?: string;
    serviceUrl?: string;
}

export interface OfflineHostHardeningScriptInput {
    platform: HostScriptPlatform;
    regionPreset?: HostRegionPreset | 'uk';
    timezone?: string;
    locale?: string;
    browserLang?: string;
    dnsMode?: HostDnsMode;
    dnsServers?: string[];
    disableIpv6?: boolean;
    disableLocationServices?: boolean;
    proxyUrl?: string;
    noProxy?: string;
    tunnelProvider?: HostTunnelProvider;
    frp?: OfflineFrpScriptOptions;
    tailscale?: OfflineTailscaleScriptOptions;
    cloudflared?: OfflineCloudflaredScriptOptions;
    machineLabel?: string;
}

export interface GeneratedHostHardeningScript {
    platform: HostScriptPlatform;
    targetPlatform: HostScriptPlatform;
    filename: string;
    shell: 'bash' | 'powershell';
    requiresAdmin: true;
    content: string;
    summarySteps: string[];
    warnings: string[];
}

export function hasControlChars(value: string): boolean {
    return CONTROL_CHAR_RE.test(value);
}

export function isValidIanaTimezone(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 64 || hasControlChars(trimmed)) return false;
    if (trimmed.includes('..') || trimmed.startsWith('/') || trimmed.endsWith('/')) return false;
    return IANA_TIMEZONE_RE.test(trimmed);
}

export function isValidLocale(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 36 || hasControlChars(trimmed)) return false;
    return LOCALE_RE.test(trimmed);
}

export function isValidBrowserLang(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 32 || hasControlChars(trimmed)) return false;
    return BROWSER_LANG_RE.test(trimmed);
}

export function isValidDnsIp(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || hasControlChars(trimmed)) return false;
    return isIP(trimmed) !== 0;
}

export function isValidHostOrIp(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 253 || hasControlChars(trimmed)) return false;
    if (isIP(trimmed) !== 0) return true;
    return HOSTNAME_RE.test(trimmed);
}

export function isValidPort(value: number): boolean {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

export function isValidProxyUrl(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 512 || hasControlChars(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        return ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol) && Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

export function isValidHttpUrl(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 512 || hasControlChars(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        return ALLOWED_SERVICE_PROTOCOLS.has(parsed.protocol) && Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

export function isValidNoProxy(value: string): boolean {
    if (value.length > 512 || hasControlChars(value)) return false;
    return NO_PROXY_RE.test(value);
}

export function isValidSecretToken(value: string, maxLen = 256): boolean {
    if (!value || value.length > maxLen || hasControlChars(value)) return false;
    return true;
}

export function isValidProxyName(value: string): boolean {
    const trimmed = value.trim();
    return Boolean(trimmed) && PROXY_NAME_RE.test(trimmed);
}

export function isValidTailscaleNode(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 128 || hasControlChars(trimmed)) return false;
    return isIP(trimmed) !== 0 || TAILSCALE_NODE_RE.test(trimmed);
}

export function isValidTailscaleAuthKey(value: string): boolean {
    const trimmed = value.trim();
    return Boolean(trimmed) && TAILSCALE_AUTH_KEY_RE.test(trimmed);
}

export function isValidCloudflaredToken(value: string): boolean {
    const trimmed = value.trim();
    return Boolean(trimmed) && CLOUDFLARED_TOKEN_RE.test(trimmed);
}

/** Strict POSIX single-quote escaping: rejects all control characters including CR/LF/NUL. */
export function shellQuote(value: string): string {
    if (hasControlChars(value)) {
        throw new HostNetworkValidationError('输入包含非法控制字符或换行符 / Input contains disallowed control characters.');
    }
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Strict PowerShell single-quote escaping: rejects all control characters including CR/LF/NUL. */
export function psQuote(value: string): string {
    if (hasControlChars(value)) {
        throw new HostNetworkValidationError('输入包含非法控制字符或换行符 / Input contains disallowed control characters.');
    }
    // PowerShell also ends a single-quoted string at the typographic single quotes
    // U+2018, U+2019, U+201A and U+201B; double every one of them, like the ASCII quote.
    return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;
}

/** Safe TOML basic string serializer: rejects control chars so single-line TOML cannot be broken. */
export function tomlString(value: string): string {
    if (hasControlChars(value)) {
        throw new HostNetworkValidationError('配置项包含非法控制字符或换行符 / TOML value contains control characters.');
    }
    return JSON.stringify(value);
}

function deriveBrowserLangFromLocale(locale: string): string {
    const base = locale.split('.')[0]?.replace(/_/g, '-') ?? '';
    return isValidBrowserLang(base) ? base : 'en-US';
}

function deriveAppleLocale(locale: string): string {
    const base = locale.split('.')[0]?.replace(/-/g, '_') ?? '';
    return base || 'en_US';
}

function sanitizeProxyName(raw?: string): string {
    const cleaned = (raw ?? '')
        .trim()
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    return cleaned && PROXY_NAME_RE.test(cleaned) ? cleaned : 'yulor-host';
}

interface NormalizedScriptConfig {
    platform: HostScriptPlatform;
    timezone: string;
    locale: string;
    browserLang: string;
    dnsMode: HostDnsMode;
    dnsServers: string[];
    disableIpv6: boolean;
    disableLocationServices: boolean;
    proxyUrl: string;
    noProxy: string;
    tunnelProvider: HostTunnelProvider;
    frp: {
        serverAddr: string;
        serverPort: number;
        authToken: string;
        tlsEnable: boolean;
        remotePort: number;
        localPort: number;
        proxyName: string;
    };
    tailscale: {
        acceptDns: boolean;
        exitNode: string;
        authKey: string;
    };
    cloudflared: {
        tunnelToken: string;
        hostname: string;
        serviceUrl: string;
    };
}

function normalizeAndValidateInput(input: OfflineHostHardeningScriptInput): {
    config: NormalizedScriptConfig;
    warnings: string[];
} {
    if (input.platform !== 'darwin' && input.platform !== 'linux' && input.platform !== 'win32') {
        throw new HostNetworkValidationError('不支持的目标操作系统平台，仅支持 darwin / linux / win32');
    }

    const warnings: string[] = [];
    const normalizedRegion = normalizeRegionPreset(input.regionPreset);
    const presetSpec =
        normalizedRegion !== 'auto' && normalizedRegion !== 'custom'
            ? HOST_REGION_PRESETS[normalizedRegion]
            : undefined;

    const timezone = (input.timezone?.trim() || presetSpec?.timezone || '').trim();
    if (timezone && !isValidIanaTimezone(timezone)) {
        throw new HostNetworkValidationError(`无效的 IANA 时区格式: ${timezone}`);
    }

    const locale = (input.locale?.trim() || presetSpec?.locale || '').trim();
    if (locale && !isValidLocale(locale)) {
        throw new HostNetworkValidationError(`无效的 Locale 格式: ${locale}`);
    }

    const browserLang = (
        input.browserLang?.trim()
        || presetSpec?.browserLang
        || (locale ? deriveBrowserLangFromLocale(locale) : '')
    ).trim();
    if (browserLang && !isValidBrowserLang(browserLang)) {
        throw new HostNetworkValidationError(`无效的语言标签格式: ${browserLang}`);
    }

    const dnsMode: HostDnsMode = input.dnsMode ?? 'proxy_local';
    if (!['proxy_local', 'encrypted_public', 'custom'].includes(dnsMode)) {
        throw new HostNetworkValidationError(`不支持的 DNS 模式: ${dnsMode}`);
    }

    const rawDns = Array.isArray(input.dnsServers) ? input.dnsServers : [];
    if (rawDns.length > 8) {
        throw new HostNetworkValidationError('DNS 服务器数量不能超过 8 个');
    }
    const dnsServers: string[] = [];
    for (const raw of rawDns) {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (!trimmed) continue;
        if (!isValidDnsIp(trimmed)) {
            throw new HostNetworkValidationError(`无效的 DNS IP 地址: ${trimmed}`);
        }
        if (!dnsServers.includes(trimmed)) {
            dnsServers.push(trimmed);
        }
    }

    const effectiveDnsServers =
        dnsMode === 'encrypted_public'
            ? (dnsServers.length > 0 ? dnsServers : [...ENCRYPTED_PUBLIC_DNS_SERVERS])
            : dnsServers;

    if (dnsMode === 'custom' && effectiveDnsServers.length === 0) {
        throw new HostNetworkValidationError('自定义 DNS 模式至少需要提供一个合法的 DNS IP 地址');
    }

    const proxyUrl = (input.proxyUrl ?? '').trim();
    if (proxyUrl && !isValidProxyUrl(proxyUrl)) {
        throw new HostNetworkValidationError('无效的代理地址（仅支持 http / https / socks5 / socks5h URL）');
    }

    const noProxy = (input.noProxy ?? '').trim().replace(/\s*,\s*/g, ',');
    if (noProxy && !isValidNoProxy(noProxy)) {
        throw new HostNetworkValidationError('NO_PROXY 白名单包含非法字符');
    }

    const tunnelProvider: HostTunnelProvider = input.tunnelProvider ?? 'none';
    if (!['none', 'frp', 'tailscale', 'cloudflared'].includes(tunnelProvider)) {
        throw new HostNetworkValidationError(`不支持的内网穿透方案: ${tunnelProvider}`);
    }

    const frpServerAddr = (input.frp?.serverAddr ?? '').trim();
    const frpServerPort = input.frp?.serverPort ?? 7000;
    const frpAuthToken = (input.frp?.authToken ?? '').trim();
    const frpTlsEnable = input.frp?.tlsEnable !== false;
    const frpRemotePort = input.frp?.remotePort ?? 60022;
    const frpLocalPort = input.frp?.localPort ?? 22;
    const frpProxyName = input.frp?.proxyName?.trim()
        ? input.frp.proxyName.trim()
        : sanitizeProxyName(input.machineLabel);

    if (tunnelProvider === 'frp') {
        if (!frpServerAddr) {
            throw new HostNetworkValidationError('FRP 穿透需要填写中转服务器地址（serverAddr）');
        }
        if (!isValidHostOrIp(frpServerAddr)) {
            throw new HostNetworkValidationError(`无效的 FRP 服务器地址: ${frpServerAddr}`);
        }
        if (!isValidPort(frpServerPort)) {
            throw new HostNetworkValidationError('FRP 服务器端口必须在 1–65535 之间');
        }
        if (!isValidPort(frpRemotePort)) {
            throw new HostNetworkValidationError('FRP 远程映射端口必须在 1–65535 之间');
        }
        if (!isValidPort(frpLocalPort)) {
            throw new HostNetworkValidationError('FRP 本地端口必须在 1–65535 之间');
        }
        if (frpAuthToken && !isValidSecretToken(frpAuthToken, 256)) {
            throw new HostNetworkValidationError('FRP authToken 包含非法控制字符或超过 256 字符');
        }
        if (!isValidProxyName(frpProxyName)) {
            throw new HostNetworkValidationError('FRP 代理名称仅支持字母、数字、点、下划线与连字符');
        }
        if (!frpAuthToken) {
            warnings.push('FRP authToken 为空，脚本将生成无鉴权配置，建议在公司默认中转配置中设置鉴权令牌。');
        }
    }

    const tailscaleAcceptDns = input.tailscale?.acceptDns ?? false;
    const tailscaleExitNode = (input.tailscale?.exitNode ?? '').trim();
    const tailscaleAuthKey = (input.tailscale?.authKey ?? '').trim();
    if (tunnelProvider === 'tailscale') {
        if (tailscaleExitNode && !isValidTailscaleNode(tailscaleExitNode)) {
            throw new HostNetworkValidationError(`无效的 Tailscale Exit Node: ${tailscaleExitNode}`);
        }
        if (tailscaleAuthKey && !isValidTailscaleAuthKey(tailscaleAuthKey)) {
            throw new HostNetworkValidationError('Tailscale Auth Key 格式无效');
        }
    }

    const cfToken = (input.cloudflared?.tunnelToken ?? '').trim();
    const cfHostname = (input.cloudflared?.hostname ?? '').trim();
    const cfServiceUrl = (input.cloudflared?.serviceUrl ?? '').trim();
    if (tunnelProvider === 'cloudflared') {
        if (cfToken && !isValidCloudflaredToken(cfToken)) {
            throw new HostNetworkValidationError('Cloudflare Tunnel Token 格式无效');
        }
        if (cfHostname && !isValidHostOrIp(cfHostname)) {
            throw new HostNetworkValidationError(`无效的 Cloudflare Tunnel 域名: ${cfHostname}`);
        }
        if (cfServiceUrl && !isValidHttpUrl(cfServiceUrl)) {
            throw new HostNetworkValidationError('Cloudflare Tunnel Service URL 仅支持 http:// 或 https:// 地址');
        }
        if (!cfToken && !cfHostname) {
            warnings.push('未提供 Cloudflare Tunnel Token，脚本仅安装 cloudflared 并输出登录指引。');
        }
    }

    return {
        config: {
            platform: input.platform,
            timezone,
            locale,
            browserLang,
            dnsMode,
            dnsServers: effectiveDnsServers,
            disableIpv6: input.disableIpv6 === true,
            disableLocationServices: input.disableLocationServices !== false,
            proxyUrl,
            noProxy,
            tunnelProvider,
            frp: {
                serverAddr: frpServerAddr,
                serverPort: frpServerPort,
                authToken: frpAuthToken,
                tlsEnable: frpTlsEnable,
                remotePort: frpRemotePort,
                localPort: frpLocalPort,
                proxyName: frpProxyName,
            },
            tailscale: {
                acceptDns: tailscaleAcceptDns,
                exitNode: tailscaleExitNode,
                authKey: tailscaleAuthKey,
            },
            cloudflared: {
                tunnelToken: cfToken,
                hostname: cfHostname,
                serviceUrl: cfServiceUrl,
            },
        },
        warnings,
    };
}

function buildFrpcToml(frp: NormalizedScriptConfig['frp']): string {
    const lines: string[] = [
        '# Managed by Yulor Host Network & Anti-Risk Setup',
        `serverAddr = ${tomlString(frp.serverAddr)}`,
        `serverPort = ${frp.serverPort}`,
        `transport.tls.enable = ${frp.tlsEnable ? 'true' : 'false'}`,
    ];
    if (frp.authToken) {
        lines.push('auth.method = "token"');
        lines.push(`auth.token = ${tomlString(frp.authToken)}`);
    }
    lines.push(
        '',
        '[[proxies]]',
        `name = ${tomlString(frp.proxyName)}`,
        'type = "tcp"',
        'localIP = "127.0.0.1"',
        `localPort = ${frp.localPort}`,
        `remotePort = ${frp.remotePort}`,
    );
    return lines.join('\n');
}

function generateDarwinScript(config: NormalizedScriptConfig): string {
    const lines: string[] = [
        '#!/usr/bin/env bash',
        '# Yulor Host Network & Anti-Risk Hardening Script (macOS)',
        '# Run with: sudo bash yulor-host-hardening-macos.sh',
        'set -euo pipefail',
        '',
        'if [ "$(id -u)" -ne 0 ]; then',
        '  echo "[Yulor] Please run this script with sudo (root privileges required)." >&2',
        '  exit 1',
        'fi',
        '',
        'echo "[Yulor] Starting macOS host network & anti-risk hardening..."',
        '',
        '# === 1. Timezone & Locale Alignment ===',
    ];

    if (config.timezone) {
        lines.push(
            `echo ${shellQuote(`[1/4] Setting timezone to ${config.timezone}...`)}`,
            `systemsetup -settimezone ${shellQuote(config.timezone)} || true`,
        );
    } else {
        lines.push('echo "[1/4] Timezone not overridden (kept system default)."');
    }

    if (config.locale) {
        const appleLocale = deriveAppleLocale(config.locale);
        lines.push(
            `defaults write NSGlobalDomain AppleLocale -string ${shellQuote(appleLocale)}`,
        );
    }
    if (config.browserLang) {
        lines.push(
            `defaults write NSGlobalDomain AppleLanguages -array ${shellQuote(config.browserLang)}`,
        );
    }

    lines.push('', '# === 2. Disable OS Location Services & Auto-Timezone ===');
    if (config.disableLocationServices) {
        lines.push(
            'echo "[2/4] Disabling macOS Location Services & automatic timezone..."',
            'defaults write /var/db/locationd/Library/Preferences/ByHost/com.apple.locationd LocationServicesEnabled -int 0 || true',
            'defaults write /Library/Preferences/com.apple.timezone.auto Active -bool false || true',
            'killall locationd >/dev/null 2>&1 || true',
        );
    } else {
        lines.push('echo "[2/4] Skipping OS Location Services change (disabled in profile)."');
    }

    lines.push('', '# === 3. DNS Anti-Leak, IPv6 & Proxy Environment ===');
    lines.push(
        'ACTIVE_SERVICES=()',
        'while IFS= read -r svc; do',
        '  svc="${svc#\\*}"',
        '  [ -n "$svc" ] && ACTIVE_SERVICES+=("$svc")',
        'done < <(networksetup -listallnetworkservices | tail -n +2)',
    );

    if (config.dnsServers.length > 0) {
        const quotedDns = config.dnsServers.map(shellQuote).join(' ');
        lines.push(
            `echo ${shellQuote(`[3/4] Applying anti-leak DNS servers (${config.dnsServers.join(', ')})...`)}`,
            'for svc in "${ACTIVE_SERVICES[@]}"; do',
            `  networksetup -setdnsservers "$svc" ${quotedDns} >/dev/null 2>&1 || true`,
            'done',
            'dscacheutil -flushcache || true',
            'killall -HUP mDNSResponder >/dev/null 2>&1 || true',
        );
    } else if (config.dnsMode === 'proxy_local') {
        lines.push(
            'echo "[3/4] DNS mode = proxy_local: keeping local proxy / TUN fake-ip DNS untouched."',
            'echo "      Ensure your local proxy handles DNS resolution to prevent ISP DNS leaks."',
        );
    } else {
        lines.push('echo "[3/4] DNS mode = system: leaving OS DNS settings unchanged."');
    }

    if (config.disableIpv6) {
        lines.push(
            'echo "[3/4] Disabling IPv6 across active macOS network services..."',
            'for svc in "${ACTIVE_SERVICES[@]}"; do',
            '  networksetup -setv6off "$svc" >/dev/null 2>&1 || true',
            'done',
        );
    }

    if (config.proxyUrl || config.noProxy) {
        lines.push(
            'mkdir -p /etc/yulor',
            'umask 077',
            'cat <<\'YULOR_PROXY_ENV_EOF\' > /etc/yulor/host-proxy.env',
        );
        if (config.proxyUrl) {
            lines.push(
                `export HTTP_PROXY=${shellQuote(config.proxyUrl)}`,
                `export HTTPS_PROXY=${shellQuote(config.proxyUrl)}`,
                `export ALL_PROXY=${shellQuote(config.proxyUrl)}`,
            );
        }
        if (config.noProxy) {
            lines.push(`export NO_PROXY=${shellQuote(config.noProxy)}`);
        }
        lines.push(
            'YULOR_PROXY_ENV_EOF',
            'chmod 600 /etc/yulor/host-proxy.env',
            'echo "[3/4] Wrote proxy environment file to /etc/yulor/host-proxy.env"',
        );
    }

    lines.push('', '# === 4. Intranet Tunnel Setup ===');
    if (config.tunnelProvider === 'frp') {
        const toml = buildFrpcToml(config.frp);
        lines.push(
            'echo "[4/4] Configuring FRP client (frpc)..."',
            'mkdir -p /etc/yulor',
            'umask 077',
            'cat <<\'YULOR_FRPC_TOML_EOF\' > /etc/yulor/frpc.toml',
            toml,
            'YULOR_FRPC_TOML_EOF',
            'chmod 600 /etc/yulor/frpc.toml',
            'FRPC_BIN="$(command -v frpc || echo /opt/homebrew/bin/frpc)"',
            'if [ ! -x "$FRPC_BIN" ] && [ -x /usr/local/bin/frpc ]; then FRPC_BIN=/usr/local/bin/frpc; fi',
            'if [ ! -x "$FRPC_BIN" ]; then',
            '  echo "[Yulor] frpc binary not found. Install via: brew install frpc" >&2',
            'else',
            '  cat <<YULOR_PLIST_EOF > /Library/LaunchDaemons/com.yulor.frpc.plist',
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
            '<plist version="1.0"><dict>',
            '  <key>Label</key><string>com.yulor.frpc</string>',
            '  <key>ProgramArguments</key><array>',
            '    <string>${FRPC_BIN}</string>',
            '    <string>-c</string>',
            '    <string>/etc/yulor/frpc.toml</string>',
            '  </array>',
            '  <key>RunAtLoad</key><true/>',
            '  <key>KeepAlive</key><true/>',
            '  <key>StandardOutPath</key><string>/var/log/yulor-frpc.log</string>',
            '  <key>StandardErrorPath</key><string>/var/log/yulor-frpc.err.log</string>',
            '</dict></plist>',
            'YULOR_PLIST_EOF',
            '  launchctl bootout system /Library/LaunchDaemons/com.yulor.frpc.plist >/dev/null 2>&1 || true',
            '  launchctl bootstrap system /Library/LaunchDaemons/com.yulor.frpc.plist',
            '  echo "[4/4] Yulor frpc LaunchDaemon started."',
            'fi',
        );
    } else if (config.tunnelProvider === 'tailscale') {
        const upArgs: string[] = [
            `--accept-dns=${config.tailscale.acceptDns ? 'true' : 'false'}`,
        ];
        if (config.tailscale.exitNode) {
            upArgs.push(`--exit-node=${shellQuote(config.tailscale.exitNode)}`);
        }
        if (config.tailscale.authKey) {
            upArgs.push(`--auth-key=${shellQuote(config.tailscale.authKey)}`);
        }
        lines.push(
            'echo "[4/4] Configuring Tailscale tunnel..."',
            'if ! command -v tailscale >/dev/null 2>&1; then',
            '  echo "[Yulor] Tailscale CLI not found. Install Tailscale from https://tailscale.com/download/mac" >&2',
            'else',
            `  tailscale up ${upArgs.join(' ')}`,
            'fi',
        );
    } else if (config.tunnelProvider === 'cloudflared') {
        lines.push(
            'echo "[4/4] Configuring Cloudflare Tunnel (cloudflared)..."',
            'if ! command -v cloudflared >/dev/null 2>&1; then',
            '  echo "[Yulor] cloudflared not found. Install via: brew install cloudflared" >&2',
            'else',
        );
        if (config.cloudflared.tunnelToken) {
            lines.push(`  cloudflared service install ${shellQuote(config.cloudflared.tunnelToken)}`);
        } else {
            lines.push(
                '  echo "[Yulor] No tunnel token provided; run cloudflared tunnel login to authenticate interactively."',
            );
            if (config.cloudflared.hostname) {
                lines.push(`  echo ${shellQuote(`[Yulor] Target hostname: ${config.cloudflared.hostname}`)}`);
            }
            if (config.cloudflared.serviceUrl) {
                lines.push(`  echo ${shellQuote(`[Yulor] Target service URL: ${config.cloudflared.serviceUrl}`)}`);
            }
        }
        lines.push('fi');
    } else {
        lines.push('echo "[4/4] Tunnel provider = none: skipped intranet tunnel setup."');
    }

    lines.push('', 'echo "[Yulor] macOS host hardening complete."');
    return `${lines.join('\n')}\n`;
}

function generateLinuxScript(config: NormalizedScriptConfig): string {
    const lines: string[] = [
        '#!/usr/bin/env bash',
        '# Yulor Host Network & Anti-Risk Hardening Script (Linux)',
        '# Run with: sudo bash yulor-host-hardening-linux.sh',
        'set -euo pipefail',
        '',
        'if [ "$(id -u)" -ne 0 ]; then',
        '  echo "[Yulor] Please run this script as root (sudo)." >&2',
        '  exit 1',
        'fi',
        '',
        'echo "[Yulor] Starting Linux host network & anti-risk hardening..."',
        '',
        '# === 1. Timezone & Locale Alignment ===',
    ];

    if (config.timezone) {
        lines.push(
            `echo ${shellQuote(`[1/4] Setting timezone to ${config.timezone}...`)}`,
            'if command -v timedatectl >/dev/null 2>&1; then',
            `  timedatectl set-timezone ${shellQuote(config.timezone)}`,
            'else',
            `  ln -snf ${shellQuote(`/usr/share/zoneinfo/${config.timezone}`)} /etc/localtime`,
            `  printf '%s\\n' ${shellQuote(config.timezone)} > /etc/timezone`,
            'fi',
        );
    } else {
        lines.push('echo "[1/4] Timezone not overridden (kept system default)."');
    }

    if (config.locale) {
        lines.push(
            `echo ${shellQuote(`[1/4] Setting system locale to ${config.locale}...`)}`,
            'if command -v localectl >/dev/null 2>&1; then',
            `  localectl set-locale ${shellQuote(`LANG=${config.locale}`)} || true`,
            'fi',
            `printf 'LANG=%s\\n' ${shellQuote(config.locale)} > /etc/default/locale`,
        );
    }

    lines.push('', '# === 2. Disable OS Location Services ===');
    if (config.disableLocationServices) {
        lines.push(
            'echo "[2/4] Disabling geoclue location service if present..."',
            'if command -v systemctl >/dev/null 2>&1; then',
            '  systemctl disable --now geoclue.service >/dev/null 2>&1 || true',
            '  systemctl mask geoclue.service >/dev/null 2>&1 || true',
            'fi',
        );
    } else {
        lines.push('echo "[2/4] Skipping OS Location Services change (disabled in profile)."');
    }

    lines.push('', '# === 3. DNS Anti-Leak, IPv6 & Proxy Environment ===');
    if (config.dnsServers.length > 0) {
        const joinedDns = config.dnsServers.join(' ');
        const dotSetting = config.dnsMode === 'encrypted_public' ? 'DNSOverTLS=opportunistic' : 'DNSOverTLS=no';
        lines.push(
            `echo ${shellQuote(`[3/4] Applying anti-leak DNS servers (${config.dnsServers.join(', ')})...`)}`,
            'if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet systemd-resolved; then',
            '  mkdir -p /etc/systemd/resolved.conf.d',
            '  cat <<\'YULOR_DNS_EOF\' > /etc/systemd/resolved.conf.d/99-yulor-dns.conf',
            '[Resolve]',
            `DNS=${joinedDns}`,
            dotSetting,
            'YULOR_DNS_EOF',
            '  systemctl restart systemd-resolved',
            'else',
            '  [ -f /etc/resolv.conf ] && cp -n /etc/resolv.conf /etc/resolv.conf.yulor.bak || true',
            '  cat <<\'YULOR_RESOLV_EOF\' > /etc/resolv.conf',
            ...config.dnsServers.map((ip) => `nameserver ${ip}`),
            'YULOR_RESOLV_EOF',
            'fi',
        );
    } else if (config.dnsMode === 'proxy_local') {
        lines.push(
            'echo "[3/4] DNS mode = proxy_local: keeping local proxy / TUN DNS intact."',
        );
    } else {
        lines.push('echo "[3/4] DNS mode = system: leaving OS DNS settings unchanged."');
    }

    if (config.disableIpv6) {
        lines.push(
            'echo "[3/4] Disabling IPv6 via sysctl..."',
            'mkdir -p /etc/sysctl.d',
            'cat <<\'YULOR_IPV6_EOF\' > /etc/sysctl.d/99-yulor-disable-ipv6.conf',
            'net.ipv6.conf.all.disable_ipv6 = 1',
            'net.ipv6.conf.default.disable_ipv6 = 1',
            'net.ipv6.conf.lo.disable_ipv6 = 0',
            'YULOR_IPV6_EOF',
            'sysctl --system >/dev/null 2>&1 || sysctl -p /etc/sysctl.d/99-yulor-disable-ipv6.conf',
        );
    }

    if (config.proxyUrl || config.noProxy) {
        lines.push(
            'mkdir -p /etc/yulor',
            'umask 077',
            'cat <<\'YULOR_PROXY_ENV_EOF\' > /etc/yulor/host-proxy.env',
        );
        if (config.proxyUrl) {
            lines.push(
                `export HTTP_PROXY=${shellQuote(config.proxyUrl)}`,
                `export HTTPS_PROXY=${shellQuote(config.proxyUrl)}`,
                `export ALL_PROXY=${shellQuote(config.proxyUrl)}`,
            );
        }
        if (config.noProxy) {
            lines.push(`export NO_PROXY=${shellQuote(config.noProxy)}`);
        }
        lines.push(
            'YULOR_PROXY_ENV_EOF',
            'chmod 600 /etc/yulor/host-proxy.env',
            'echo "[3/4] Wrote proxy environment file to /etc/yulor/host-proxy.env"',
        );
    }

    lines.push('', '# === 4. Intranet Tunnel Setup ===');
    if (config.tunnelProvider === 'frp') {
        const toml = buildFrpcToml(config.frp);
        lines.push(
            'echo "[4/4] Configuring FRP client (frpc)..."',
            'mkdir -p /etc/yulor',
            'umask 077',
            'cat <<\'YULOR_FRPC_TOML_EOF\' > /etc/yulor/frpc.toml',
            toml,
            'YULOR_FRPC_TOML_EOF',
            'chmod 600 /etc/yulor/frpc.toml',
            'FRPC_BIN="$(command -v frpc || echo /usr/local/bin/frpc)"',
            'if [ ! -x "$FRPC_BIN" ]; then',
            '  echo "[Yulor] frpc binary not found at $FRPC_BIN. Install frpc and restart yulor-frpc.service." >&2',
            'fi',
            'if command -v systemctl >/dev/null 2>&1; then',
            '  cat <<YULOR_SVC_EOF > /etc/systemd/system/yulor-frpc.service',
            '[Unit]',
            'Description=Yulor FRP Client Tunnel',
            'After=network-online.target',
            'Wants=network-online.target',
            '',
            '[Service]',
            'Type=simple',
            'ExecStart=${FRPC_BIN} -c /etc/yulor/frpc.toml',
            'Restart=always',
            'RestartSec=5',
            '',
            '[Install]',
            'WantedBy=multi-user.target',
            'YULOR_SVC_EOF',
            '  systemctl daemon-reload',
            '  if [ -x "$FRPC_BIN" ]; then',
            '    systemctl enable --now yulor-frpc.service',
            '    echo "[4/4] yulor-frpc.service enabled and started."',
            '  fi',
            'fi',
        );
    } else if (config.tunnelProvider === 'tailscale') {
        const upArgs: string[] = [
            `--accept-dns=${config.tailscale.acceptDns ? 'true' : 'false'}`,
        ];
        if (config.tailscale.exitNode) {
            upArgs.push(`--exit-node=${shellQuote(config.tailscale.exitNode)}`);
        }
        if (config.tailscale.authKey) {
            upArgs.push(`--auth-key=${shellQuote(config.tailscale.authKey)}`);
        }
        lines.push(
            'echo "[4/4] Configuring Tailscale tunnel..."',
            'if ! command -v tailscale >/dev/null 2>&1; then',
            '  echo "[Yulor] Tailscale not installed. Install via https://tailscale.com/download/linux" >&2',
            'else',
            `  tailscale up ${upArgs.join(' ')}`,
            'fi',
        );
    } else if (config.tunnelProvider === 'cloudflared') {
        lines.push(
            'echo "[4/4] Configuring Cloudflare Tunnel (cloudflared)..."',
            'if ! command -v cloudflared >/dev/null 2>&1; then',
            '  echo "[Yulor] cloudflared not installed. Download from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/" >&2',
            'else',
        );
        if (config.cloudflared.tunnelToken) {
            lines.push(`  cloudflared service install ${shellQuote(config.cloudflared.tunnelToken)}`);
        } else {
            lines.push(
                '  echo "[Yulor] No tunnel token provided; run cloudflared tunnel login to authenticate."',
            );
            if (config.cloudflared.hostname) {
                lines.push(`  echo ${shellQuote(`[Yulor] Target hostname: ${config.cloudflared.hostname}`)}`);
            }
            if (config.cloudflared.serviceUrl) {
                lines.push(`  echo ${shellQuote(`[Yulor] Target service URL: ${config.cloudflared.serviceUrl}`)}`);
            }
        }
        lines.push('fi');
    } else {
        lines.push('echo "[4/4] Tunnel provider = none: skipped intranet tunnel setup."');
    }

    lines.push('', 'echo "[Yulor] Linux host hardening complete."');
    return `${lines.join('\n')}\n`;
}

function generateWindowsScript(config: NormalizedScriptConfig, warnings: string[]): string {
    const lines: string[] = [
        '#Requires -RunAsAdministrator',
        '# Yulor Host Network & Anti-Risk Hardening Script (Windows PowerShell)',
        '# Run in an elevated PowerShell prompt: powershell -ExecutionPolicy Bypass -File yulor-host-hardening-windows.ps1',
        '$ErrorActionPreference = \'Stop\'',
        '',
        'Write-Host \'[Yulor] Starting Windows host network & anti-risk hardening...\'',
        '',
        '# === 1. Timezone & Locale Alignment ===',
    ];

    if (config.timezone) {
        const winTz = IANA_TO_WINDOWS_TZ[config.timezone];
        if (winTz) {
            lines.push(
                `Write-Host ${psQuote(`[1/4] Setting Windows timezone to ${winTz} (${config.timezone})...`)}`,
                `tzutil /s ${psQuote(winTz)}`,
            );
        } else {
            warnings.push(`Windows 时区映射未内置 "${config.timezone}"，脚本中已保留手动 tzutil 提示。`);
            lines.push(
                `Write-Warning ${psQuote(`[1/4] No built-in Windows tzutil mapping for IANA zone ${config.timezone}. Run 'tzutil /l' and set manually.`)}`,
            );
        }
    } else {
        lines.push('Write-Host \'[1/4] Timezone not overridden (kept system default).\'');
    }

    if (config.browserLang) {
        lines.push(
            `Write-Host ${psQuote(`[1/4] Aligning Windows culture & language to ${config.browserLang}...`)}`,
            `Set-Culture -CultureInfo ${psQuote(config.browserLang)}`,
            `Set-WinSystemLocale -SystemLocale ${psQuote(config.browserLang)}`,
            `Set-WinUserLanguageList -LanguageList ${psQuote(config.browserLang)} -Force`,
        );
    }

    lines.push('', '# === 2. Disable OS Location Services & Auto-Timezone ===');
    if (config.disableLocationServices) {
        lines.push(
            'Write-Host \'[2/4] Disabling Windows Location Services & Auto Time Zone Updater...\'',
            '$locKey = \'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location\'',
            'if (-not (Test-Path $locKey)) { New-Item -Path $locKey -Force | Out-Null }',
            'Set-ItemProperty -Path $locKey -Name \'Value\' -Value \'Deny\'',
            'foreach ($svc in @(\'lfsvc\', \'tzautoupdate\')) {',
            '  $serviceObj = Get-Service -Name $svc -ErrorAction SilentlyContinue',
            '  if ($serviceObj) {',
            '    Stop-Service -Name $svc -Force -ErrorAction SilentlyContinue',
            '    Set-Service -Name $svc -StartupType Disabled -ErrorAction SilentlyContinue',
            '  }',
            '}',
        );
    } else {
        lines.push('Write-Host \'[2/4] Skipping OS Location Services change (disabled in profile).\'');
    }

    lines.push('', '# === 3. DNS Anti-Leak, IPv6 & Proxy Environment ===');
    if (config.dnsServers.length > 0) {
        const psDnsList = config.dnsServers.map(psQuote).join(', ');
        lines.push(
            `Write-Host ${psQuote(`[3/4] Applying anti-leak DNS servers (${config.dnsServers.join(', ')})...`)}`,
            `$dnsServers = @(${psDnsList})`,
            'Get-NetAdapter | Where-Object { $_.Status -eq \'Up\' } | ForEach-Object {',
            '  Set-DnsClientServerAddress -InterfaceIndex $_.ifIndex -ServerAddresses $dnsServers -ErrorAction SilentlyContinue',
            '}',
            'Clear-DnsClientCache',
        );
    } else if (config.dnsMode === 'proxy_local') {
        lines.push(
            'Write-Host \'[3/4] DNS mode = proxy_local: keeping local proxy / TUN DNS intact.\'',
        );
    } else {
        lines.push('Write-Host \'[3/4] DNS mode = system: leaving OS DNS settings unchanged.\'');
    }

    if (config.disableIpv6) {
        lines.push(
            'Write-Host \'[3/4] Disabling IPv6 binding across network adapters...\'',
            'Disable-NetAdapterBinding -Name \'*\' -ComponentID \'ms_tcpip6\' -ErrorAction SilentlyContinue',
        );
    }

    if (config.proxyUrl) {
        lines.push(
            'Write-Host \'[3/4] Setting machine proxy environment variables...\'',
            `[Environment]::SetEnvironmentVariable('HTTP_PROXY', ${psQuote(config.proxyUrl)}, 'Machine')`,
            `[Environment]::SetEnvironmentVariable('HTTPS_PROXY', ${psQuote(config.proxyUrl)}, 'Machine')`,
            `[Environment]::SetEnvironmentVariable('ALL_PROXY', ${psQuote(config.proxyUrl)}, 'Machine')`,
        );
    }
    if (config.noProxy) {
        lines.push(
            `[Environment]::SetEnvironmentVariable('NO_PROXY', ${psQuote(config.noProxy)}, 'Machine')`,
        );
    }

    lines.push('', '# === 4. Intranet Tunnel Setup ===');
    if (config.tunnelProvider === 'frp') {
        const toml = buildFrpcToml(config.frp);
        lines.push(
            'Write-Host \'[4/4] Configuring FRP client (frpc)...\'',
            '$yulorDir = \'C:\\ProgramData\\Yulor\'',
            'New-Item -ItemType Directory -Path $yulorDir -Force | Out-Null',
            '$frpcToml = @\'',
            toml,
            '\'@',
            '$frpcConf = Join-Path $yulorDir \'frpc.toml\'',
            'Set-Content -Path $frpcConf -Value $frpcToml -Encoding UTF8',
            'icacls $frpcConf /inheritance:r /grant:r \'Administrators:(R,W)\' \'SYSTEM:(R,W)\' | Out-Null',
            '$frpcCmd = Get-Command frpc.exe -ErrorAction SilentlyContinue',
            'if (-not $frpcCmd) {',
            '  Write-Warning \'[Yulor] frpc.exe not found in PATH. Place frpc.exe in C:\\ProgramData\\Yulor\\ and run: frpc.exe -c C:\\ProgramData\\Yulor\\frpc.toml\'',
            '} else {',
            '  $action = New-ScheduledTaskAction -Execute $frpcCmd.Source -Argument \'-c C:\\ProgramData\\Yulor\\frpc.toml\'',
            '  $trigger = New-ScheduledTaskTrigger -AtStartup',
            '  $principal = New-ScheduledTaskPrincipal -UserId \'SYSTEM\' -LogonType ServiceAccount -RunLevel Highest',
            '  Register-ScheduledTask -TaskName \'YulorFrpcTunnel\' -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null',
            '  Start-ScheduledTask -TaskName \'YulorFrpcTunnel\' -ErrorAction SilentlyContinue',
            '  Write-Host \'[4/4] Scheduled task YulorFrpcTunnel registered and started.\'',
            '}',
        );
    } else if (config.tunnelProvider === 'tailscale') {
        const upArgs: string[] = [
            `--accept-dns=${config.tailscale.acceptDns ? 'true' : 'false'}`,
        ];
        if (config.tailscale.exitNode) {
            upArgs.push(`--exit-node=${psQuote(config.tailscale.exitNode)}`);
        }
        if (config.tailscale.authKey) {
            upArgs.push(`--auth-key=${psQuote(config.tailscale.authKey)}`);
        }
        lines.push(
            'Write-Host \'[4/4] Configuring Tailscale tunnel...\'',
            'if (-not (Get-Command tailscale.exe -ErrorAction SilentlyContinue)) {',
            '  Write-Warning \'[Yulor] tailscale.exe not found. Install from https://tailscale.com/download/windows\'',
            '} else {',
            `  & tailscale.exe up ${upArgs.join(' ')}`,
            '}',
        );
    } else if (config.tunnelProvider === 'cloudflared') {
        lines.push(
            'Write-Host \'[4/4] Configuring Cloudflare Tunnel (cloudflared)...\'',
            'if (-not (Get-Command cloudflared.exe -ErrorAction SilentlyContinue)) {',
            '  Write-Warning \'[Yulor] cloudflared.exe not found. Install via winget install Cloudflare.cloudflared\'',
            '} else {',
        );
        if (config.cloudflared.tunnelToken) {
            lines.push(`  & cloudflared.exe service install ${psQuote(config.cloudflared.tunnelToken)}`);
        } else {
            lines.push(
                '  Write-Host \'[Yulor] No tunnel token provided; run cloudflared.exe tunnel login to authenticate.\'',
            );
            if (config.cloudflared.hostname) {
                lines.push(`  Write-Host ${psQuote(`[Yulor] Target hostname: ${config.cloudflared.hostname}`)}`);
            }
            if (config.cloudflared.serviceUrl) {
                lines.push(`  Write-Host ${psQuote(`[Yulor] Target service URL: ${config.cloudflared.serviceUrl}`)}`);
            }
        }
        lines.push('}');
    } else {
        lines.push('Write-Host \'[4/4] Tunnel provider = none: skipped intranet tunnel setup.\'');
    }

    lines.push('', 'Write-Host \'[Yulor] Windows host hardening complete.\'');
    return `${lines.join('\r\n')}\r\n`;
}

function buildSummarySteps(config: NormalizedScriptConfig): string[] {
    const steps: string[] = [];
    if (config.timezone || config.locale) {
        steps.push(`Align OS timezone (${config.timezone || 'keep'}) & locale (${config.locale || 'keep'})`);
    }
    if (config.disableLocationServices) {
        steps.push('Disable OS location services & automatic timezone');
    }
    if (config.dnsServers.length > 0) {
        steps.push(`Apply anti-leak DNS (${config.dnsServers.join(', ')})`);
    } else if (config.dnsMode === 'proxy_local') {
        steps.push('Preserve local proxy / TUN fake-ip DNS');
    }
    if (config.disableIpv6) {
        steps.push('Disable IPv6 on active interfaces to prevent dual-stack leak');
    }
    if (config.tunnelProvider !== 'none') {
        steps.push(`Configure ${config.tunnelProvider} intranet tunnel`);
    }
    return steps;
}

export function generateOfflineHostHardeningScript(
    input: OfflineHostHardeningScriptInput,
): GeneratedHostHardeningScript {
    const { config, warnings } = normalizeAndValidateInput(input);
    const summarySteps = buildSummarySteps(config);

    if (config.platform === 'darwin') {
        return {
            platform: 'darwin',
            targetPlatform: 'darwin',
            filename: 'yulor-host-hardening-macos.sh',
            shell: 'bash',
            requiresAdmin: true,
            content: generateDarwinScript(config),
            summarySteps,
            warnings,
        };
    }

    if (config.platform === 'linux') {
        return {
            platform: 'linux',
            targetPlatform: 'linux',
            filename: 'yulor-host-hardening-linux.sh',
            shell: 'bash',
            requiresAdmin: true,
            content: generateLinuxScript(config),
            summarySteps,
            warnings,
        };
    }

    return {
        platform: 'win32',
        targetPlatform: 'win32',
        filename: 'yulor-host-hardening-windows.ps1',
        shell: 'powershell',
        requiresAdmin: true,
        content: generateWindowsScript(config, warnings),
        summarySteps,
        warnings,
    };
}
