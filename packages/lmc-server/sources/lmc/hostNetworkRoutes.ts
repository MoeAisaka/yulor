import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError, type AccountRole } from './access/policy';
import {
    generateOfflineHostHardeningScript,
    HOST_REGION_PRESETS,
    HostNetworkValidationError,
    isValidBrowserLang,
    isValidCloudflaredToken,
    isValidDnsIp,
    isValidHostOrIp,
    isValidHttpUrl,
    isValidIanaTimezone,
    isValidLocale,
    isValidNoProxy,
    isValidPort,
    isValidProxyName,
    isValidProxyUrl,
    isValidSecretToken,
    isValidTailscaleAuthKey,
    isValidTailscaleNode,
    normalizeRegionPreset,
    type GeneratedHostHardeningScript,
    type HostDnsMode,
    type HostRegionPreset,
    type HostScriptPlatform,
    type HostTunnelProvider,
} from './hostNetworkScript';

export interface HostNetworkOrgDefaultsStored {
    regionPreset: HostRegionPreset;
    timezone: string;
    locale: string;
    browserLang: string;
    dnsMode: HostDnsMode;
    dnsServers: string[];
    disableIpv6: boolean;
    disableLocationServices: boolean;
    blockBrowserGeolocation: boolean;
    disableWebRtcLeak: boolean;
    injectCliEnv: boolean;
    proxyUrl: string;
    noProxy: string;
    tunnelProvider: HostTunnelProvider;
    frp: {
        serverAddr: string;
        serverPort: number;
        authToken?: string;
        tlsEnable: boolean;
        localPort: number;
    };
    tailscale: {
        acceptDns: boolean;
        exitNode: string;
    };
    cloudflared: {
        hostname: string;
        serviceUrl: string;
    };
    updatedAt: number | null;
    updatedBy: string | null;
}

export interface SanitizedHostNetworkOrgDefaults {
    regionPreset: HostRegionPreset;
    timezone: string;
    locale: string;
    browserLang: string;
    dnsMode: HostDnsMode;
    dnsServers: string[];
    disableIpv6: boolean;
    disableLocationServices: boolean;
    blockBrowserGeolocation: boolean;
    disableWebRtcLeak: boolean;
    injectCliEnv: boolean;
    proxyUrl: string;
    noProxy: string;
    tunnelProvider: HostTunnelProvider;
    frp: {
        serverAddr: string;
        serverPort: number;
        hasAuthToken: boolean;
        tlsEnable: boolean;
        localPort: number;
    };
    tailscale: {
        acceptDns: boolean;
        exitNode: string;
    };
    cloudflared: {
        hostname: string;
        serviceUrl: string;
    };
    updatedAt: number | null;
    updatedBy: string | null;
}

export interface HostNetworkRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string } | null>;
    loadAccount: (userId: string) => Promise<{ id: string; role: AccountRole; enabled: boolean } | null>;
    callMachineHostNetworkRpc: (
        actorUserId: string,
        machineId: string,
        payload: Record<string, unknown>,
        timeoutMs?: number,
    ) => Promise<Record<string, unknown>>;
    onAudit?: (actorId: string, action: string, detail?: Record<string, unknown>) => Promise<void> | void;
}

const REGION_PRESET_INPUT_VALUES = ['auto', 'us-west', 'us-east', 'sg', 'jp', 'gb', 'uk', 'de', 'custom'] as const;
const DNS_MODE_VALUES = ['proxy_local', 'encrypted_public', 'custom'] as const;
const TUNNEL_PROVIDER_VALUES = ['none', 'frp', 'tailscale', 'cloudflared'] as const;
const PLATFORM_VALUES = ['darwin', 'linux', 'win32'] as const;
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';

const machineIdParamSchema = z.object({
    id: z.string().regex(/^[\w-]{1,191}$/),
});

const optionalTrimmedString = (maxLen: number) =>
    z
        .string()
        .max(maxLen)
        .transform((v) => v.trim())
        .optional();

const timezoneSchema = z
    .string()
    .max(64)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidIanaTimezone(v), '无效的 IANA 时区格式');

const localeSchema = z
    .string()
    .max(36)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidLocale(v), '无效的 Locale 格式');

const browserLangSchema = z
    .string()
    .max(32)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidBrowserLang(v), '无效的浏览器语言格式');

const dnsServersSchema = z
    .array(
        z
            .string()
            .max(64)
            .transform((v) => v.trim())
            .refine((v) => v !== '' && isValidDnsIp(v), '无效的 DNS IP 地址'),
    )
    .max(8);

const proxyUrlSchema = z
    .string()
    .max(512)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidProxyUrl(v), '无效的代理地址');

const noProxySchema = z
    .string()
    .max(512)
    .transform((v) => v.trim().replace(/\s*,\s*/g, ','))
    .refine((v) => v === '' || isValidNoProxy(v), 'NO_PROXY 包含非法字符');

const hostOrEmptySchema = z
    .string()
    .max(253)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidHostOrIp(v), '无效的主机名或 IP 地址');

const serviceUrlOrEmptySchema = z
    .string()
    .max(512)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidHttpUrl(v), '无效的服务地址 URL');

