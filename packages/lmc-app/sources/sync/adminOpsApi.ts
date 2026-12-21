import { getServerUrl } from './serverConfig';
import { sync } from './sync';

export interface AdminMachineSessionItem {
    sessionId: string;
    accountId: string;
    username: string | null;
    adminNote: string | null;
    role: string;
    title?: string | null;
    isCustomTitle?: boolean;
    isOwnerSession: boolean;
    isSelf: boolean;
    engine: string | null;
    version: string | null;
    stale: boolean;
    busy: boolean;
    online: boolean;
    rssBytes: number;
    lastActiveAt: number;
    createdAt: number;
}

export interface AdminMachineSessionsSnapshot {
    machineId: string;
    machineName: string | null;
    machineVersion: string | null;
    online: boolean;
    totalActive: number;
    staleCount: number;
    busyCount: number;
    ownerActive: number;
    sharedActive: number;
    sessions: AdminMachineSessionItem[];
}

export interface AdminBatchRefreshResult {
    ok: boolean;
    machineId: string;
    machineVersion: string | null;
    totalActive: number;
    eligible: number;
    refreshed: number;
    skippedBusy: number;
    skippedCurrent: number;
    failed: number;
    results: Array<{ sessionId: string; username: string | null; status: string; error?: string }>;
}

export type ServerHealthStatus = 'ok' | 'busy' | 'tight';

/** `GET /v1/lmc/admin/server-health`: the machine or container the control plane itself runs on. */
export interface ControlPlaneServerHealth {
    status: ServerHealthStatus;
    capturedAt: number;
    hostname: string;
    platform: string;
    arch: string;
    nodeVersion: string;
    processUptimeSeconds: number;
    hostUptimeSeconds: number;
    cpu: {
        cores: number;
        load1m: number;
        load5m: number;
        load15m: number;
        /** One-minute load per core; above 100 when work is queueing. */
        loadPct: number;
    };
    memory: {
        totalGb: number;
        availableGb: number;
        usedGb: number;
        availablePct: number;
        processRssMb: number;
        swapTotalGb: number;
        swapUsedGb: number;
        /** `cgroup` when a container limit is smaller than the host's memory. */
        source: 'cgroup' | 'proc_meminfo' | 'os';
    };
    disk: {
        totalGb: number;
        availableGb: number;
        usedGb: number;
        usedPct: number;
    } | null;
    database: {
        ok: boolean;
        latencyMs: number | null;
    };
}

function authHeaders(withJsonBody = false): Record<string, string> | null {
    const creds = sync.getCredentials();
    if (!creds?.token) return null;
    return withJsonBody
        ? {
            Authorization: `Bearer ${creds.token}`,
            'Content-Type': 'application/json',
        }
        : {
            Authorization: `Bearer ${creds.token}`,
        };
}

/** Null where there is nothing to show: signed out, not an administrator (403), or an older server (404). */
export async function fetchAdminServerHealth(): Promise<ControlPlaneServerHealth | null> {
    const headers = authHeaders(false);
    if (!headers) return null;
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/server-health`, {
        method: 'GET',
        headers,
        cache: 'no-store',
    });
    if (res.status === 403 || res.status === 404) return null;
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    // A proxy or a single-page fallback may answer 200 with something else.
    return body?.cpu && body.memory && body.database ? body as ControlPlaneServerHealth : null;
}

export async function fetchAdminMachineSessions(machineId: string): Promise<AdminMachineSessionsSnapshot> {
    const headers = authHeaders(false);
    if (!headers) throw new Error('尚未登录');
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/machines/${encodeURIComponent(machineId)}/sessions`, {
        method: 'GET',
        headers,
        cache: 'no-store',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    return body as AdminMachineSessionsSnapshot;
}

export async function adminRefreshMachineStaleSessions(
    machineId: string,
    opts?: { scope?: 'all' | 'owner' | 'shared'; onlyStale?: boolean; includeBusy?: boolean; excludeSessionIds?: string[] },
): Promise<AdminBatchRefreshResult> {
    const headers = authHeaders(true);
    if (!headers) throw new Error('尚未登录');
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/machines/${encodeURIComponent(machineId)}/refresh-stale-sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            scope: opts?.scope ?? 'all',
            onlyStale: opts?.onlyStale ?? true,
            includeBusy: opts?.includeBusy ?? false,
            ...(opts?.excludeSessionIds ? { excludeSessionIds: opts.excludeSessionIds } : {}),
        }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    return body as AdminBatchRefreshResult;
}

