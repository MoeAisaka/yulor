import { sync } from './sync';
import { getServerUrl } from './serverConfig';
import { t } from '@/text';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';

export type LmcAccount = {
    id: string;
    username: string | null;
    role: 'admin';
    enabled: boolean;
    accessVersion?: number;
};

export type CurrentLmcAccountResponse = {
    account: LmcAccount;
};

export type LanSshDeviceOs = 'windows' | 'macos' | 'linux';
export type LanSshDeviceEntry = {
    alias: string;
    host: string;
    port: number;
    username: string;
    os: LanSshDeviceOs;
    verifiedAt: string;
    lastTestStatus: 'ok';
};
export type MachineLanSshStatus = {
    publicKey: string;
    fingerprint: string;
    keyGenerated: boolean;
    hostPlatform: string;
    hostName: string;
    sshConfigPath: string;
    devices: LanSshDeviceEntry[];
};
export type MachineLanSshTestResponse = {
    ok: boolean;
    device?: LanSshDeviceEntry;
    devices: LanSshDeviceEntry[];
    error?: string;
    detail?: string;
    latencyMs: number;
};

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
    if (!headers) return {};
    if (headers instanceof Headers) return Object.fromEntries(headers.entries());
    if (Array.isArray(headers)) return Object.fromEntries(headers);
    return { ...headers };
}

export async function accountRequest<T>(path: string, options?: RequestInit): Promise<T> {
    const credentials = sync.getCredentials();
    if (!credentials) throw new Error(t('lmc.sharing.signInRequired'));
    const callerHeaders = normalizeHeaders(options?.headers);
    const hasContentType = Object.keys(callerHeaders).some((k) => k.toLowerCase() === 'content-type');
    const headers: Record<string, string> = {
        ...(options?.body !== undefined && !hasContentType ? { 'Content-Type': 'application/json' } : {}),
        ...callerHeaders,
        Authorization: 'Bearer ' + credentials.token,
    };
    const response = await fetch(getServerUrl() + path, {
        ...options,
        cache: 'no-store',
        headers,
        signal: options?.signal ?? AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(
        new Error(translateLmcServerMessage(body.error, body.code) || t('lmc.sharing.actionFailed')),
        {
            status: response.status,
            code: body.code,
            rawError: typeof body.error === 'string' ? body.error : undefined,
        },
    );
    return body as T;
}

export const fetchCurrentLmcAccount = () =>
    accountRequest<CurrentLmcAccountResponse>('/v1/lmc/accounts/me');

export const fetchMachineLanSshStatus = (machineId: string) =>
    accountRequest<MachineLanSshStatus>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh',
    );

export const testAndSaveMachineLanSsh = (
    machineId: string,
    payload: {
        alias: string;
        host: string;
        port?: number;
        username: string;
        os: LanSshDeviceOs;
    },
) =>
    accountRequest<MachineLanSshTestResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/test',
        {
            method: 'POST',
            signal: AbortSignal.timeout(30_000),
            body: JSON.stringify(payload),
        },
    );

export const removeMachineLanSsh = (machineId: string, alias: string) =>
    accountRequest<{ removed: boolean; devices: LanSshDeviceEntry[] }>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/' + encodeURIComponent(alias),
        { method: 'DELETE' },
    );