const portSchema = z.number().int().refine((v) => isValidPort(v), '端口范围需为 1–65535');

const frpAuthTokenSchema = z
    .string()
    .max(256)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidSecretToken(v, 256), 'FRP 令牌包含非法字符');

const tailscaleExitNodeSchema = z
    .string()
    .max(128)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidTailscaleNode(v), '无效的 Tailscale Exit Node');

const tailscaleAuthKeySchema = z
    .string()
    .max(256)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidTailscaleAuthKey(v), '无效的 Tailscale Auth Key');

const cloudflaredTokenSchema = z
    .string()
    .max(2048)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidCloudflaredToken(v), '无效的 Cloudflare Tunnel Token');

const proxyNameOrEmptySchema = z
    .string()
    .max(64)
    .transform((v) => v.trim())
    .refine((v) => v === '' || isValidProxyName(v), '无效的代理名称');

const regionPresetSchema = z
    .enum(REGION_PRESET_INPUT_VALUES)
    .transform((v) => normalizeRegionPreset(v));

const orgDefaultsPutSchema = z
    .object({
        regionPreset: regionPresetSchema.optional(),
        timezone: timezoneSchema.optional(),
        locale: localeSchema.optional(),
        browserLang: browserLangSchema.optional(),
        dnsMode: z.enum(DNS_MODE_VALUES).optional(),
        dnsServers: dnsServersSchema.optional(),
        disableIpv6: z.boolean().optional(),
        disableLocationServices: z.boolean().optional(),
        blockBrowserGeolocation: z.boolean().optional(),
        disableWebRtcLeak: z.boolean().optional(),
        injectCliEnv: z.boolean().optional(),
        hardenBrowser: z.boolean().optional(),
        proxyUrl: proxyUrlSchema.optional(),
        noProxy: noProxySchema.optional(),
        tunnelProvider: z.enum(TUNNEL_PROVIDER_VALUES).optional(),
        clearAuthToken: z.boolean().optional(),
        frp: z
            .object({
                serverAddr: hostOrEmptySchema.optional(),
                serverPort: portSchema.optional(),
                authToken: frpAuthTokenSchema.optional(),
                clearAuthToken: z.boolean().optional(),
                tlsEnable: z.boolean().optional(),
                localPort: portSchema.optional(),
            })
            .strict()
            .optional(),
        tailscale: z
            .object({
                acceptDns: z.boolean().optional(),
                exitNode: tailscaleExitNodeSchema.optional(),
            })
            .strict()
            .optional(),
        cloudflared: z
            .object({
                hostname: hostOrEmptySchema.optional(),
                serviceUrl: serviceUrlOrEmptySchema.optional(),
            })
            .strict()
            .optional(),
    })
    .strict();

const frpRuntimeSchema = z
    .object({
        serverAddr: hostOrEmptySchema.optional(),
        serverPort: portSchema.optional(),
        authToken: frpAuthTokenSchema.optional(),
        tlsEnable: z.boolean().optional(),
        remotePort: portSchema.optional(),
        localPort: portSchema.optional(),
        proxyName: proxyNameOrEmptySchema.optional(),
    })
    .strict();

const tailscaleRuntimeSchema = z
    .object({
        acceptDns: z.boolean().optional(),
        exitNode: tailscaleExitNodeSchema.optional(),
        authKey: tailscaleAuthKeySchema.optional(),
    })
    .strict();

const cloudflaredRuntimeSchema = z
    .object({
        tunnelToken: cloudflaredTokenSchema.optional(),
        hostname: hostOrEmptySchema.optional(),
        serviceUrl: serviceUrlOrEmptySchema.optional(),
    })
    .strict();

const secretsPayloadSchema = z
    .object({
        frpAuthToken: frpAuthTokenSchema.optional(),
        tailscaleAuthKey: tailscaleAuthKeySchema.optional(),
        cloudflaredTunnelToken: cloudflaredTokenSchema.optional(),
    })
    .strict();

const profileFieldsShape = {
    regionPreset: regionPresetSchema.optional(),
    timezone: timezoneSchema.optional(),
    locale: localeSchema.optional(),
    browserLang: browserLangSchema.optional(),
    dnsMode: z.enum(DNS_MODE_VALUES).optional(),
    dnsServers: dnsServersSchema.optional(),
    disableIpv6: z.boolean().optional(),
    disableLocationServices: z.boolean().optional(),
    blockBrowserGeolocation: z.boolean().optional(),
    disableWebRtcLeak: z.boolean().optional(),
    injectCliEnv: z.boolean().optional(),
    hardenBrowser: z.boolean().optional(),
    proxyUrl: proxyUrlSchema.optional(),
    noProxy: noProxySchema.optional(),
    tunnelProvider: z.enum(TUNNEL_PROVIDER_VALUES).optional(),
    frp: frpRuntimeSchema.optional(),
    tailscale: tailscaleRuntimeSchema.optional(),
    cloudflared: cloudflaredRuntimeSchema.optional(),
    machineLabel: optionalTrimmedString(64),
};

const bootstrapScriptBodySchema = z
    .object({
        platform: z.enum(PLATFORM_VALUES),
        useOrgFrpDefaults: z.boolean().optional(),
        ...profileFieldsShape,
        secrets: secretsPayloadSchema.optional(),
    })
    .strict();

