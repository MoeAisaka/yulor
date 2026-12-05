import { accountRequest } from './apiAccounts';

export type HostScriptPlatform = 'darwin' | 'linux' | 'win32';
export type HostRegionPreset = 'auto' | 'us-west' | 'us-east' | 'sg' | 'jp' | 'gb' | 'de' | 'custom';
export type HostDnsMode = 'proxy_local' | 'encrypted_public' | 'custom';
export type HostTunnelProvider = 'none' | 'frp' | 'tailscale' | 'cloudflared';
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

export interface HostRegionPresetOption {
    id: HostRegionPreset;
    labelZh: string;
    labelEn: string;
    timezone?: string;
    locale?: string;
    browserLang?: string;
}

export const HOST_REGION_PRESET_OPTIONS: readonly HostRegionPresetOption[] = [
    { id: 'auto', labelZh: '自动匹配出口 IP', labelEn: 'Auto (Match Egress IP)' },
    { id: 'us-west', labelZh: '美西', labelEn: 'US West', timezone: 'America/Los_Angeles', locale: 'en_US.UTF-8', browserLang: 'en-US' },
    { id: 'us-east', labelZh: '美东', labelEn: 'US East', timezone: 'America/New_York', locale: 'en_US.UTF-8', browserLang: 'en-US' },
    { id: 'sg', labelZh: '新加坡', labelEn: 'Singapore', timezone: 'Asia/Singapore', locale: 'en_US.UTF-8', browserLang: 'en-US' },
    { id: 'jp', labelZh: '日本', labelEn: 'Japan', timezone: 'Asia/Tokyo', locale: 'en_US.UTF-8', browserLang: 'en-US' },
    { id: 'gb', labelZh: '英国', labelEn: 'UK', timezone: 'Europe/London', locale: 'en_GB.UTF-8', browserLang: 'en-GB' },
    { id: 'de', labelZh: '德国', labelEn: 'Germany', timezone: 'Europe/Berlin', locale: 'en_US.UTF-8', browserLang: 'en-US' },
    { id: 'custom', labelZh: '自定义', labelEn: 'Custom' },
] as const;

export interface HostNetworkFrpProfile {
    serverAddr: string;
    serverPort: number;
    hasAuthToken?: boolean;
    remotePort?: number;
    localPort?: number;
    proxyName?: string;
    tlsEnable?: boolean;
}

export interface HostNetworkTailscaleProfile {
    acceptDns?: boolean;
    exitNode?: string;
    hasAuthKey?: boolean;
}

export interface HostNetworkCloudflaredProfile {
    hostname?: string;
    serviceUrl?: string;
    hasTunnelToken?: boolean;
}