export async function adminRefreshSingleSession(
    sessionId: string,
    opts?: { forceIfBusy?: boolean },
): Promise<{ ok: boolean; status: string; error?: string }> {
    const headers = authHeaders(true);
    if (!headers) throw new Error('尚未登录');
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/sessions/${encodeURIComponent(sessionId)}/refresh`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ forceIfBusy: opts?.forceIfBusy ?? false }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    return body as { ok: boolean; status: string; error?: string };
}

export async function adminArchiveSingleSession(sessionId: string): Promise<{ ok: boolean }> {
    const headers = authHeaders(true);
    if (!headers) throw new Error('尚未登录');
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/sessions/${encodeURIComponent(sessionId)}/archive`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    return body as { ok: boolean };
}

export type StaleRefreshScope = 'all' | 'owner' | 'shared';

export interface StaleRefreshScheduleConfig {
    enabled: boolean;
    timezone: string;
    windowStartHour: number;
    windowStartMinute: number;
    windowDurationMinutes: number;
    scope: StaleRefreshScope;
    notifyAdmin: boolean;
    updatedAt: number | null;
    updatedBy: string | null;
}

export interface StaleRefreshRunSummary {
    trigger: 'scheduled' | 'manual';
    triggeredBy: string | null;
    localDate: string;
    startedAt: number;
    finishedAt: number;
    machinesChecked: number;
    totalStale: number;
    refreshed: number;
    skippedBusy: number;
    skippedCurrent: number;
    failed: number;
    machines: Array<{
        machineId: string;
        machineName: string | null;
        machineVersion: string | null;
        totalActive: number;
        staleFound: number;
        refreshed: number;
        skippedBusy: number;
        skippedCurrent: number;
        failed: number;
    }>;
}

export interface StaleRefreshStatusView {
    config: StaleRefreshScheduleConfig;
    lastRunDate: string | null;
    lastRunAt: number | null;
    lastRunSummary: StaleRefreshRunSummary | null;
    running: boolean;
    windowLabel: string;
}

export async function fetchStaleRefreshStatus(): Promise<StaleRefreshStatusView> {
    const headers = authHeaders(false);
    if (!headers) throw new Error('尚未登录');
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/maintenance/stale-refresh`, {
        method: 'GET',
        headers,
        cache: 'no-store',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    return body as StaleRefreshStatusView;
}

export async function updateStaleRefreshSchedule(
    patch: Partial<Pick<StaleRefreshScheduleConfig, 'enabled' | 'timezone' | 'windowStartHour' | 'windowStartMinute' | 'windowDurationMinutes' | 'scope' | 'notifyAdmin'>>,
): Promise<StaleRefreshStatusView> {
    const headers = authHeaders(true);
    if (!headers) throw new Error('尚未登录');
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/maintenance/stale-refresh`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(patch),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    return body as StaleRefreshStatusView;
}

export async function runStaleRefreshNow(): Promise<{ ok: boolean; summary: StaleRefreshRunSummary; status: StaleRefreshStatusView }> {
    const headers = authHeaders(true);
    if (!headers) throw new Error('尚未登录');
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/maintenance/stale-refresh/run-now`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    return body as { ok: boolean; summary: StaleRefreshRunSummary; status: StaleRefreshStatusView };
}