const applyProfileBodySchema = z
    .object({
        useOrgFrpDefaults: z.boolean().optional(),
        targetPlatform: z.enum(PLATFORM_VALUES).optional(),
        applyMacosUserLocale: z.boolean().optional(),
        profile: z.object(profileFieldsShape).strict().optional(),
        secrets: secretsPayloadSchema.optional(),
        ...profileFieldsShape,
    })
    .strict();

const machineScriptBodySchema = z
    .object({
        platform: z.enum(PLATFORM_VALUES).optional(),
        targetPlatform: z.enum(PLATFORM_VALUES).optional(),
        useOrgFrpDefaults: z.boolean().optional(),
        profile: z.object(profileFieldsShape).strict().optional(),
        secrets: secretsPayloadSchema.optional(),
        ...profileFieldsShape,
    })
    .strict();

function resolveDataDir(): string {
    return process.env.DATA_DIR || './data';
}

function orgDefaultsFilePath(): string {
    return join(resolveDataDir(), 'lmc-host-network-defaults.json');
}

export function defaultHostNetworkOrgDefaults(): HostNetworkOrgDefaultsStored {
    return {
        regionPreset: 'auto',
        timezone: '',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        dnsMode: 'encrypted_public',
        dnsServers: ['1.1.1.1', '8.8.8.8'],
        disableIpv6: true,
        disableLocationServices: true,
        blockBrowserGeolocation: true,
        disableWebRtcLeak: true,
        injectCliEnv: false,
        proxyUrl: '',
        noProxy: DEFAULT_NO_PROXY,
        tunnelProvider: 'none',
        frp: {
            serverAddr: '',
            serverPort: 7000,
            tlsEnable: true,
            localPort: 22,
        },
        tailscale: {
            acceptDns: false,
            exitNode: '',
        },
        cloudflared: {
            hostname: '',
            serviceUrl: '',
        },
        updatedAt: null,
        updatedBy: null,
    };
}

function atomicWriteFile(filePath: string, content: string): void {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {
                // Best-effort cleanup of temp file.
            }
        }
    }
}

export function readStoredOrgDefaults(): HostNetworkOrgDefaultsStored {
    const base = defaultHostNetworkOrgDefaults();
    const filePath = orgDefaultsFilePath();
    if (!existsSync(filePath)) return base;
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<HostNetworkOrgDefaultsStored> | null;
        if (!raw || typeof raw !== 'object') return base;
        return {
            regionPreset:
                typeof raw.regionPreset === 'string' && REGION_PRESET_INPUT_VALUES.includes(raw.regionPreset as any)
                    ? normalizeRegionPreset(raw.regionPreset)
                    : base.regionPreset,
            timezone: typeof raw.timezone === 'string' && (!raw.timezone || isValidIanaTimezone(raw.timezone)) ? raw.timezone : base.timezone,
            locale: typeof raw.locale === 'string' && (!raw.locale || isValidLocale(raw.locale)) ? raw.locale : base.locale,
            browserLang: typeof raw.browserLang === 'string' && (!raw.browserLang || isValidBrowserLang(raw.browserLang)) ? raw.browserLang : base.browserLang,
            dnsMode: DNS_MODE_VALUES.includes(raw.dnsMode as HostDnsMode) ? (raw.dnsMode as HostDnsMode) : base.dnsMode,
            dnsServers: Array.isArray(raw.dnsServers)
                ? raw.dnsServers.filter((x): x is string => typeof x === 'string' && isValidDnsIp(x)).slice(0, 8)
                : base.dnsServers,
            disableIpv6: typeof raw.disableIpv6 === 'boolean' ? raw.disableIpv6 : base.disableIpv6,
            disableLocationServices: typeof raw.disableLocationServices === 'boolean' ? raw.disableLocationServices : base.disableLocationServices,
            blockBrowserGeolocation:
                typeof raw.blockBrowserGeolocation === 'boolean'
                    ? raw.blockBrowserGeolocation
                    : base.blockBrowserGeolocation,
            disableWebRtcLeak:
                typeof raw.disableWebRtcLeak === 'boolean'
                    ? raw.disableWebRtcLeak
                    : base.disableWebRtcLeak,
            injectCliEnv: typeof raw.injectCliEnv === 'boolean' ? raw.injectCliEnv : base.injectCliEnv,
            proxyUrl: typeof raw.proxyUrl === 'string' && (!raw.proxyUrl || isValidProxyUrl(raw.proxyUrl)) ? raw.proxyUrl : base.proxyUrl,
            noProxy: typeof raw.noProxy === 'string' && isValidNoProxy(raw.noProxy) ? raw.noProxy : base.noProxy,
            tunnelProvider: TUNNEL_PROVIDER_VALUES.includes(raw.tunnelProvider as HostTunnelProvider)
                ? (raw.tunnelProvider as HostTunnelProvider)
                : base.tunnelProvider,
            frp: {
                serverAddr:
                    typeof raw.frp?.serverAddr === 'string' && (!raw.frp.serverAddr || isValidHostOrIp(raw.frp.serverAddr))
                        ? raw.frp.serverAddr
                        : base.frp.serverAddr,
                serverPort:
                    typeof raw.frp?.serverPort === 'number' && isValidPort(raw.frp.serverPort)
                        ? raw.frp.serverPort
                        : base.frp.serverPort,
                ...(typeof raw.frp?.authToken === 'string' && raw.frp.authToken && isValidSecretToken(raw.frp.authToken, 256)
                    ? { authToken: raw.frp.authToken }
                    : {}),
                tlsEnable: typeof raw.frp?.tlsEnable === 'boolean' ? raw.frp.tlsEnable : base.frp.tlsEnable,
                localPort:
                    typeof raw.frp?.localPort === 'number' && isValidPort(raw.frp.localPort)
                        ? raw.frp.localPort
                        : base.frp.localPort,
            },
            tailscale: {
                acceptDns: typeof raw.tailscale?.acceptDns === 'boolean' ? raw.tailscale.acceptDns : base.tailscale.acceptDns,
                exitNode:
                    typeof raw.tailscale?.exitNode === 'string' && (!raw.tailscale.exitNode || isValidTailscaleNode(raw.tailscale.exitNode))
                        ? raw.tailscale.exitNode
                        : base.tailscale.exitNode,
            },
            cloudflared: {
                hostname:
                    typeof raw.cloudflared?.hostname === 'string' && (!raw.cloudflared.hostname || isValidHostOrIp(raw.cloudflared.hostname))
                        ? raw.cloudflared.hostname
                        : base.cloudflared.hostname,
                serviceUrl:
                    typeof raw.cloudflared?.serviceUrl === 'string' && (!raw.cloudflared.serviceUrl || isValidHttpUrl(raw.cloudflared.serviceUrl))
                        ? raw.cloudflared.serviceUrl
                        : base.cloudflared.serviceUrl,
            },
            updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : null,
            updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : null,
        };
    } catch {
        return base;
    }
}