export interface HostNetworkProfile {
    updatedAt?: number;
    regionPreset: HostRegionPreset;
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
    tunnelProvider: HostTunnelProvider;
    frp?: HostNetworkFrpProfile;
    tailscale?: HostNetworkTailscaleProfile;
    cloudflared?: HostNetworkCloudflaredProfile;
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
    platform: string;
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

export interface GeneratedHostHardeningScript {
    platform: HostScriptPlatform;
    targetPlatform?: HostScriptPlatform;
    filename: string;
    shell: 'bash' | 'powershell';
    requiresAdmin: boolean;
    content: string;
    summarySteps?: string[];
    warnings?: string[];
}

export interface HostNetworkDefaultsResponse {
    ok: true;
    defaults: SanitizedHostNetworkOrgDefaults;
}

export interface SaveHostNetworkDefaultsInput {
    regionPreset?: HostRegionPreset;
    timezone?: string;
    locale?: string;
    browserLang?: string;
    dnsMode?: HostDnsMode;
    dnsServers?: string[];
    disableIpv6?: boolean;
    disableLocationServices?: boolean;
    blockBrowserGeolocation?: boolean;
    disableWebRtcLeak?: boolean;
    injectCliEnv?: boolean;
    proxyUrl?: string;
    noProxy?: string;
    tunnelProvider?: HostTunnelProvider;
    clearAuthToken?: boolean;
    frp?: {
        serverAddr?: string;
        serverPort?: number;
        authToken?: string;
        clearAuthToken?: boolean;
        tlsEnable?: boolean;
        localPort?: number;
    };
    tailscale?: {
        acceptDns?: boolean;
        exitNode?: string;
    };
    cloudflared?: {
        hostname?: string;
        serviceUrl?: string;
    };
}

export interface HostNetworkProfileMutationInput {
    useOrgFrpDefaults?: boolean;
    targetPlatform?: HostScriptPlatform;
    applyMacosUserLocale?: boolean;
    regionPreset?: HostRegionPreset;
    timezone?: string;
    locale?: string;
    browserLang?: string;
    dnsMode?: HostDnsMode;
    dnsServers?: string[];
    disableIpv6?: boolean;
    disableLocationServices?: boolean;
    blockBrowserGeolocation?: boolean;
    disableWebRtcLeak?: boolean;
    injectCliEnv?: boolean;
    proxyUrl?: string;
    noProxy?: string;
    tunnelProvider?: HostTunnelProvider;
    frp?: {
        serverAddr?: string;
        serverPort?: number;
        authToken?: string;
        tlsEnable?: boolean;
        remotePort?: number;
        localPort?: number;
        proxyName?: string;
    };
    tailscale?: {
        acceptDns?: boolean;
        exitNode?: string;
        authKey?: string;
    };
    cloudflared?: {
        tunnelToken?: string;
        hostname?: string;
        serviceUrl?: string;
    };
    secrets?: {
        frpAuthToken?: string;
        tailscaleAuthKey?: string;
        cloudflaredTunnelToken?: string;
    };
    machineLabel?: string;
}

export interface GenerateBootstrapScriptInput extends HostNetworkProfileMutationInput {
    platform: HostScriptPlatform;
}

export interface GenerateMachineScriptInput extends HostNetworkProfileMutationInput {
    platform?: HostScriptPlatform;
}

export interface MachineHostNetworkStatusResponse {
    ok: true;
    profile: HostNetworkProfile;
    audit: HostNetworkAuditResult;
    orgDefaults?: SanitizedHostNetworkOrgDefaults;
}

export interface ApplyMachineHostNetworkResponse {
    ok: true;
    profile: HostNetworkProfile;
    audit: HostNetworkAuditResult;
    appliedActions: string[];
    script?: GeneratedHostHardeningScript;
    orgDefaults?: SanitizedHostNetworkOrgDefaults;
}

export interface MachineHostNetworkScriptResponse {
    ok: true;
    source: 'agent' | 'server_fallback';
    fallbackReason?: string;
    script: GeneratedHostHardeningScript;
}

export interface BootstrapHostNetworkScriptResponse {
    ok: true;
    script: GeneratedHostHardeningScript;
}

export function fetchHostNetworkDefaults(): Promise<HostNetworkDefaultsResponse> {
    return accountRequest<HostNetworkDefaultsResponse>('/v1/lmc/network-env/defaults');
}

export function saveHostNetworkDefaults(
    input: SaveHostNetworkDefaultsInput,
): Promise<HostNetworkDefaultsResponse> {
    return accountRequest<HostNetworkDefaultsResponse>('/v1/lmc/network-env/defaults', {
        method: 'PUT',
        body: JSON.stringify(input),
    });
}

export function fetchMachineHostNetwork(
    machineId: string,
): Promise<MachineHostNetworkStatusResponse> {
    return accountRequest<MachineHostNetworkStatusResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/network-env',
        { signal: AbortSignal.timeout(25_000) },
    );
}

export function applyMachineHostNetwork(
    machineId: string,
    input: HostNetworkProfileMutationInput,
): Promise<ApplyMachineHostNetworkResponse> {
    return accountRequest<ApplyMachineHostNetworkResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/network-env/apply',
        {
            method: 'POST',
            signal: AbortSignal.timeout(35_000),
            body: JSON.stringify(input),
        },
    );
}

export function generateMachineHostNetworkScript(
    machineId: string,
    input: GenerateMachineScriptInput,
): Promise<MachineHostNetworkScriptResponse> {
    return accountRequest<MachineHostNetworkScriptResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/network-env/script',
        {
            method: 'POST',
            signal: AbortSignal.timeout(25_000),
            body: JSON.stringify(input),
        },
    );
}

export function generateBootstrapHostNetworkScript(
    input: GenerateBootstrapScriptInput,
): Promise<BootstrapHostNetworkScriptResponse> {
    return accountRequest<BootstrapHostNetworkScriptResponse>(
        '/v1/lmc/network-env/bootstrap-script',
        {
            method: 'POST',
            signal: AbortSignal.timeout(15_000),
            body: JSON.stringify(input),
        },
    );
}

export function resetMachineHostNetwork(
    machineId: string,
): Promise<MachineHostNetworkStatusResponse> {
    return accountRequest<MachineHostNetworkStatusResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/network-env',
        {
            method: 'DELETE',
            signal: AbortSignal.timeout(25_000),
        },
    );
}