export function sanitizeOrgDefaults(stored: HostNetworkOrgDefaultsStored): SanitizedHostNetworkOrgDefaults {
    return {
        regionPreset: stored.regionPreset,
        timezone: stored.timezone,
        locale: stored.locale,
        browserLang: stored.browserLang,
        dnsMode: stored.dnsMode,
        dnsServers: [...stored.dnsServers],
        disableIpv6: stored.disableIpv6,
        disableLocationServices: stored.disableLocationServices,
        blockBrowserGeolocation: stored.blockBrowserGeolocation,
        disableWebRtcLeak: stored.disableWebRtcLeak,
        injectCliEnv: stored.injectCliEnv,
        proxyUrl: stored.proxyUrl,
        noProxy: stored.noProxy,
        tunnelProvider: stored.tunnelProvider,
        frp: {
            serverAddr: stored.frp.serverAddr,
            serverPort: stored.frp.serverPort,
            hasAuthToken: Boolean(stored.frp.authToken && stored.frp.authToken.length > 0),
            tlsEnable: stored.frp.tlsEnable,
            localPort: stored.frp.localPort,
        },
        tailscale: {
            acceptDns: stored.tailscale.acceptDns,
            exitNode: stored.tailscale.exitNode,
        },
        cloudflared: {
            hostname: stored.cloudflared.hostname,
            serviceUrl: stored.cloudflared.serviceUrl,
        },
        updatedAt: stored.updatedAt,
        updatedBy: stored.updatedBy,
    };
}

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : '';
}

interface ResolvedEffectiveProfileAndSecrets {
    profile: {
        regionPreset: HostRegionPreset;
        timezone: string;
        locale: string;
        browserLang: string;
        dnsMode: HostDnsMode;
        dnsServers: string[];
        disableIpv6: boolean;
        disableLocationServices: boolean;
        blockBrowserGeolocation: boolean;
        disableWebRtcLeak: boolean;
        injectCliEnv: boolean;
        proxyUrl: string;
        noProxy: string;
        tunnelProvider: HostTunnelProvider;
        frp: {
            serverAddr: string;
            serverPort: number;
            tlsEnable: boolean;
            remotePort: number;
            localPort: number;
            proxyName?: string;
        };
        tailscale: {
            acceptDns: boolean;
            exitNode: string;
        };
        cloudflared: {
            hostname: string;
            serviceUrl: string;
        };
        machineLabel?: string;
    };
    secrets: {
        frpAuthToken?: string;
        tailscaleAuthKey?: string;
        cloudflaredTunnelToken?: string;
    };
    useOrgFrpDefaults: boolean;
}

function resolveProfileAndSecrets(
    body: z.infer<typeof applyProfileBodySchema> | z.infer<typeof bootstrapScriptBodySchema> | z.infer<typeof machineScriptBodySchema>,
    storedDefaults: HostNetworkOrgDefaultsStored,
): ResolvedEffectiveProfileAndSecrets {
    const nested = 'profile' in body && body.profile ? body.profile : undefined;
    const pick = <K extends keyof typeof profileFieldsShape>(key: K) =>
        (body as Record<string, unknown>)[key] !== undefined
            ? (body as Record<string, unknown>)[key]
            : nested?.[key];

    const regionPreset = (pick('regionPreset') as HostRegionPreset | undefined) ?? storedDefaults.regionPreset;
    const presetSpec =
        regionPreset !== 'auto' && regionPreset !== 'custom' ? HOST_REGION_PRESETS[regionPreset] : undefined;

    const timezone = ((pick('timezone') as string | undefined) ?? storedDefaults.timezone) || presetSpec?.timezone || '';
    const locale = ((pick('locale') as string | undefined) ?? storedDefaults.locale) || presetSpec?.locale || '';
    const browserLang =
        ((pick('browserLang') as string | undefined) ?? storedDefaults.browserLang) || presetSpec?.browserLang || '';
    const dnsMode = (pick('dnsMode') as HostDnsMode | undefined) ?? storedDefaults.dnsMode;
    const dnsServers = (pick('dnsServers') as string[] | undefined) ?? storedDefaults.dnsServers;
    const disableIpv6 = (pick('disableIpv6') as boolean | undefined) ?? storedDefaults.disableIpv6;
    const disableLocationServices =
        (pick('disableLocationServices') as boolean | undefined) ?? storedDefaults.disableLocationServices;
    const legacyHardenBrowser = pick('hardenBrowser') as boolean | undefined;
    const blockBrowserGeolocation =
        (pick('blockBrowserGeolocation') as boolean | undefined)
        ?? legacyHardenBrowser
        ?? storedDefaults.blockBrowserGeolocation;
    const disableWebRtcLeak =
        (pick('disableWebRtcLeak') as boolean | undefined)
        ?? legacyHardenBrowser
        ?? storedDefaults.disableWebRtcLeak;
    const injectCliEnv = (pick('injectCliEnv') as boolean | undefined) ?? storedDefaults.injectCliEnv;
    const proxyUrl = (pick('proxyUrl') as string | undefined) ?? storedDefaults.proxyUrl;
    const noProxy = (pick('noProxy') as string | undefined) ?? storedDefaults.noProxy;
    const tunnelProvider = (pick('tunnelProvider') as HostTunnelProvider | undefined) ?? storedDefaults.tunnelProvider;
    const machineLabel = pick('machineLabel') as string | undefined;

    const rawFrp = (pick('frp') as z.infer<typeof frpRuntimeSchema> | undefined) ?? {};
    const rawTailscale = (pick('tailscale') as z.infer<typeof tailscaleRuntimeSchema> | undefined) ?? {};
    const rawCloudflared = (pick('cloudflared') as z.infer<typeof cloudflaredRuntimeSchema> | undefined) ?? {};

    const useOrgFrpDefaults = body.useOrgFrpDefaults ?? (tunnelProvider === 'frp');

    const frpServerAddr = rawFrp.serverAddr || (useOrgFrpDefaults ? storedDefaults.frp.serverAddr : '');
    const frpServerPort = rawFrp.serverPort ?? (useOrgFrpDefaults ? storedDefaults.frp.serverPort : 7000);
    const frpTlsEnable = rawFrp.tlsEnable ?? (useOrgFrpDefaults ? storedDefaults.frp.tlsEnable : true);
    const frpLocalPort = rawFrp.localPort ?? (useOrgFrpDefaults ? storedDefaults.frp.localPort : 22);
    const frpRemotePort = rawFrp.remotePort ?? 60022;

    const clientFrpToken = body.secrets?.frpAuthToken || rawFrp.authToken || '';
    const effectiveFrpToken = clientFrpToken || (useOrgFrpDefaults ? storedDefaults.frp.authToken ?? '' : '');

    const tailscaleAuthKey = body.secrets?.tailscaleAuthKey || rawTailscale.authKey || '';
    const cloudflaredTunnelToken = body.secrets?.cloudflaredTunnelToken || rawCloudflared.tunnelToken || '';

    const secrets: ResolvedEffectiveProfileAndSecrets['secrets'] = {};
    if (effectiveFrpToken) secrets.frpAuthToken = effectiveFrpToken;
    if (tailscaleAuthKey) secrets.tailscaleAuthKey = tailscaleAuthKey;
    if (cloudflaredTunnelToken) secrets.cloudflaredTunnelToken = cloudflaredTunnelToken;

    return {
        profile: {
            regionPreset,
            timezone,
            locale,
            browserLang,
            dnsMode,
            dnsServers: [...dnsServers],
            disableIpv6,
            disableLocationServices,
            blockBrowserGeolocation,
            disableWebRtcLeak,
            injectCliEnv,
            proxyUrl,
            noProxy,
            tunnelProvider,
            frp: {
                serverAddr: frpServerAddr,
                serverPort: frpServerPort,
                tlsEnable: frpTlsEnable,
                remotePort: frpRemotePort,
                localPort: frpLocalPort,
                ...(rawFrp.proxyName ? { proxyName: rawFrp.proxyName } : {}),
            },
            tailscale: {
                acceptDns: rawTailscale.acceptDns ?? storedDefaults.tailscale.acceptDns,
                exitNode: rawTailscale.exitNode ?? storedDefaults.tailscale.exitNode,
            },
            cloudflared: {
                hostname: rawCloudflared.hostname ?? storedDefaults.cloudflared.hostname,
                serviceUrl: rawCloudflared.serviceUrl ?? storedDefaults.cloudflared.serviceUrl,
            },
            ...(machineLabel ? { machineLabel } : {}),
        },
        secrets,
        useOrgFrpDefaults,
    };
}

function extractRpcScript(rpcResult: Record<string, unknown>): GeneratedHostHardeningScript | null {
    const candidate = (rpcResult.script && typeof rpcResult.script === 'object'
        ? rpcResult.script
        : rpcResult) as Record<string, unknown>;
    const plat = candidate.platform ?? candidate.targetPlatform;
    if (
        typeof candidate.content === 'string'
        && candidate.content.length > 0
        && typeof candidate.filename === 'string'
        && (plat === 'darwin' || plat === 'linux' || plat === 'win32')
        && (candidate.shell === 'bash' || candidate.shell === 'powershell')
    ) {
        return {
            platform: plat,
            targetPlatform: plat,
            filename: candidate.filename,
            shell: candidate.shell,
            requiresAdmin: true,
            content: candidate.content,
            summarySteps: Array.isArray(candidate.summarySteps)
                ? candidate.summarySteps.filter((s): s is string => typeof s === 'string')
                : [],
            warnings: Array.isArray(candidate.warnings)
                ? candidate.warnings.filter((w): w is string => typeof w === 'string')
                : [],
        };
    }
    return null;
}

export function registerHostNetworkRoutes(app: FastifyInstance, deps: HostNetworkRouteDeps): void {
    app.register(async (scope) => {
        scope.removeContentTypeParser('application/json');
        scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
            const text = typeof body === 'string' ? body.trim() : '';
            if (!text) return done(null, undefined);
            try {
                done(null, JSON.parse(text));
            } catch {
                done(new AccessError(400, 'invalid_input', '输入参数格式无效'));
            }
        });

        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'invalid_origin' });
            }
        });

        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({
                    error: error.message,
                    code: error.code,
                    ...(error.details ?? {}),
                });
            }
            if (error instanceof HostNetworkValidationError) {
                return reply.code(400).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                const firstIssue = error.issues[0]?.message;
                return reply.code(400).send({
                    error: firstIssue || '输入参数格式无效',
                    code: 'invalid_input',
                });
            }
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({
                error: '宿主机网络与风控配置操作失败，请稍后重试',
                code: 'host_network_error',
            });
        });

        const requireAuthorizedAdmin = async (req: FastifyRequest) => {
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified || verified.kind !== 'web') {
                throw new AccessError(401, 'web_required', '请使用 Yulor 网页账号登录');
            }
            const account = await deps.loadAccount(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            if (account.role !== 'admin') {
                throw new AccessError(403, 'admin_required', '需要管理员权限');
            }
            return account;
        };

        scope.get('/v1/lmc/network-env/defaults', async (req) => {
            await requireAuthorizedAdmin(req);
            const stored = readStoredOrgDefaults();
            return {
                ok: true,
                defaults: sanitizeOrgDefaults(stored),
            };
        });

        scope.put('/v1/lmc/network-env/defaults', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuthorizedAdmin(req);
            const parsed = orgDefaultsPutSchema.parse(req.body ?? {});
            const current = readStoredOrgDefaults();

            const clearToken = parsed.clearAuthToken === true || parsed.frp?.clearAuthToken === true;
            const nextAuthToken = clearToken
                ? undefined
                : parsed.frp?.authToken && parsed.frp.authToken.length > 0
                    ? parsed.frp.authToken
                    : current.frp.authToken;

            const next: HostNetworkOrgDefaultsStored = {
                regionPreset: parsed.regionPreset ?? current.regionPreset,
                timezone: parsed.timezone ?? current.timezone,
                locale: parsed.locale ?? current.locale,
                browserLang: parsed.browserLang ?? current.browserLang,
                dnsMode: parsed.dnsMode ?? current.dnsMode,
                dnsServers: parsed.dnsServers ?? current.dnsServers,
                disableIpv6: parsed.disableIpv6 ?? current.disableIpv6,
                disableLocationServices: parsed.disableLocationServices ?? current.disableLocationServices,
                blockBrowserGeolocation:
                    parsed.blockBrowserGeolocation ?? parsed.hardenBrowser ?? current.blockBrowserGeolocation,
                disableWebRtcLeak:
                    parsed.disableWebRtcLeak ?? parsed.hardenBrowser ?? current.disableWebRtcLeak,
                injectCliEnv: parsed.injectCliEnv ?? current.injectCliEnv,
                proxyUrl: parsed.proxyUrl ?? current.proxyUrl,
                noProxy: parsed.noProxy ?? current.noProxy,
                tunnelProvider: parsed.tunnelProvider ?? current.tunnelProvider,
                frp: {
                    serverAddr: parsed.frp?.serverAddr ?? current.frp.serverAddr,
                    serverPort: parsed.frp?.serverPort ?? current.frp.serverPort,
                    ...(nextAuthToken ? { authToken: nextAuthToken } : {}),
                    tlsEnable: parsed.frp?.tlsEnable ?? current.frp.tlsEnable,
                    localPort: parsed.frp?.localPort ?? current.frp.localPort,
                },
                tailscale: {
                    acceptDns: parsed.tailscale?.acceptDns ?? current.tailscale.acceptDns,
                    exitNode: parsed.tailscale?.exitNode ?? current.tailscale.exitNode,
                },
                cloudflared: {
                    hostname: parsed.cloudflared?.hostname ?? current.cloudflared.hostname,
                    serviceUrl: parsed.cloudflared?.serviceUrl ?? current.cloudflared.serviceUrl,
                },
                updatedAt: Date.now(),
                updatedBy: actor.id,
            };

            atomicWriteFile(orgDefaultsFilePath(), JSON.stringify(next, null, 2));
            const sanitized = sanitizeOrgDefaults(next);

            await deps.onAudit?.(actor.id, 'host_network.defaults_update', {
                regionPreset: sanitized.regionPreset,
                dnsMode: sanitized.dnsMode,
                tunnelProvider: sanitized.tunnelProvider,
                frpServerAddr: sanitized.frp.serverAddr || null,
                frpServerPort: sanitized.frp.serverPort,
                frpHasAuthToken: sanitized.frp.hasAuthToken,
                frpAuthTokenCleared: clearToken,
                disableIpv6: sanitized.disableIpv6,
                disableLocationServices: sanitized.disableLocationServices,
            });

            return {
                ok: true,
                defaults: sanitized,
            };
        });

        scope.post('/v1/lmc/network-env/bootstrap-script', { bodyLimit: 32 * 1024 }, async (req) => {
            const actor = await requireAuthorizedAdmin(req);
            const parsed = bootstrapScriptBodySchema.parse(req.body ?? {});
            const stored = readStoredOrgDefaults();
            const resolved = resolveProfileAndSecrets(parsed, stored);

            const script = generateOfflineHostHardeningScript({
                platform: parsed.platform,
                regionPreset: resolved.profile.regionPreset,
                timezone: resolved.profile.timezone,
                locale: resolved.profile.locale,
                browserLang: resolved.profile.browserLang,
                dnsMode: resolved.profile.dnsMode,
                dnsServers: resolved.profile.dnsServers,
                disableIpv6: resolved.profile.disableIpv6,
                disableLocationServices: resolved.profile.disableLocationServices,
                proxyUrl: resolved.profile.proxyUrl,
                noProxy: resolved.profile.noProxy,
                tunnelProvider: resolved.profile.tunnelProvider,
                frp: {
                    ...resolved.profile.frp,
                    ...(resolved.secrets.frpAuthToken ? { authToken: resolved.secrets.frpAuthToken } : {}),
                },
                tailscale: {
                    ...resolved.profile.tailscale,
                    ...(resolved.secrets.tailscaleAuthKey ? { authKey: resolved.secrets.tailscaleAuthKey } : {}),
                },
                cloudflared: {
                    ...resolved.profile.cloudflared,
                    ...(resolved.secrets.cloudflaredTunnelToken
                        ? { tunnelToken: resolved.secrets.cloudflaredTunnelToken }
                        : {}),
                },
                machineLabel: resolved.profile.machineLabel,
            });

            await deps.onAudit?.(actor.id, 'host_network.bootstrap_script', {
                platform: parsed.platform,
                regionPreset: resolved.profile.regionPreset,
                dnsMode: resolved.profile.dnsMode,
                tunnelProvider: resolved.profile.tunnelProvider,
                useOrgFrpDefaults: resolved.useOrgFrpDefaults,
            });

            return {
                ok: true,
                script,
            };
        });

        scope.get('/v1/lmc/machines/:id/network-env', async (req) => {
            const actor = await requireAuthorizedAdmin(req);
            const { id: machineId } = machineIdParamSchema.parse(req.params);
            const sanitizedDefaults = sanitizeOrgDefaults(readStoredOrgDefaults());

            try {
                const rpcResult = await deps.callMachineHostNetworkRpc(
                    actor.id,
                    machineId,
                    { action: 'status' },
                    20_000,
                );
                return {
                    ...rpcResult,
                    orgDefaults: sanitizedDefaults,
                };
            } catch (error) {
                if (error instanceof AccessError) {
                    const offline =
                        error.status === 503
                        || error.status === 504
                        || error.code === 'machine_offline'
                        || error.code === 'agent_upgrade_required'
                        || error.code === 'host_network_rpc_timeout';
                    throw new AccessError(error.status, error.code, error.message, {
                        ...(error.details ?? {}),
                        offline,
                        orgDefaults: sanitizedDefaults,
                    });
                }
                throw new AccessError(503, 'machine_offline', '无法连接宿主机，可使用下方离线一键脚本配置', {
                    offline: true,
                    orgDefaults: sanitizedDefaults,
                });
            }
        });

        scope.post('/v1/lmc/machines/:id/network-env/apply', { bodyLimit: 32 * 1024 }, async (req) => {
            const actor = await requireAuthorizedAdmin(req);
            const { id: machineId } = machineIdParamSchema.parse(req.params);
            const parsed = applyProfileBodySchema.parse(req.body ?? {});
            const stored = readStoredOrgDefaults();
            const resolved = resolveProfileAndSecrets(parsed, stored);

            const rpcResult = await deps.callMachineHostNetworkRpc(
                actor.id,
                machineId,
                {
                    action: 'apply',
                    ...(parsed.targetPlatform ? { targetPlatform: parsed.targetPlatform } : {}),
                    ...(parsed.applyMacosUserLocale !== undefined
                        ? { applyMacosUserLocale: parsed.applyMacosUserLocale }
                        : {}),
                    profile: resolved.profile,
                    secrets: resolved.secrets,
                },
                30_000,
            );

            await deps.onAudit?.(actor.id, 'host_network.apply', {
                machineId,
                regionPreset: resolved.profile.regionPreset,
                timezone: resolved.profile.timezone || null,
                locale: resolved.profile.locale || null,
                dnsMode: resolved.profile.dnsMode,
                disableIpv6: resolved.profile.disableIpv6,
                disableLocationServices: resolved.profile.disableLocationServices,
                blockBrowserGeolocation: resolved.profile.blockBrowserGeolocation,
                disableWebRtcLeak: resolved.profile.disableWebRtcLeak,
                injectCliEnv: resolved.profile.injectCliEnv,
                tunnelProvider: resolved.profile.tunnelProvider,
                hasProxy: Boolean(resolved.profile.proxyUrl),
                useOrgFrpDefaults: resolved.useOrgFrpDefaults,
            });

            const normalizedScript = extractRpcScript(rpcResult);
            return {
                ...rpcResult,
                ...(normalizedScript ? { script: normalizedScript } : {}),
                orgDefaults: sanitizeOrgDefaults(stored),
            };
        });

        scope.post('/v1/lmc/machines/:id/network-env/script', { bodyLimit: 32 * 1024 }, async (req) => {
            const actor = await requireAuthorizedAdmin(req);
            const { id: machineId } = machineIdParamSchema.parse(req.params);
            const parsed = machineScriptBodySchema.parse(req.body ?? {});
            const stored = readStoredOrgDefaults();
            const resolved = resolveProfileAndSecrets(parsed, stored);
            const requestedPlatform: HostScriptPlatform = parsed.platform ?? parsed.targetPlatform ?? 'linux';

            let fallbackReason: string | undefined;
            try {
                const rpcResult = await deps.callMachineHostNetworkRpc(
                    actor.id,
                    machineId,
                    {
                        action: 'script',
                        targetPlatform: requestedPlatform,
                        platform: requestedPlatform,
                        profile: resolved.profile,
                        secrets: resolved.secrets,
                    },
                    20_000,
                );
                const rpcScript = extractRpcScript(rpcResult);
                if (rpcScript) {
                    return {
                        ok: true,
                        source: 'agent' as const,
                        script: rpcScript,
                    };
                }
                fallbackReason = '宿主机返回的脚本格式不完整，已自动回退到服务端离线脚本生成器';
            } catch (error) {
                fallbackReason =
                    error instanceof Error && error.message
                        ? error.message
                        : '宿主机当前离线或 Agent 版本较旧，已使用离线脚本生成器';
            }

            const script = generateOfflineHostHardeningScript({
                platform: requestedPlatform,
                regionPreset: resolved.profile.regionPreset,
                timezone: resolved.profile.timezone,
                locale: resolved.profile.locale,
                browserLang: resolved.profile.browserLang,
                dnsMode: resolved.profile.dnsMode,
                dnsServers: resolved.profile.dnsServers,
                disableIpv6: resolved.profile.disableIpv6,
                disableLocationServices: resolved.profile.disableLocationServices,
                proxyUrl: resolved.profile.proxyUrl,
                noProxy: resolved.profile.noProxy,
                tunnelProvider: resolved.profile.tunnelProvider,
                frp: {
                    ...resolved.profile.frp,
                    ...(resolved.secrets.frpAuthToken ? { authToken: resolved.secrets.frpAuthToken } : {}),
                },
                tailscale: {
                    ...resolved.profile.tailscale,
                    ...(resolved.secrets.tailscaleAuthKey ? { authKey: resolved.secrets.tailscaleAuthKey } : {}),
                },
                cloudflared: {
                    ...resolved.profile.cloudflared,
                    ...(resolved.secrets.cloudflaredTunnelToken
                        ? { tunnelToken: resolved.secrets.cloudflaredTunnelToken }
                        : {}),
                },
                machineLabel: resolved.profile.machineLabel || machineId,
            });

            return {
                ok: true,
                source: 'server_fallback' as const,
                fallbackReason,
                script,
            };
        });

        scope.delete('/v1/lmc/machines/:id/network-env', async (req) => {
            const actor = await requireAuthorizedAdmin(req);
            const { id: machineId } = machineIdParamSchema.parse(req.params);
            const rpcResult = await deps.callMachineHostNetworkRpc(
                actor.id,
                machineId,
                { action: 'reset' },
                20_000,
            );

            await deps.onAudit?.(actor.id, 'host_network.reset', {
                machineId,
            });

            return {
                ...rpcResult,
                orgDefaults: sanitizeOrgDefaults(readStoredOrgDefaults()),
            };
        });
    });
}
