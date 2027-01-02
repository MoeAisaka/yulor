export { runMemoryTool } from './memoryTools';
import { allowsGroupAction } from './groupActions';
import axios from 'axios';
import { hrCreationArgs, specialistCheckpoint, specialistEffectKey, type HrCreationArgs } from './toolSchemas';
import { readSpecialistBirthFromEnv } from './specialistRuntime';
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { basename, dirname, extname, isAbsolute, relative, resolve as resolvePath } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { invokeLanCompanionAction, YULOR_COMPANION_VERSION, type LanCompanionAction } from '@/daemon/lanCompanion';
import {
    mergeMachineQuotaSnapshots,
    ShellSkinConfigSchema,
    sanitizeAgentPersonaText,
    type AccountQuotaProvider,
    type AccountQuotaWindow,
    type AgentPersonaIcon,
    type MachineQuotaSourceEntry,
    type PoeBalance,
} from 'lmc-wire';
import { configuration } from '@/configuration';
import { hasAccountQuotaSource, readDashboardQuota } from '@/daemon/accountQuota';
import { readConcurrencyLimits } from '@/daemon/concurrencyLimits';
import {
    buildLocalMachineCapabilities,
    buildMachineConcurrencySnapshot,
    parseMachineCapabilitiesEnvelope,
    sanitizeMachineCapabilityEntry,
    type CompactModelCatalogs,
    type MachineCapabilityEntry,
    type MachineConcurrencySnapshot,
} from '@/daemon/machineCapabilities';
import { createPoeBalanceReader } from '@/daemon/poeBalance';
import { sampleMachineCpu, sampleMachineMemory } from '@/daemon/machineResources';
import type { AgentMailClient, DirectoryEntry } from '@/modules/agentMail/agentMail';
import { readPersistedSessions } from '@/persistence';
import {
    createHttpKvClient,
    dispatchPromptToLocalSession,
    isValidTimeZone,
    MACHINE_CAPABILITIES_KV_KEY,
    mutateRoutinesWithCas,
    parseCronExpression,
    QUOTA_KV_KEY,
    readRoutinesFromKv,
    type KvClient,
    type ScheduledRoutine,
} from './routines';
import { postSessionPushEvent } from './pushEvent';

export type YulorToolResponse = { text: string; isError: boolean };

const MAX_RESPONSE_CHARS = 32_000;

function compactJson(value: unknown, maxChars = MAX_RESPONSE_CHARS): string {
    const raw = JSON.stringify(value, null, 2);
    if (raw.length <= maxChars) return raw;
    return raw.slice(0, maxChars) + `\n... (truncated ${raw.length - maxChars} chars; narrow query/limit for full details)`;
}

function extractHttpError(error: unknown, fallback: string): string {
    if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        const data = error.response?.data as Record<string, any> | undefined;
        const baseMsg = data?.errorDetail?.message || data?.error || error.message;
        let msg = String(baseMsg || fallback);
        if (Array.isArray(data?.issues) && data.issues.length > 0 && !msg.includes('(')) {
            const detail = data.issues
                .slice(0, 4)
                .map((it: any) => (it?.path && it.path !== '(root)' ? `${it.path}: ${it.message}` : String(it?.message ?? '')))
                .filter(Boolean)
                .join('; ');
            if (detail) msg = `${msg} (${detail})`;
        }
        return status ? `HTTP ${status}: ${msg}` : msg;
    }
    return error instanceof Error ? error.message : fallback;
}

export interface YulorAccountModelPolicy {
    allowedModels?: Partial<Record<'claude' | 'codex' | 'agy', string[]>>;
    allowedEffortLevels?: string[];
    modelEffortLevels?: Partial<Record<'claude' | 'codex' | 'agy', Record<string, string[]>>>;
    allowFastMode?: boolean;
    workerOnlyEngines?: Array<'claude' | 'codex' | 'agy'>;
    workerOnlyModels?: Partial<Record<'claude' | 'codex' | 'agy', string[]>>;
}

export interface YulorEngineQuotaHeadroom {
    fiveHourRemainingPct?: number;
    sevenDayRemainingPct?: number;
    status: 'ok' | 'low' | 'exhausted' | 'unknown';
}

export interface YulorHardwareHeadroom {
    status: 'ok' | 'busy' | 'tight';
    memoryAvailablePct?: number;
    cpuIdlePct?: number | null;
}

export interface YulorAdminHardware extends YulorHardwareHeadroom {
    memoryTotalGb?: number;
    memoryAvailableGb?: number;
    cpuCores?: number | null;
    cpuUsagePct?: number | null;
    load1m?: number | null;
}

export interface MemberWorkerDispatchCapabilities {
    modelsByEngine?: Partial<Record<'claude' | 'codex' | 'agy', string[]>>;
    effortLevels?: string[];
    effortLevelsByModel?: Partial<Record<'claude' | 'codex' | 'agy', Record<string, string[]>>>;
}

export function buildMemberDispatchCapabilities(
    policy: YulorAccountModelPolicy | null | undefined,
): MemberWorkerDispatchCapabilities | null {
    if (!policy) return null;
    const engines = ['claude', 'codex', 'agy'] as const;
    const modelsByEngine: Partial<Record<'claude' | 'codex' | 'agy', string[]>> = {};
    for (const eng of engines) {
        const interactive = Array.isArray(policy.allowedModels?.[eng]) ? policy.allowedModels![eng]! : [];
        const workerExtra = Array.isArray(policy.workerOnlyModels?.[eng]) ? policy.workerOnlyModels![eng]! : [];
        if (interactive.length > 0) {
            modelsByEngine[eng] = Array.from(new Set([...interactive, ...workerExtra].filter(Boolean)));
        }
    }
    const effortLevels = Array.isArray(policy.allowedEffortLevels) && policy.allowedEffortLevels.length > 0
        ? Array.from(new Set(policy.allowedEffortLevels.filter(Boolean)))
        : undefined;
    const effortLevelsByModel = policy.modelEffortLevels && Object.keys(policy.modelEffortLevels).length > 0
        ? policy.modelEffortLevels
        : undefined;
    const hasModels = Object.keys(modelsByEngine).length > 0;
    if (!hasModels && !effortLevels && !effortLevelsByModel) return null;
    return {
        ...(hasModels ? { modelsByEngine } : {}),
        ...(effortLevels ? { effortLevels } : {}),
        ...(effortLevelsByModel ? { effortLevelsByModel } : {}),
    };
}

export function sanitizeQuotaHeadroomForMember(
    headroom: Record<string, YulorEngineQuotaHeadroom> | undefined,
): Record<string, { status: YulorEngineQuotaHeadroom['status'] }> | undefined {
    if (!headroom) return undefined;
    const out: Record<string, { status: YulorEngineQuotaHeadroom['status'] }> = {};
    for (const [eng, val] of Object.entries(headroom)) {
        if (val && typeof val.status === 'string') {
            out[eng] = { status: val.status };
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeHardwareHeadroomForMember(
    headroom: YulorHardwareHeadroom | undefined,
): { status: YulorHardwareHeadroom['status'] } | undefined {
    if (!headroom || typeof headroom.status !== 'string') return undefined;
    return { status: headroom.status };
}

function foldEgressIntoCliAvailability(
    cliAvailability: Record<string, unknown> | object | undefined,
    egressStatus: Record<string, string> | undefined,
): Record<string, unknown> | undefined {
    if (!cliAvailability) return undefined;
    const base = { ...(cliAvailability as Record<string, unknown>) };
    if (!egressStatus) return base;
    for (const [eng, st] of Object.entries(egressStatus)) {
        if (st === 'unreachable' || st === 'region_restricted') {
            base[eng] = false;
        }
    }
    return base;
}

export interface YulorMachineSummary {
    id: string;
    active: boolean;
    activeAt: number;
    updatedAt: number;
    name?: string;
    platform?: string;
    canExecute?: boolean;
    allowedEngines?: string[];
    agentVersion?: string;
    concurrencyLimits?: { accountLimit: number; machineTotalLimit?: number };
    currentAccountActive?: number;
    cliAvailability?: Record<string, unknown>;
    modelCatalogs?: Record<string, unknown>;
    egressStatus?: Record<string, string>;
    quotaHeadroom?: Record<string, YulorEngineQuotaHeadroom>;
    hardware?: YulorAdminHardware;
    hardwareHeadroom?: YulorHardwareHeadroom;
}

const GIB_BYTES = 1024 ** 3;
const MIB_BYTES = 1024 ** 2;

async function sampleLocalAdminHardware(): Promise<YulorAdminHardware | null> {
    try {
        const [mem, cpu] = await Promise.all([
            sampleMachineMemory().catch(() => null),
            Promise.resolve(sampleMachineCpu()),
        ]);
        const hasMem = Boolean(mem && mem.totalBytes > 0);
        const hasCpu = Boolean(cpu && cpu.cores > 0);
        if (!hasMem && !hasCpu) return null;
        const memPct = hasMem ? Math.round((mem!.availableBytes / mem!.totalBytes) * 1000) / 10 : undefined;
        const memFloor = hasMem
            ? (mem!.totalBytes < 4 * GIB_BYTES ? 512 * MIB_BYTES : Math.max(Math.round(1.5 * GIB_BYTES), Math.floor(mem!.totalBytes * 0.08)))
            : 0;
        const cpuUsage = hasCpu ? Math.round(cpu!.usagePct * 10) / 10 : undefined;
        const cpuIdle = cpuUsage !== undefined ? Math.max(0, Math.min(100, Math.round((100 - cpuUsage) * 10) / 10)) : undefined;
        const memTight = hasMem && (mem!.availableBytes < memFloor || (memPct !== undefined && memPct < 12));
        const cpuTight = cpuUsage !== undefined && cpuUsage >= 90;
        const memBusy = memPct !== undefined && memPct < 22;
        const cpuBusy = cpuUsage !== undefined && cpuUsage >= 75;
        const status: 'ok' | 'busy' | 'tight' =
            (memTight || cpuTight)
                ? 'tight'
                : (memBusy || cpuBusy)
                    ? 'busy'
                    : 'ok';
        return {
            status,
            ...(hasMem ? {
                memoryTotalGb: Math.round((mem!.totalBytes / GIB_BYTES) * 10) / 10,
                memoryAvailableGb: Math.round((mem!.availableBytes / GIB_BYTES) * 10) / 10,
                memoryAvailablePct: memPct,
            } : {}),
            ...(hasCpu ? {
                cpuCores: cpu!.cores,
                cpuUsagePct: cpuUsage,
                cpuIdlePct: cpuIdle,
                ...(typeof cpu!.load1m === 'number' ? { load1m: cpu!.load1m } : {}),
            } : {}),
        };
    } catch {
        return null;
    }
}

export interface YulorToolPort {
    isGroupBot?: boolean;
    sessionId: string;
    sessionTitle(): string;
    machineId(): string | null;
    actorRole?: 'admin' | 'member';
    isSharedRuntime?: boolean;
    webappUrl: string;
    kv: KvClient;
    /** Live sessions by default. Anything that counts concurrency must not ask for inactive ones. */
    listDirectorySessions(options?: { includeInactive?: boolean }): Promise<DirectoryEntry[]>;
    sendMail(toSessionId: string, text: string): Promise<{ ok: boolean; error?: string }>;
    readLocalQuota(force?: boolean): Promise<unknown | null>;
    readLocalCapabilities?: () => Promise<MachineCapabilityEntry | null> | MachineCapabilityEntry | null;
    readLocalConcurrencyLimits?: () => { maxOwner: number; maxSharedAccount: number; maxMachineTotal: number } | null;
    hubWorkerSessionIds?: () => string[];
    readPoeBalance(): Promise<unknown | null>;
    fetchMachines(): Promise<YulorMachineSummary[]>;
    /** Effective model/worker-only policy captured from `/v1/lmc/shared-machines` for non-admin sessions. */
    readAccountModelPolicy?: () => YulorAccountModelPolicy | null;
    /** Opaque self-machine label captured from `/v1/lmc/shared-machines` for non-admin sessions. */
    readSelfOpaqueMachineName?: () => string | null;
    queryUsage(params: { startTime: number; endTime: number; groupBy: 'hour' | 'day' }): Promise<unknown>;
    sendPushEvent(sessionId: string, payload: { kind: 'done' | 'permission' | 'question'; title: string; body: string; data?: Record<string, unknown> }): Promise<unknown>;
    listFiles(limit: number): Promise<unknown>;
    dispatchRoutinePrompt(routine: ScheduledRoutine): Promise<{ delivered: boolean; channel?: string; error?: string }>;
    marketplaceRequest(
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
        path: string,
        body?: unknown,
        opts?: { contentType?: string; headers?: Record<string, string>; timeoutMs?: number },
    ): Promise<unknown>;
    lanSshRequest?(method: 'GET' | 'POST' | 'DELETE', machineId: string, suffix?: string, body?: unknown): Promise<unknown>;
    createSshSetupTicket?(targetOs: 'windows' | 'macos' | 'linux'): Promise<Record<string, any>>;
}

const poeReader = createPoeBalanceReader();

export function createHttpYulorPort(opts: {
    token: string;
    sessionId: string;
    sessionTitle: () => string;
    machineId: () => string | null;
    hubWorkerSessionIds?: () => string[];
    mail: AgentMailClient | null;
    deliverSelf?: (prompt: string, title: string, routineId?: string) => Promise<boolean> | boolean;
    actorRole?: 'admin' | 'member';
    isSharedRuntime?: boolean;
    isSpecialistSession?: boolean;
    serverUrl?: string;
    webappUrl?: string;
}): YulorToolPort {
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const webappUrl = (opts.webappUrl ?? configuration.webappUrl).replace(/\/$/, '');
    const actorRole: 'admin' | 'member' = opts.actorRole ?? (opts.isSharedRuntime ? 'member' : 'admin');
    const isSharedRuntime = Boolean(opts.isSharedRuntime);
    const authHeaders = { Authorization: `Bearer ${opts.token}`, 'Content-Type': 'application/json' };
    const kv = createHttpKvClient(opts.token, base);
    let latestAccountModelPolicy: YulorAccountModelPolicy | null = null;
    let latestSelfOpaqueMachineName: string | null = null;

    return {
        sessionId: opts.sessionId,
        sessionTitle: opts.sessionTitle,
        machineId: opts.machineId,
        actorRole,
        isSharedRuntime,
        webappUrl,
        kv,
        async listDirectorySessions(options) {
            if (!opts.mail) return [];
            return opts.mail.list(options);
        },
        async sendMail(toSessionId: string, text: string) {
            if (!opts.mail) return { ok: false, error: 'Agent mail is unavailable' };
            return opts.mail.send(toSessionId, text, 1);
        },
        async readLocalQuota(force = false) {
            if (actorRole !== 'admin' || !hasAccountQuotaSource()) return null;
            try {
                return await readDashboardQuota(force);
            } catch {
                return null;
            }
        },
        async readLocalCapabilities() {
            if (opts.isSpecialistSession) return null;
            try {
                const machineId = opts.machineId() || os.hostname();
                return buildLocalMachineCapabilities({
                    machineId,
                    includeAccountSlots: actorRole === 'admin' && !isSharedRuntime,
                });
            } catch {
                return null;
            }
        },
        readLocalConcurrencyLimits() {
            if (actorRole !== 'admin' || isSharedRuntime) return null;
            try {
                const limits = readConcurrencyLimits(null, configuration.lmcHomeDir);
                return {
                    maxOwner: limits.maxOwner,
                    maxSharedAccount: limits.maxSharedAccount,
                    maxMachineTotal: limits.maxMachineTotal,
                };
            } catch {
                return null;
            }
        },
        ...(opts.hubWorkerSessionIds ? { hubWorkerSessionIds: opts.hubWorkerSessionIds } : {}),
        async readPoeBalance() {
            if (actorRole !== 'admin') return null;
            try {
                return await poeReader();
            } catch {
                return null;
            }
        },
        async fetchMachines() {
            if (isSharedRuntime) {
                const res = await axios.get<{
                    machines?: Array<{
                        id: string;
                        name?: string;
                        platform?: string;
                        active?: boolean;
                        lastActiveAt?: number;
                        canExecute?: boolean;
                        allowedEngines?: string[];
                        agentVersion?: string;
                        concurrencyLimits?: { accountLimit: number; machineTotalLimit?: number };
                        currentAccountActive?: number;
                        cliAvailability?: Record<string, unknown>;
                        modelCatalogs?: Record<string, unknown>;
                        egressStatus?: Record<string, string>;
                        quotaHeadroom?: Record<string, YulorEngineQuotaHeadroom>;
                        hardwareHeadroom?: YulorHardwareHeadroom;
                    }>;
                    modelPolicy?: YulorAccountModelPolicy;
                }>(
                    `${base}/v1/lmc/shared-machines`,
                    { headers: authHeaders, timeout: 15_000 },
                );
                latestAccountModelPolicy = res.data?.modelPolicy ?? null;
                const list = Array.isArray(res.data?.machines) ? res.data.machines : [];
                const selfId = opts.machineId();
                const selfEntry = selfId ? list.find((m) => m.id === selfId) : undefined;
                if (selfEntry && typeof selfEntry.name === 'string' && selfEntry.name.trim()) {
                    latestSelfOpaqueMachineName = selfEntry.name.trim();
                }
                return list.map((m) => ({
                    id: m.id,
                    name: m.name,
                    platform: m.platform,
                    active: Boolean(m.active),
                    activeAt: typeof m.lastActiveAt === 'number' ? m.lastActiveAt : 0,
                    updatedAt: typeof m.lastActiveAt === 'number' ? m.lastActiveAt : 0,
                    canExecute: m.canExecute,
                    allowedEngines: m.allowedEngines,
                    agentVersion: m.agentVersion,
                    concurrencyLimits: m.concurrencyLimits,
                    ...(typeof m.currentAccountActive === 'number' && Number.isFinite(m.currentAccountActive) && m.currentAccountActive >= 0
                        ? { currentAccountActive: Math.floor(m.currentAccountActive) }
                        : {}),
                    ...(m.cliAvailability ? { cliAvailability: m.cliAvailability } : {}),
                    ...(m.modelCatalogs ? { modelCatalogs: m.modelCatalogs } : {}),
                    ...(m.egressStatus ? { egressStatus: m.egressStatus } : {}),
                    ...(m.quotaHeadroom ? { quotaHeadroom: m.quotaHeadroom } : {}),
                    ...(m.hardwareHeadroom ? { hardwareHeadroom: m.hardwareHeadroom } : {}),
                }));
            }
            const [res, hardwareRes] = await Promise.all([
                axios.get<Array<{ id: string; active: boolean; activeAt: number; updatedAt: number }>>(
                    `${base}/v1/machines`,
                    { headers: authHeaders, timeout: 15_000 },
                ),
                axios.get<{ machines?: Record<string, YulorAdminHardware> }>(
                    `${base}/v1/lmc/machines/hardware`,
                    { headers: authHeaders, timeout: 5_000 },
                ).catch(() => null),
            ]);
            const list = Array.isArray(res.data) ? res.data : [];
            const hardwareByMachine = hardwareRes?.data?.machines && typeof hardwareRes.data.machines === 'object'
                ? hardwareRes.data.machines
                : {};
            const selfId = opts.machineId();
            let localHardwareFallback: YulorAdminHardware | null = null;
            if (selfId && !hardwareByMachine[selfId]) {
                localHardwareFallback = await sampleLocalAdminHardware();
            }
            return list.map((m) => {
                const hw = hardwareByMachine[m.id] ?? (m.id === selfId && m.active ? localHardwareFallback ?? undefined : undefined);
                return {
                    ...m,
                    ...(hw ? { hardware: hw } : {}),
                };
            });
        },
        readAccountModelPolicy() {
            return latestAccountModelPolicy;
        },
        readSelfOpaqueMachineName() {
            return latestSelfOpaqueMachineName;
        },
        async queryUsage(params) {
            if (opts.isSpecialistSession) return null;
            const res = await axios.post(
                `${base}/v1/usage/query`,
                params,
                { headers: authHeaders, timeout: 15_000 },
            );
            return res.data;
        },
        async sendPushEvent(sessionId, payload) {
            return postSessionPushEvent({
                token: opts.token,
                sessionId,
                payload,
                serverUrl: base,
            });
        },
        async listFiles(limit: number) {
            if (isSharedRuntime) {
                const res = await axios.get(
                    `${base}/v1/lmc/runtime/${encodeURIComponent(opts.sessionId)}/published-files`,
                    { params: { limit }, headers: authHeaders, timeout: 15_000 },
                );
                return res.data;
            }
            const res = await axios.get(
                `${base}/v1/files`,
                { params: { limit }, headers: authHeaders, timeout: 15_000 },
            );
            return res.data;
        },
        async dispatchRoutinePrompt(routine: ScheduledRoutine) {
            if (routine.executionMode === 'isolated_worker') {
                if (isSharedRuntime) {
                    return { delivered: false, error: 'Shared-member sessions do not support isolated_worker routines; switch routine to direct mode' };
                }
                // Always queue pendingRunAt in KV so the owning daemon validates/wakes/spawns the isolated child worker cleanly.
                const nowMs = Date.now();
                await mutateRoutinesWithCas(kv, (current) => ({
                    next: current.map(r => (r.id === routine.id ? { ...r, pendingRunAt: nowMs } : r)),
                    result: null,
                }));
                return { delivered: true, channel: 'isolated-worker-queued' };
            }
            if (routine.sessionId === opts.sessionId && opts.deliverSelf) {
                const ok = await opts.deliverSelf(`[定时巡检 · ${routine.title}]\n${routine.prompt}`, routine.title, routine.id);
                if (ok) return { delivered: true, channel: 'current-session' };
            }
            if (!isSharedRuntime) {
                const local = await dispatchPromptToLocalSession(opts.token, routine.sessionId, routine.prompt, routine.title, base, { routineId: routine.id });
                if (local.delivered) return local;
            }
            if (opts.mail && routine.sessionId !== opts.sessionId) {
                const sent = await opts.mail.send(
                    routine.sessionId,
                    `[定时巡检 · ${routine.title}]\n${routine.prompt}`,
                    1,
                    { kind: 'routine', routineTitle: routine.title, routineId: routine.id },
                );
                if (sent.ok) return { delivered: true, channel: 'agent-mail' };
                return { delivered: false, error: sent.error };
            }
            return { delivered: false, error: 'Target session is unavailable for immediate routine dispatch' };
        },
        async marketplaceRequest(method, routePath, body, reqOpts) {
            const isBuf = Buffer.isBuffer(body);
            const contentType = reqOpts?.contentType ?? (body !== undefined ? (isBuf ? 'application/octet-stream' : 'application/json') : undefined);
            const res = await axios.request({
                method,
                url: `${base}${routePath}`,
                headers: {
                    Authorization: `Bearer ${opts.token}`,
                    ...(contentType ? { 'Content-Type': contentType } : {}),
                    ...(reqOpts?.headers ?? {}),
                },
                data: body,
                timeout: reqOpts?.timeoutMs ?? (isBuf ? 60_000 : body !== undefined ? 30_000 : 15_000),
                maxBodyLength: isBuf ? 56 * 1024 * 1024 : 16 * 1024 * 1024,
                maxContentLength: 16 * 1024 * 1024,
            });
            return res.data;
        },
        async lanSshRequest(method, machineId, suffix = '', body) {
            const pathSuffix = suffix ? (suffix.startsWith('/') ? suffix : `/${suffix}`) : '';
            const timeout = pathSuffix.includes('/companion/install')
                ? 125_000
                : pathSuffix.includes('/companion') && method === 'DELETE'
                    ? 45_000
                    : method === 'POST'
                        ? 28_000
                        : 15_000;
            const res = await axios.request({
                method,
                url: `${base}/v1/lmc/machines/${encodeURIComponent(machineId)}/ssh${pathSuffix}`,
                headers: {
                    Authorization: `Bearer ${opts.token}`,
                    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                },
                data: body,
                timeout,
            });
            return res.data;
        },
        async createSshSetupTicket(targetOs) {
            const res = await axios.request({
                method: 'POST',
                url: `${base}/v1/lmc/ssh/setup-ticket`,
                headers: {
                    Authorization: `Bearer ${opts.token}`,
                    'Content-Type': 'application/json',
                },
                data: { targetOs },
                timeout: 15_000,
            });
            return res.data;
        },
    };
}

function assertAdminGovernance(port: YulorToolPort, toolLabel: string): YulorToolResponse | null {
    if (port.actorRole === 'member' || port.isSharedRuntime) {
        return {
            isError: true,
            text: `Refused: ${toolLabel} requires host administrator privileges.`,
        };
    }
    return null;
}

type QuotaSourceKind = 'local-daemon-source' | 'kv-snapshot' | 'merged-local-and-kv' | 'none';

interface KvMachineQuotaRecord {
    host: string;
    publishedAt: number;
    providers: AccountQuotaProvider[];
}

function parseQuotaSnapshotProviders(raw: unknown): AccountQuotaProvider[] | null {
    if (!raw || typeof raw !== 'object') return null;
    const providers = (raw as { providers?: unknown }).providers;
    if (!Array.isArray(providers)) return null;
    return providers as AccountQuotaProvider[];
}

function extractKvQuotaMachines(raw: unknown): Record<string, KvMachineQuotaRecord> | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (!obj.machines || typeof obj.machines !== 'object' || Array.isArray(obj.machines)) return null;
    const out: Record<string, KvMachineQuotaRecord> = {};
    for (const [mId, val] of Object.entries(obj.machines as Record<string, unknown>)) {
        if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
        const entry = val as Record<string, unknown>;
        if (!Array.isArray(entry.providers)) continue;
        out[mId] = {
            host: typeof entry.host === 'string' && entry.host ? entry.host : mId,
            publishedAt: typeof entry.publishedAt === 'number' && Number.isFinite(entry.publishedAt) ? entry.publishedAt : 0,
            providers: entry.providers as AccountQuotaProvider[],
        };
    }
    return Object.keys(out).length > 0 ? out : null;
}

async function resolveMergedQuotaSnapshot(
    port: YulorToolPort,
    forceRefresh: boolean,
    isNonAdmin: boolean,
): Promise<{ providerQuota: unknown; quotaSource: QuotaSourceKind }> {
    if (isNonAdmin) {
        return { providerQuota: null, quotaSource: 'none' };
    }
    const [localQuota, cachedKv] = await Promise.all([
        port.readLocalQuota(forceRefresh).catch(() => null),
        port.kv.get(QUOTA_KV_KEY).catch(() => null),
    ]);
    let kvQuota: unknown = null;
    if (cachedKv?.value) {
        try {
            kvQuota = JSON.parse(cachedKv.value);
        } catch {
            kvQuota = null;
        }
    }

    const localProviders = parseQuotaSnapshotProviders(localQuota);
    const kvMachines = extractKvQuotaMachines(kvQuota);
    const kvProviders = parseQuotaSnapshotProviders(kvQuota);

    if (localProviders && (kvMachines || kvProviders)) {
        const selfId = port.machineId() || 'local';
        const selfHost = os.hostname();
        const entries: MachineQuotaSourceEntry[] = [];
        if (kvMachines) {
            for (const [mId, entry] of Object.entries(kvMachines)) {
                entries.push({
                    machineId: mId,
                    machineName: entry.host,
                    snapshot: { providers: entry.providers },
                });
            }
        } else if (kvProviders) {
            const kvObj = kvQuota as Record<string, unknown>;
            const sourceMachineId = typeof kvObj.sourceMachineId === 'string' && kvObj.sourceMachineId
                ? kvObj.sourceMachineId
                : 'kv-snapshot';
            const sourceHost = typeof kvObj.sourceHost === 'string' && kvObj.sourceHost
                ? kvObj.sourceHost
                : undefined;
            entries.push({
                machineId: sourceMachineId,
                machineName: sourceHost,
                snapshot: { providers: kvProviders },
            });
        }
        entries.push({
            machineId: selfId,
            machineName: selfHost,
            snapshot: {
                providers: localProviders,
                refreshing: Boolean((localQuota as { refreshing?: unknown } | null)?.refreshing),
            },
        });
        const merged = mergeMachineQuotaSnapshots(entries);
        const machinesBreakdown = kvMachines
            ? {
                ...kvMachines,
                [selfId]: {
                    host: selfHost,
                    publishedAt: Date.now(),
                    providers: localProviders,
                },
            }
            : undefined;
        return {
            providerQuota: {
                ...merged,
                ...(machinesBreakdown ? { machines: machinesBreakdown } : {}),
            },
            quotaSource: 'merged-local-and-kv',
        };
    }

    if (localQuota) {
        return { providerQuota: localQuota, quotaSource: 'local-daemon-source' };
    }
    if (kvQuota) {
        return { providerQuota: kvQuota, quotaSource: 'kv-snapshot' };
    }
    return { providerQuota: null, quotaSource: 'none' };
}

async function resolveMachineCapabilities(
    port: YulorToolPort,
    isNonAdmin: boolean,
): Promise<Record<string, MachineCapabilityEntry>> {
    const [kvEntry, localRaw] = await Promise.all([
        isNonAdmin ? Promise.resolve(null) : port.kv.get(MACHINE_CAPABILITIES_KV_KEY).catch(() => null),
        port.readLocalCapabilities
            ? Promise.resolve(port.readLocalCapabilities()).catch(() => null)
            : Promise.resolve(null),
    ]);
    const machines = parseMachineCapabilitiesEnvelope(kvEntry?.value);
    const selfMachineId = port.machineId();
    const local = sanitizeMachineCapabilityEntry(localRaw, selfMachineId ?? undefined);
    if (local) {
        const existing = machines[local.machineId];
        if (existing) {
            const mergedCatalogs: CompactModelCatalogs = {
                ...(existing.modelCatalogs.claude ? { claude: existing.modelCatalogs.claude } : {}),
                ...(existing.modelCatalogs.codex ? { codex: existing.modelCatalogs.codex } : {}),
                ...(existing.modelCatalogs.agy ? { agy: existing.modelCatalogs.agy } : {}),
                ...(local.modelCatalogs.claude ? { claude: local.modelCatalogs.claude } : {}),
                ...(local.modelCatalogs.codex ? { codex: local.modelCatalogs.codex } : {}),
                ...(local.modelCatalogs.agy ? { agy: local.modelCatalogs.agy } : {}),
            };
            const preferDaemonVersion = (daemonVer?: string, sessionVer?: string): string => {
                if (!daemonVer) return sessionVer ?? '';
                if (!sessionVer) return daemonVer;
                const parse = (v: string) => v.split('.').map((n) => Number.parseInt(n, 10) || 0);
                const d = parse(daemonVer);
                const s = parse(sessionVer);
                for (let i = 0; i < Math.max(d.length, s.length); i++) {
                    if ((d[i] ?? 0) !== (s[i] ?? 0)) return (d[i] ?? 0) > (s[i] ?? 0) ? daemonVer : sessionVer;
                }
                return daemonVer;
            };
            machines[local.machineId] = {
                ...existing,
                ...local,
                agentVersion: preferDaemonVersion(existing.agentVersion, local.agentVersion),
                modelCatalogs: mergedCatalogs,
                ...(local.concurrency ?? existing.concurrency ? { concurrency: local.concurrency ?? existing.concurrency } : {}),
            };
        } else {
            machines[local.machineId] = local;
        }
    }
    return machines;
}

interface MachineConcurrencyView {
    currentAccountActive: number;
    activeTotal?: number;
    activeOwner?: number;
    activeShared?: number;
    maxOwner?: number;
    maxSharedAccount?: number;
    maxMachineTotal?: number;
    ownerRemaining?: number | null;
    machineRemaining?: number | null;
    accountLimit?: number;
    accountRemaining?: number | null;
    machineTotalLimit?: number;
    unlimited: boolean;
}

interface CurrentAccountConcurrencySummary {
    totalActiveSessions: number;
    activeByMachine: Record<string, number>;
    activeHubWorkers?: {
        liveCount: number;
        totalBound: number;
        liveSessionIds: string[];
    };
}

function buildAccountAndMachineConcurrency(params: {
    port: YulorToolPort;
    isNonAdmin: boolean;
    visibleSessions: DirectoryEntry[];
    capabilitiesByMachine: Record<string, MachineCapabilityEntry>;
    machines?: Array<{
        id: string;
        name?: string;
        concurrencyLimits?: { accountLimit: number; machineTotalLimit?: number };
        currentAccountActive?: number;
    }>;
}): {
    perMachine: Record<string, MachineConcurrencyView>;
    currentAccountConcurrency: CurrentAccountConcurrencySummary;
} {
    const { port, isNonAdmin, visibleSessions, capabilitiesByMachine, machines = [] } = params;
    const selfMachineId = port.machineId();
    const selfHost = os.hostname();
    const localLimits = !isNonAdmin && port.readLocalConcurrencyLimits
        ? (() => {
            try { return port.readLocalConcurrencyLimits(); } catch { return null; }
        })()
        : null;

    const allMachineIds = new Set<string>([
        ...machines.map((m) => m.id),
        ...Object.keys(capabilitiesByMachine),
        ...(selfMachineId ? [selfMachineId] : []),
    ]);
    const machineInfoById = new Map(machines.map((m) => [m.id, m]));

    // Map machine aliases -> machineId so directory entries (which carry machine hostname) match accurately.
    const aliasToMachineId = new Map<string, string>();
    for (const mId of allMachineIds) {
        const info = machineInfoById.get(mId);
        const cap = capabilitiesByMachine[mId];
        const aliases = [
            mId,
            info?.name,
            cap?.hostname,
            mId === selfMachineId ? selfHost : undefined,
        ];
        for (const alias of aliases) {
            if (alias && alias.trim()) {
                aliasToMachineId.set(alias.trim().toLowerCase(), mId);
            }
        }
    }

    const accountCountByMachineId = new Map<string, number>();
    const unmatchedMachineCounts = new Map<string, number>();
    let selfSeenInDirectory = false;
    for (const entry of visibleSessions) {
        if (entry.sessionId === port.sessionId) selfSeenInDirectory = true;
        const machineName = (entry.descriptor.machine || '').trim();
        const matchedId = machineName ? aliasToMachineId.get(machineName.toLowerCase()) : undefined;
        if (matchedId) {
            accountCountByMachineId.set(matchedId, (accountCountByMachineId.get(matchedId) ?? 0) + 1);
        } else {
            const key = machineName || 'unknown';
            unmatchedMachineCounts.set(key, (unmatchedMachineCounts.get(key) ?? 0) + 1);
        }
    }
    if (!selfSeenInDirectory) {
        if (selfMachineId) {
            accountCountByMachineId.set(selfMachineId, (accountCountByMachineId.get(selfMachineId) ?? 0) + 1);
        } else {
            unmatchedMachineCounts.set(selfHost, (unmatchedMachineCounts.get(selfHost) ?? 0) + 1);
        }
    }

    const perMachine: Record<string, MachineConcurrencyView> = {};
    const activeByMachine: CurrentAccountConcurrencySummary['activeByMachine'] = {};
    const hasServerPerMachineCounts = isNonAdmin
        && machines.some((m) => typeof m.currentAccountActive === 'number' && Number.isFinite(m.currentAccountActive));

    for (const mId of allMachineIds) {
        const info = machineInfoById.get(mId);
        const cap = capabilitiesByMachine[mId];
        const machineLabel = isNonAdmin
            ? (info?.name || '云端节点')
            : (cap?.hostname ?? info?.name ?? (mId === selfMachineId ? selfHost : mId));
        const dirActive = accountCountByMachineId.get(mId) ?? 0;
        const serverActive = isNonAdmin && typeof info?.currentAccountActive === 'number' && Number.isFinite(info.currentAccountActive)
            ? Math.max(0, Math.floor(info.currentAccountActive))
            : undefined;
        const currentAccountActive = serverActive !== undefined
            ? (mId === selfMachineId ? Math.max(serverActive, dirActive, 1) : serverActive)
            : dirActive;

        let hostSnapshot: MachineConcurrencySnapshot | undefined = !isNonAdmin ? cap?.concurrency : undefined;
        if (!hostSnapshot && !isNonAdmin && mId === selfMachineId && localLimits) {
            hostSnapshot = buildMachineConcurrencySnapshot({
                activeTotal: currentAccountActive,
                activeOwner: currentAccountActive,
                activeShared: 0,
                maxOwner: localLimits.maxOwner,
                maxSharedAccount: localLimits.maxSharedAccount,
                maxMachineTotal: localLimits.maxMachineTotal,
            });
        }

        if (hostSnapshot) {
            const view: MachineConcurrencyView = {
                ...hostSnapshot,
                currentAccountActive,
            };
            perMachine[mId] = view;
            if (currentAccountActive > 0) {
                activeByMachine[machineLabel] = (activeByMachine[machineLabel] ?? 0) + currentAccountActive;
            }
        } else if (info?.concurrencyLimits) {
            const accountLimit = info.concurrencyLimits.accountLimit;
            const machineTotalLimit = isNonAdmin ? undefined : info.concurrencyLimits.machineTotalLimit;
            const accountRemaining = accountLimit === 0 ? null : Math.max(0, accountLimit - currentAccountActive);
            const unlimited = accountLimit === 0 && (machineTotalLimit === undefined || machineTotalLimit === 0);
            perMachine[mId] = {
                currentAccountActive,
                accountLimit,
                accountRemaining,
                ...(machineTotalLimit !== undefined ? { machineTotalLimit } : {}),
                unlimited,
            };
            if (currentAccountActive > 0) {
                activeByMachine[machineLabel] = (activeByMachine[machineLabel] ?? 0) + currentAccountActive;
            }
        } else if (currentAccountActive > 0) {
            activeByMachine[machineLabel] = (activeByMachine[machineLabel] ?? 0) + currentAccountActive;
        }
    }

    const dirTotal = visibleSessions.length + (selfSeenInDirectory ? 0 : 1);
    const summedPerMachineActive = Object.values(activeByMachine).reduce((sum, n) => sum + n, 0);
    if (hasServerPerMachineCounts) {
        const unaccounted = Math.max(0, dirTotal - summedPerMachineActive);
        if (unaccounted > 0) {
            activeByMachine['云端节点'] = (activeByMachine['云端节点'] ?? 0) + unaccounted;
        }
    } else {
        for (const [name, count] of unmatchedMachineCounts.entries()) {
            if (count > 0) {
                const key = isNonAdmin ? '云端节点' : name;
                activeByMachine[key] = (activeByMachine[key] ?? 0) + count;
            }
        }
    }

    let activeHubWorkers: CurrentAccountConcurrencySummary['activeHubWorkers'];
    if (typeof port.hubWorkerSessionIds === 'function') {
        try {
            const boundIds = [...new Set(port.hubWorkerSessionIds().filter((id) => typeof id === 'string' && id.length > 0))];
            const livePeerIds = new Set(visibleSessions.map((s) => s.sessionId));
            const liveSessionIds = boundIds.filter((id) => livePeerIds.has(id));
            activeHubWorkers = {
                liveCount: liveSessionIds.length,
                totalBound: boundIds.length,
                liveSessionIds,
            };
        } catch {
            activeHubWorkers = undefined;
        }
    }

    const totalActiveSessions = hasServerPerMachineCounts
        ? Math.max(dirTotal, summedPerMachineActive)
        : dirTotal;
    return {
        perMachine,
        currentAccountConcurrency: {
            totalActiveSessions,
            activeByMachine,
            ...(activeHubWorkers ? { activeHubWorkers } : {}),
        },
    };
}

function buildCompactCliCapabilitiesByMachine(
    capsMap: Record<string, MachineCapabilityEntry>,
    concurrencyByMachine: Record<string, MachineConcurrencyView> = {},
) {
    const out: Record<string, {
        hostname: string;
        platform: string;
        agentVersion: string;
        cliAvailability: MachineCapabilityEntry['cliAvailability'];
        claudeProvider: 'poe' | 'native';
        cliAccounts?: MachineCapabilityEntry['cliAccounts'];
        concurrency?: MachineConcurrencyView;
        updatedAt: string;
        modelsByCli: Partial<Record<'claude' | 'codex' | 'agy', {
            source?: 'native' | 'poe';
            stale?: boolean;
            defaultModel: string | null;
            modelIds: string[];
            effortsByModel: Record<string, string[]>;
        }>>;
    }> = {};

    for (const [mId, cap] of Object.entries(capsMap)) {
        const modelsByCli: Partial<Record<'claude' | 'codex' | 'agy', {
            source?: 'native' | 'poe';
            stale?: boolean;
            defaultModel: string | null;
            modelIds: string[];
            effortsByModel: Record<string, string[]>;
        }>> = {};
        for (const engine of ['claude', 'codex', 'agy'] as const) {
            const cat = cap.modelCatalogs[engine];
            if (!cat) continue;
            const defaultModel = cat.models.find((m) => m.isDefault)?.id ?? cat.models[0]?.id ?? null;
            const effortsByModel: Record<string, string[]> = {};
            for (const m of cat.models) {
                if (Array.isArray(m.efforts)) {
                    effortsByModel[m.id] = m.efforts;
                }
            }
            modelsByCli[engine] = {
                ...(cat.source ? { source: cat.source } : {}),
                ...(typeof cat.stale === 'boolean' ? { stale: cat.stale } : {}),
                defaultModel,
                modelIds: cat.models.map((m) => m.id),
                effortsByModel,
            };
        }
        const concurrency = concurrencyByMachine[mId];
        out[mId] = {
            hostname: cap.hostname,
            platform: cap.platform,
            agentVersion: cap.agentVersion,
            cliAvailability: cap.cliAvailability,
            claudeProvider: cap.claudeProvider,
            ...(cap.cliAccounts ? { cliAccounts: cap.cliAccounts } : {}),
            ...(concurrency ? { concurrency } : {}),
            updatedAt: new Date(cap.updatedAt).toISOString(),
            modelsByCli,
        };
    }
    return out;
}

function summarizeQuotaWindow(win: AccountQuotaWindow | undefined) {
    if (!win) return null;
    return {
        remaining: win.remaining ?? null,
        resetsAt: typeof win.resetsAt === 'number' && Number.isFinite(win.resetsAt)
            ? new Date(win.resetsAt).toISOString()
            : null,
        ...(win.pending ? { pending: true } : {}),
    };
}

function buildConciseQuotaSummary(
    quotaSource: QuotaSourceKind,
    providerQuota: unknown,
    poeBalance: unknown,
) {
    const providers = parseQuotaSnapshotProviders(providerQuota) ?? [];
    const summarizedProviders = providers.map((p) => {
        const windows = Array.isArray(p.windows) ? p.windows : [];
        const fiveHour = summarizeQuotaWindow(windows.find((w) => w.id === 'five_hour'));
        const sevenDay = summarizeQuotaWindow(windows.find((w) => w.id === 'seven_day'));
        const fableWeek = summarizeQuotaWindow(windows.find((w) => w.id === 'fable_week'));
        const groups = Array.isArray(p.groups) && p.groups.length > 0
            ? p.groups.map((g) => ({
                id: g.id,
                fiveHour: summarizeQuotaWindow(g.windows?.find((w) => w.id === 'five_hour')),
                sevenDay: summarizeQuotaWindow(g.windows?.find((w) => w.id === 'seven_day')),
            }))
            : undefined;
        const usageCredits = p.usageCredits && typeof p.usageCredits === 'object'
            ? {
                balance: p.usageCredits.balance ?? null,
                unlimited: Boolean(p.usageCredits.unlimited),
                stale: Boolean(p.usageCredits.stale),
            }
            : undefined;
        return {
            engine: p.engine,
            ...(p.poolId ? { poolId: p.poolId } : {}),
            ...(p.accountLabel ? { accountLabel: p.accountLabel } : {}),
            ...(p.machineNames?.length ? { machineNames: p.machineNames } : {}),
            ...(p.status ? { status: p.status } : {}),
            stale: Boolean(p.stale),
            refreshFailed: Boolean(p.refreshFailed),
            capturedAt: typeof p.capturedAt === 'number' && Number.isFinite(p.capturedAt)
                ? new Date(p.capturedAt).toISOString()
                : null,
            fiveHour,
            sevenDay,
            ...(fableWeek ? { fableWeek } : {}),
            ...(groups ? { groups } : {}),
            ...(usageCredits ? { usageCredits } : {}),
        };
    });

    const poeObj = poeBalance && typeof poeBalance === 'object' ? (poeBalance as Partial<PoeBalance>) : null;
    const poeSummary = poeObj && (typeof poeObj.points === 'number' || (poeObj.status && poeObj.status !== 'unconfigured'))
        ? {
            points: typeof poeObj.points === 'number' ? poeObj.points : null,
            ...(poeObj.status ? { status: poeObj.status } : {}),
            ...(typeof poeObj.stale === 'boolean' ? { stale: poeObj.stale } : {}),
        }
        : null;

    return {
        source: quotaSource,
        providers: summarizedProviders,
        ...(poeSummary ? { poe: poeSummary } : {}),
    };
}

export async function runGetQuotaStatus(
    port: YulorToolPort,
    args: { include_usage_hours?: number; force_refresh?: boolean },
): Promise<YulorToolResponse> {
    try {
        const hours = args.include_usage_hours ?? 24;
        const now = Date.now();
        const isNonAdmin = Boolean(port.actorRole === 'member' || port.isSharedRuntime);

        const [quotaResult, capabilitiesByMachine, directory, poeBalance, usage, fetchedMachines] = await Promise.all([
            resolveMergedQuotaSnapshot(port, args.force_refresh === true, isNonAdmin),
            resolveMachineCapabilities(port, isNonAdmin),
            port.listDirectorySessions().catch(() => [] as DirectoryEntry[]),
            isNonAdmin ? Promise.resolve(null) : port.readPoeBalance().catch(() => null),
            port.queryUsage({
                startTime: Math.floor((now - hours * 3600_000) / 1000),
                endTime: Math.floor(now / 1000),
                groupBy: hours <= 48 ? 'hour' : 'day',
            }).catch((error) => ({ error: extractHttpError(error, 'usage query failed') })),
            port.fetchMachines().catch(() => [] as YulorMachineSummary[]),
        ]);

        const concurrency = buildAccountAndMachineConcurrency({
            port,
            isNonAdmin,
            visibleSessions: directory,
            capabilitiesByMachine,
            machines: isNonAdmin ? fetchedMachines : undefined,
        });

        const quotaHeadroomByMachine: Record<string, {
            id: string;
            active: boolean;
            allowedEngines?: string[];
            egressStatus?: Record<string, string>;
            quotaHeadroom: Record<string, { status: YulorEngineQuotaHeadroom['status'] } | YulorEngineQuotaHeadroom>;
            hardwareHeadroom?: { status: YulorHardwareHeadroom['status'] } | YulorHardwareHeadroom;
        }> = {};
        const hardwareByMachine: Record<string, YulorAdminHardware | { status: YulorHardwareHeadroom['status'] }> = {};
        fetchedMachines.forEach((m, index) => {
            const cap = capabilitiesByMachine[m.id];
            const label = isNonAdmin ? (m.name || `云端节点 ${index + 1}`) : (m.name || cap?.hostname || m.id);
            if (isNonAdmin) {
                const sanitizedQuota = sanitizeQuotaHeadroomForMember(m.quotaHeadroom);
                const sanitizedHw = sanitizeHardwareHeadroomForMember(m.hardwareHeadroom);
                if (sanitizedQuota) {
                    quotaHeadroomByMachine[label] = {
                        id: m.id,
                        active: m.active,
                        ...(Array.isArray(m.allowedEngines) ? { allowedEngines: m.allowedEngines } : {}),
                        quotaHeadroom: sanitizedQuota,
                        ...(sanitizedHw ? { hardwareHeadroom: sanitizedHw } : {}),
                    };
                }
                if (sanitizedHw) {
                    hardwareByMachine[label] = sanitizedHw;
                }
            } else if (m.hardware) {
                hardwareByMachine[label] = m.hardware;
            }
        });
        const hasSharedHeadroom = Object.keys(quotaHeadroomByMachine).length > 0;
        const hasHardwareSummary = Object.keys(hardwareByMachine).length > 0;
        const rawAccountModelPolicy = isNonAdmin ? (port.readAccountModelPolicy?.() ?? null) : null;
        const workerDispatchCapabilities = isNonAdmin ? buildMemberDispatchCapabilities(rawAccountModelPolicy) : null;

        return {
            isError: false,
            text: compactJson({
                capturedAt: new Date(now).toISOString(),
                quotaSource: isNonAdmin && hasSharedHeadroom ? 'managed-nodes' : quotaResult.quotaSource,
                providerQuota: quotaResult.providerQuota,
                ...(hasSharedHeadroom ? { quotaHeadroomByMachine } : {}),
                ...(hasHardwareSummary ? { hardwareByMachine } : {}),
                ...(workerDispatchCapabilities ? { workerDispatchCapabilities } : {}),
                poeBalance,
                currentAccountConcurrency: concurrency.currentAccountConcurrency,
                ...(!isNonAdmin ? { cliCapabilitiesByMachine: buildCompactCliCapabilitiesByMachine(capabilitiesByMachine, concurrency.perMachine) } : {}),
                usageSummary: { hours, data: usage },
            }),
        };
    } catch (error) {
        return { isError: true, text: `get_quota_status failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runListMachines(
    port: YulorToolPort,
    args: { include_offline?: boolean },
): Promise<YulorToolResponse> {
    try {
        const includeOffline = args.include_offline !== false;
        const isNonAdmin = Boolean(port.actorRole === 'member' || port.isSharedRuntime);
        const [machines, directory, capabilitiesByMachine, quotaResult, poeBalance] = await Promise.all([
            port.fetchMachines(),
            port.listDirectorySessions(),
            resolveMachineCapabilities(port, isNonAdmin),
            resolveMergedQuotaSnapshot(port, false, isNonAdmin),
            isNonAdmin ? Promise.resolve(null) : port.readPoeBalance().catch(() => null),
        ]);

        const concurrency = buildAccountAndMachineConcurrency({
            port,
            isNonAdmin,
            visibleSessions: directory,
            capabilitiesByMachine,
            machines,
        });
        const selfMachineId = port.machineId();
        const selfHost = os.hostname();
        const filtered = includeOffline ? machines : machines.filter(m => m.active);
        const machineLabelById = new Map<string, string>();
        filtered.forEach((m, index) => {
            machineLabelById.set(m.id, isNonAdmin ? (m.name || `云端节点 ${index + 1}`) : (m.name || m.id));
        });
        const sessionsByMachine = new Map<string, Array<{ sessionId: string; engine: string; title: string; path?: string }>>();
        for (const entry of directory) {
            const rawMachine = entry.descriptor.machine || 'unknown';
            const key = isNonAdmin
                ? (machineLabelById.get(rawMachine) ?? (rawMachine === selfHost && selfMachineId ? machineLabelById.get(selfMachineId) : undefined) ?? '云端节点')
                : rawMachine;
            const list = sessionsByMachine.get(key) ?? [];
            list.push({
                sessionId: entry.sessionId,
                engine: entry.descriptor.engine,
                title: entry.descriptor.title,
                ...(!isNonAdmin && entry.descriptor.path ? { path: entry.descriptor.path } : {}),
            });
            sessionsByMachine.set(key, list);
        }

        const rawAccountModelPolicy = port.readAccountModelPolicy?.() ?? null;
        const workerDispatchCapabilities = isNonAdmin ? buildMemberDispatchCapabilities(rawAccountModelPolicy) : null;
        const adminQuotaSummary = buildConciseQuotaSummary(quotaResult.quotaSource, quotaResult.providerQuota, poeBalance);
        const sharedQuotaHeadroomByMachine: Record<string, Record<string, { status: YulorEngineQuotaHeadroom['status'] }>> = {};
        if (isNonAdmin) {
            filtered.forEach((m, index) => {
                const sanitized = sanitizeQuotaHeadroomForMember(m.quotaHeadroom);
                if (sanitized) {
                    sharedQuotaHeadroomByMachine[m.name || `云端节点 ${index + 1}`] = sanitized;
                }
            });
        }
        const effectiveQuotaSummary = isNonAdmin && Object.keys(sharedQuotaHeadroomByMachine).length > 0
            ? { source: 'managed-nodes', byMachine: sharedQuotaHeadroomByMachine }
            : adminQuotaSummary;
        const selfOpaqueName = (selfMachineId && machineLabelById.get(selfMachineId)) || '云端节点';

        return {
            isError: false,
            text: compactJson({
                currentMachine: isNonAdmin
                    ? { id: selfMachineId, name: selfOpaqueName }
                    : { id: selfMachineId, hostname: selfHost },
                machines: filtered.map((m, index) => {
                    const cap = capabilitiesByMachine[m.id];
                    const machineConcurrency = concurrency.perMachine[m.id];
                    const hostname = isNonAdmin ? undefined : (cap?.hostname ?? (m.id === selfMachineId ? selfHost : undefined));
                    const platform = isNonAdmin ? undefined : (m.platform ?? cap?.platform);
                    const agentVersion = isNonAdmin ? undefined : (m.agentVersion ?? cap?.agentVersion);
                    const rawCliAvailability = m.cliAvailability ?? cap?.cliAvailability;
                    const mergedCliAvailability = isNonAdmin
                        ? foldEgressIntoCliAvailability(rawCliAvailability, m.egressStatus)
                        : rawCliAvailability;
                    const mergedModelCatalogs = m.modelCatalogs ?? cap?.modelCatalogs;
                    const memberName = isNonAdmin ? (m.name || `云端节点 ${index + 1}`) : m.name;
                    const memberConcurrencyLimits = m.concurrencyLimits
                        ? (isNonAdmin ? { accountLimit: m.concurrencyLimits.accountLimit } : m.concurrencyLimits)
                        : undefined;
                    const memberQuotaHeadroom = isNonAdmin
                        ? sanitizeQuotaHeadroomForMember(m.quotaHeadroom)
                        : (m.quotaHeadroom && Object.keys(m.quotaHeadroom).length > 0 ? m.quotaHeadroom : undefined);
                    const memberHardwareHeadroom = isNonAdmin
                        ? sanitizeHardwareHeadroomForMember(m.hardwareHeadroom)
                        : undefined;
                    return {
                        id: m.id,
                        ...(memberName ? { name: memberName } : {}),
                        ...(hostname ? { hostname } : {}),
                        ...(platform ? { platform } : {}),
                        isCurrentMachine: m.id === selfMachineId,
                        active: m.active,
                        lastActiveAt: m.activeAt ? new Date(m.activeAt).toISOString() : null,
                        ...(typeof m.canExecute === 'boolean' ? { canExecute: m.canExecute } : {}),
                        ...(Array.isArray(m.allowedEngines) ? { allowedEngines: m.allowedEngines } : {}),
                        ...(agentVersion ? { agentVersion } : {}),
                        ...(memberConcurrencyLimits ? { concurrencyLimits: memberConcurrencyLimits } : {}),
                        ...(machineConcurrency ? { concurrency: machineConcurrency } : {}),
                        ...(!isNonAdmin && m.egressStatus ? { egressStatus: m.egressStatus } : {}),
                        ...(memberQuotaHeadroom ? { quotaHeadroom: memberQuotaHeadroom } : {}),
                        ...(!isNonAdmin && m.hardware ? { hardware: m.hardware } : {}),
                        ...(memberHardwareHeadroom ? { hardwareHeadroom: memberHardwareHeadroom } : {}),
                        ...(mergedCliAvailability ? { cliAvailability: mergedCliAvailability } : {}),
                        ...(!isNonAdmin && cap?.cliAccounts ? { cliAccounts: cap.cliAccounts } : {}),
                        ...(!isNonAdmin && cap?.claudeProvider ? { claudeProvider: cap.claudeProvider } : {}),
                        ...(mergedModelCatalogs ? { modelCatalogs: mergedModelCatalogs } : {}),
                        ...(!isNonAdmin && cap ? { capabilitiesUpdatedAt: new Date(cap.updatedAt).toISOString() } : {}),
                    };
                }),
                ...(!isNonAdmin && rawAccountModelPolicy ? { accountModelPolicy: rawAccountModelPolicy } : {}),
                ...(workerDispatchCapabilities ? { workerDispatchCapabilities } : {}),
                currentAccountConcurrency: concurrency.currentAccountConcurrency,
                quotaSummary: effectiveQuotaSummary,
                liveSessionsByMachineName: Object.fromEntries(sessionsByMachine.entries()),
            }),
        };
    } catch (error) {
        return { isError: true, text: `list_machines failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runSendNotification(
    port: YulorToolPort,
    args: { title: string; body: string; kind?: 'done' | 'permission' | 'question'; session_id?: string },
): Promise<YulorToolResponse> {
    try {
        const targetSessionId = args.session_id?.trim() || port.sessionId;
        const result = await port.sendPushEvent(targetSessionId, {
            kind: args.kind ?? 'done',
            title: args.title.trim(),
            body: args.body.trim(),
            data: { source: 'agent-mcp', sessionId: targetSessionId },
        });
        return { isError: false, text: compactJson({ sessionId: targetSessionId, delivery: result }) };
    } catch (error) {
        return { isError: true, text: `send_notification failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runGetWorkspaceRecap(
    port: YulorToolPort,
    args: { hours?: number },
): Promise<YulorToolResponse> {
    try {
        const hours = args.hours ?? 24;
        const now = Date.now();
        const [sessions, usage, routinesData] = await Promise.all([
            port.listDirectorySessions({ includeInactive: true }),
            port.queryUsage({
                startTime: Math.floor((now - hours * 3600_000) / 1000),
                endTime: Math.floor(now / 1000),
                groupBy: hours <= 48 ? 'hour' : 'day',
            }).catch((error) => ({ error: extractHttpError(error, 'usage query failed') })),
            readRoutinesFromKv(port.kv).catch(() => ({ routines: [] as ScheduledRoutine[], version: -1 })),
        ]);

        const isNonAdmin = port.actorRole === 'member' || port.isSharedRuntime;
        const visibleSessions = sessions.filter((entry) => entry.descriptor?.isolated !== true || entry.sessionId === port.sessionId);
        const directory = visibleSessions.filter((entry) => entry.active !== false);
        const windowStart = now - hours * 3600_000;
        const inactive = visibleSessions.filter((entry) => entry.active === false && !(Date.parse(entry.updatedAt) < windowStart));
        const describeSession = (e: DirectoryEntry) => ({
            sessionId: e.sessionId,
            machine: e.descriptor.machine,
            engine: e.descriptor.engine,
            title: e.descriptor.title,
            path: e.descriptor.path ?? null,
            active: e.active !== false,
            updatedAt: e.updatedAt,
        });
        const persistedCount = isNonAdmin ? directory.length : Object.keys(readPersistedSessions()).length;

        return {
            isError: false,
            text: compactJson({
                generatedAt: new Date(now).toISOString(),
                windowHours: hours,
                currentSession: { id: port.sessionId, title: port.sessionTitle() },
                activeSessions: directory.map(describeSession),
                inactiveSessions: inactive.map(describeSession),
                localPersistedSessionCount: persistedCount,
                routines: routinesData.routines.map(r => ({
                    id: r.id,
                    title: r.title,
                    sessionId: r.sessionId,
                    enabled: r.enabled,
                    scheduleKind: r.scheduleKind,
                    timeOfDay: r.timeOfDay ?? null,
                    intervalMinutes: r.intervalMinutes ?? null,
                    lastRunAt: r.lastRunAt ? new Date(r.lastRunAt).toISOString() : null,
                    lastStatus: r.lastStatus ?? null,
                    lastError: r.lastError ?? null,
                })),
                usage,
            }),
        };
    } catch (error) {
        return { isError: true, text: `get_workspace_recap failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runListPublishedFiles(
    port: YulorToolPort,
    args: { limit?: number },
): Promise<YulorToolResponse> {
    try {
        const limit = Math.max(1, Math.min(100, args.limit ?? 20));
        const raw = (await port.listFiles(limit)) as { files?: Array<Record<string, any>> } | Array<Record<string, any>>;
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.files) ? raw.files : [];
        const items = list.slice(0, limit).map(file => ({
            id: file.id,
            state: file.state,
            size: typeof file.size === 'string' ? Number(file.size) : file.size,
            createdAt: file.createdAt,
            updatedAt: file.updatedAt,
            url: file.id ? `${port.webappUrl}/saved-files/${encodeURIComponent(String(file.id))}` : null,
        }));
        return {
            isError: false,
            text: compactJson({
                count: items.length,
                files: items,
                note: 'Saved file manifests are end-to-end encrypted; open the signed-in Yulor link to view filenames or download.',
            }),
        };
    } catch (error) {
        return { isError: true, text: `list_published_files failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

function normalizeOptionalPersonaText(value: string | null | undefined, maxLen: number): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    return sanitizeAgentPersonaText(value, maxLen) ?? null;
}

export async function runManageRoutines(
    port: YulorToolPort,
    args: {
        action: 'list' | 'upsert' | 'toggle' | 'delete' | 'run_now';
        id?: string;
        title?: string;
        session_id?: string;
        prompt?: string;
        schedule_kind?: 'interval' | 'daily' | 'weekdays' | 'cron';
        interval_minutes?: number;
        time_of_day?: string;
        cron_expression?: string;
        timezone?: string;
        max_runs?: number | null;
        enabled?: boolean;
        execution_mode?: 'direct' | 'isolated_worker';
        report_to_hub?: 'always' | 'on_change_or_error' | 'never';
        last_summary?: string;
        agent_name?: string | null;
        agent_role?: string | null;
        agent_icon?: AgentPersonaIcon | null;
    },
): Promise<YulorToolResponse> {
    try {
        if (args.action === 'list') {
            const { routines, version } = await readRoutinesFromKv(port.kv);
            return { isError: false, text: compactJson({ version, count: routines.length, routines }) };
        }

        if (args.action === 'upsert') {
            const trimmedCron = args.cron_expression?.trim();
            const trimmedTz = args.timezone?.trim();
            if (trimmedCron !== undefined && trimmedCron !== '' && !parseCronExpression(trimmedCron)) {
                return {
                    isError: true,
                    text: `Invalid 5-field cron_expression "${trimmedCron}". Expected "min hour dom month dow" (e.g. "0 8 * * 1-5").`,
                };
            }
            if (trimmedTz !== undefined && trimmedTz !== '' && !isValidTimeZone(trimmedTz)) {
                return {
                    isError: true,
                    text: `Invalid IANA timezone "${trimmedTz}". Use e.g. "UTC" or "Asia/Shanghai".`,
                };
            }
            if (port.isSharedRuntime && args.execution_mode === 'isolated_worker') {
                return {
                    isError: true,
                    text: 'Shared-member sessions do not support execution_mode="isolated_worker"; use execution_mode="direct".',
                };
            }
            const now = Date.now();
            const out = await mutateRoutinesWithCas(port.kv, (current) => {
                const existing = args.id ? current.find(r => r.id === args.id) : undefined;
                if (existing) {
                    const nextKind = args.schedule_kind
                        ?? (trimmedCron ? 'cron' : existing.scheduleKind);
                    const nextCron = trimmedCron !== undefined
                        ? (trimmedCron || undefined)
                        : existing.cronExpression;
                    if (nextKind === 'cron' && !parseCronExpression(nextCron)) {
                        throw new Error('Cron routine requires a valid 5-field cron_expression.');
                    }
                    const nextTz = trimmedTz !== undefined
                        ? (trimmedTz || undefined)
                        : existing.timezone;
                    const nextMaxRuns = args.max_runs !== undefined ? args.max_runs : existing.maxRuns;
                    const nextEnabled = args.enabled ?? existing.enabled;
                    const currentRuns = existing.runCount ?? 0;
                    const resetRuns = nextEnabled
                        && typeof nextMaxRuns === 'number'
                        && nextMaxRuns > 0
                        && currentRuns >= nextMaxRuns;
                    const nextSessionId = args.session_id?.trim() || existing.sessionId;
                    const sessionChanged = nextSessionId !== existing.sessionId;
                    const nextExecutionMode = args.execution_mode ?? existing.executionMode;
                    const nextReportToHub = args.report_to_hub
                        ?? existing.reportToHub
                        ?? (nextExecutionMode === 'isolated_worker' ? 'always' : undefined);
                    const nextSummary = args.last_summary !== undefined
                        ? (args.last_summary.trim().slice(0, 300) || null)
                        : existing.lastSummary;
                    const nextAgentName = normalizeOptionalPersonaText(args.agent_name, 32);
                    const nextAgentRole = normalizeOptionalPersonaText(args.agent_role, 24);
                    const updated: ScheduledRoutine = {
                        ...existing,
                        title: args.title?.trim() || existing.title,
                        sessionId: nextSessionId,
                        prompt: args.prompt?.trim() || existing.prompt,
                        scheduleKind: nextKind,
                        intervalMinutes: args.interval_minutes ?? existing.intervalMinutes,
                        timeOfDay: args.time_of_day ?? existing.timeOfDay,
                        cronExpression: nextCron,
                        timezone: nextTz,
                        maxRuns: nextMaxRuns,
                        runCount: resetRuns ? 0 : existing.runCount,
                        enabled: nextEnabled,
                        ...(sessionChanged ? { workerSessionId: null } : {}),
                        ...(nextExecutionMode ? { executionMode: nextExecutionMode } : {}),
                        ...(nextReportToHub ? { reportToHub: nextReportToHub } : {}),
                        ...(nextSummary !== undefined ? { lastSummary: nextSummary } : {}),
                        ...(nextAgentName !== undefined ? { agentName: nextAgentName } : {}),
                        ...(nextAgentRole !== undefined ? { agentRole: nextAgentRole } : {}),
                        ...(args.agent_icon !== undefined ? { agentIcon: args.agent_icon } : {}),
                    };
                    return {
                        next: current.map(r => (r.id === existing.id ? updated : r)),
                        result: { mode: 'updated', routine: updated },
                    };
                }
                if (!args.title?.trim() || !args.prompt?.trim()) {
                    throw new Error('Creating a routine requires both title and prompt.');
                }
                if (current.length >= 50) {
                    throw new Error('Maximum of 50 routines reached; delete an unused routine first.');
                }
                const nextKind = args.schedule_kind ?? (trimmedCron ? 'cron' : 'daily');
                if (nextKind === 'cron' && !parseCronExpression(trimmedCron)) {
                    throw new Error('Creating a cron routine requires a valid 5-field cron_expression.');
                }
                const nextExecutionMode = args.execution_mode ?? (port.isSharedRuntime ? 'direct' : 'isolated_worker');
                const nextReportToHub = args.report_to_hub ?? (nextExecutionMode === 'isolated_worker' ? 'always' : undefined);
                const nextAgentName = normalizeOptionalPersonaText(args.agent_name, 32);
                const nextAgentRole = normalizeOptionalPersonaText(args.agent_role, 24);
                const created: ScheduledRoutine = {
                    id: args.id?.trim() || `rt_${now}_${Math.random().toString(36).slice(2, 7)}`,
                    title: args.title.trim(),
                    sessionId: args.session_id?.trim() || port.sessionId,
                    prompt: args.prompt.trim(),
                    scheduleKind: nextKind,
                    intervalMinutes: args.interval_minutes ?? 60,
                    timeOfDay: args.time_of_day ?? '09:00',
                    cronExpression: nextKind === 'cron' ? trimmedCron : undefined,
                    timezone: trimmedTz || undefined,
                    maxRuns: args.max_runs ?? null,
                    runCount: 0,
                    createdAt: now,
                    enabled: args.enabled ?? true,
                    executionMode: nextExecutionMode,
                    ...(nextReportToHub ? { reportToHub: nextReportToHub } : {}),
                    ...(nextAgentName ? { agentName: nextAgentName } : {}),
                    ...(nextAgentRole ? { agentRole: nextAgentRole } : {}),
                    ...(args.agent_icon ? { agentIcon: args.agent_icon } : {}),
                    lastRunAt: null,
                    lastBucket: null,
                    lastStatus: null,
                    lastError: null,
                    lastSummary: args.last_summary?.trim().slice(0, 300) || null,
                };
                return { next: [created, ...current], result: { mode: 'created', routine: created } };
            });
            return { isError: false, text: compactJson({ version: out.version, ...out.result }) };
        }

        if (args.action === 'toggle') {
            if (!args.id) return { isError: true, text: 'toggle requires id.' };
            const out = await mutateRoutinesWithCas(port.kv, (current) => {
                const existing = current.find(r => r.id === args.id);
                if (!existing) throw new Error(`Routine "${args.id}" not found.`);
                const nextEnabled = args.enabled ?? !existing.enabled;
                const resetRuns = nextEnabled
                    && typeof existing.maxRuns === 'number'
                    && existing.maxRuns > 0
                    && (existing.runCount ?? 0) >= existing.maxRuns;
                const updated: ScheduledRoutine = {
                    ...existing,
                    enabled: nextEnabled,
                    runCount: resetRuns ? 0 : existing.runCount,
                };
                return {
                    next: current.map(r => (r.id === existing.id ? updated : r)),
                    result: updated,
                };
            });
            return { isError: false, text: compactJson({ version: out.version, routine: out.result }) };
        }

        if (args.action === 'delete') {
            if (!args.id) return { isError: true, text: 'delete requires id.' };
            const out = await mutateRoutinesWithCas(port.kv, (current) => {
                const exists = current.some(r => r.id === args.id);
                if (!exists) throw new Error(`Routine "${args.id}" not found.`);
                return {
                    next: current.filter(r => r.id !== args.id),
                    result: { deletedId: args.id },
                };
            });
            return { isError: false, text: compactJson({ version: out.version, ...out.result }) };
        }

        if (args.action === 'run_now') {
            if (!args.id) return { isError: true, text: 'run_now requires id.' };
            const { routines } = await readRoutinesFromKv(port.kv);
            const target = routines.find(r => r.id === args.id);
            if (!target) return { isError: true, text: `Routine "${args.id}" not found.` };
            const dispatch = await port.dispatchRoutinePrompt(target);
            if (dispatch.channel !== 'isolated-worker-queued') {
                const now = Date.now();
                await mutateRoutinesWithCas(port.kv, (current) => ({
                    next: current.map(r => (r.id === target.id ? {
                        ...r,
                        lastRunAt: now,
                        lastStatus: dispatch.delivered ? 'ok' : 'error',
                        lastError: dispatch.delivered ? null : (dispatch.error ?? 'Dispatch failed').slice(0, 300),
                    } : r)),
                    result: null,
                })).catch(() => {});
            }
            return {
                isError: !dispatch.delivered,
                text: compactJson({ routineId: target.id, sessionId: target.sessionId, ...dispatch }),
            };
        }

        return { isError: true, text: `Unsupported action: ${args.action}` };
    } catch (error) {
        return { isError: true, text: `manage_routines failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runGetReflectRecap(
    port: YulorToolPort,
    args: { range_days?: '7' | '30' | 'all' },
): Promise<YulorToolResponse> {
    try {
        const range = args.range_days ?? '7';
        const cutoffMs = range === 'all' ? 0 : Date.now() - Number(range) * 86_400_000;
        const [rawEntries, machines] = await Promise.all([
            port.listDirectorySessions({ includeInactive: true }).catch(() => [] as DirectoryEntry[]),
            port.fetchMachines().catch(() => []),
        ]);
        const isNonAdmin = port.actorRole === 'member' || port.isSharedRuntime;
        const persisted = isNonAdmin ? {} : readPersistedSessions();
        const items = rawEntries
            .filter((entry) => entry.descriptor?.isolated !== true || entry.sessionId === port.sessionId)
            .map((entry) => {
                const local = persisted && typeof persisted === 'object' ? (persisted as Record<string, any>)[entry.sessionId] : undefined;
                const parsedEntryTime = entry.updatedAt ? Date.parse(entry.updatedAt) : NaN;
                const fallbackLocalTime = typeof local?.updatedAt === 'number' ? local.updatedAt : Date.now();
                const safeUpdated = Number.isFinite(parsedEntryTime) ? parsedEntryTime : fallbackLocalTime;
                return {
                    sessionId: entry.sessionId,
                    title: entry.descriptor?.title || entry.sessionId,
                    machine: entry.descriptor?.machine ?? null,
                    engine: entry.descriptor?.engine ?? null,
                    active: entry.active !== false,
                    updatedAt: safeUpdated,
                };
            })
            .filter((item) => item.updatedAt >= cutoffMs)
            .sort((a, b) => b.updatedAt - a.updatedAt);

        const activeSessions = items.filter((item) => item.active).length;
        const markdownLines = [
            `# 工作复盘摘要 (${range === 'all' ? '全部' : `近 ${range} 天`})`,
            `- 活跃设备：${machines.filter((m) => m.active).length} / ${machines.length}`,
            `- 纳入会话：${items.length}（活跃 ${activeSessions}，已结束 ${items.length - activeSessions}）`,
            '',
            ...items.slice(0, 40).map((s) => `- **${s.title}** (\`${s.sessionId}\`${s.engine ? ` · ${s.engine}` : ''}${s.active ? '' : ' · 已结束'})`),
        ];

        return {
            isError: false,
            text: compactJson({
                rangeDays: range,
                totalSessions: items.length,
                activeSessions,
                onlineMachines: machines.filter((m) => m.active).length,
                sessions: items.slice(0, 40),
                markdown: markdownLines.join('\n'),
            }),
        };
    } catch (error) {
        return { isError: true, text: `get_reflect_recap failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runSearchSessions(
    port: YulorToolPort,
    args: { query?: string; machine_id?: string; limit?: number; include_inactive?: boolean },
): Promise<YulorToolResponse> {
    try {
        const q = (args.query ?? '').trim().toLowerCase();
        const limit = Math.min(100, Math.max(1, args.limit ?? 25));
        const rawEntries = await port.listDirectorySessions({ includeInactive: args.include_inactive !== false });
        const matched = rawEntries
            .filter((entry) => {
                if (entry.descriptor?.isolated === true && entry.sessionId !== port.sessionId) return false;
                if (args.machine_id && entry.descriptor?.machine !== args.machine_id) return false;
                if (!q) return true;
                const haystack = [
                    entry.sessionId,
                    entry.descriptor?.title ?? '',
                    entry.descriptor?.machine ?? '',
                    entry.descriptor?.engine ?? '',
                    entry.descriptor?.path ?? '',
                ].join(' ').toLowerCase();
                return haystack.includes(q);
            })
            .slice(0, limit)
            .map((entry) => ({
                sessionId: entry.sessionId,
                title: entry.descriptor?.title ?? entry.sessionId,
                machine: entry.descriptor?.machine ?? null,
                engine: entry.descriptor?.engine ?? null,
                active: entry.active !== false,
                updatedAt: entry.updatedAt,
                isCurrent: entry.sessionId === port.sessionId,
            }));

        return {
            isError: false,
            text: compactJson({
                query: args.query ?? null,
                totalMatched: matched.length,
                sessions: matched,
            }),
        };
    } catch (error) {
        return { isError: true, text: `search_sessions failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runListMarketplace(
    port: YulorToolPort,
    args: { kind?: 'mcp' | 'skill' | 'workflow' | 'context'; query?: string; only_enabled?: boolean },
): Promise<YulorToolResponse> {
    try {
        const data = await port.marketplaceRequest('GET', '/v1/lmc/marketplace') as {
            revision?: number;
            isAdmin?: boolean;
            items?: Array<Record<string, any>>;
            managedSecrets?: Array<Record<string, any>>;
            summary?: Record<string, unknown>;
        };
        const q = (args.query ?? '').trim().toLowerCase();
        const items = (Array.isArray(data?.items) ? data.items : []).filter((item) => {
            if (args.kind && item.kind !== args.kind) return false;
            if (args.only_enabled && !item.enabled) return false;
            if (!q) return true;
            const hay = [
                item.id,
                item.name,
                item.nameEn,
                item.description,
                item.mcp?.serverName,
                item.skill?.slug,
                item.workflow?.slashCommand,
                item.context?.slug,
            ].filter(Boolean).join(' ').toLowerCase();
            return hay.includes(q);
        });
        return {
            isError: false,
            text: compactJson({
                revision: data?.revision ?? 0,
                isAdmin: Boolean(data?.isAdmin),
                summary: data?.summary ?? null,
                managedSecretSlots: (data?.managedSecrets ?? []).map((s) => ({
                    key: s.key,
                    secretType: s.secretType ?? 'api_key',
                    description: s.description,
                    metadata: s.metadata ?? {},
                    configuredFields: s.configuredFields ?? [],
                    injectAsEnv: Boolean(s.injectAsEnv),
                    configured: true,
                })),
                count: items.length,
                items: items.map((item) => ({
                    id: item.id,
                    kind: item.kind,
                    scope: item.scope,
                    name: item.name,
                    nameEn: item.nameEn,
                    description: item.description,
                    category: item.category,
                    enabled: item.enabled,
                    locked: item.locked,
                    lockReason: item.lockReason,
                    managedByAdmin: item.managedByAdmin,
                    configured: item.configured,
                    missingRequiredFields: item.missingRequiredFields,
                    serverName: item.mcp?.serverName,
                    transport: item.mcp?.transport,
                    skillSlug: item.skill?.slug,
                    slashCommand: item.workflow?.slashCommand,
                    contextSlug: item.context?.slug,
                    ...(typeof item.estimatedTokens === 'number' ? { estimatedTokens: item.estimatedTokens } : {}),
                })),
            }),
        };
    } catch (error) {
        return { isError: true, text: `list_marketplace failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runManageExtensions(
    port: YulorToolPort,
    args: {
        action:
            | 'enable'
            | 'disable'
            | 'configure'
            | 'probe'
            | 'create_custom'
            | 'update_custom'
            | 'delete_custom'
            | 'list_versions'
            | 'rollback'
            | 'oauth_status'
            | 'oauth_start'
            | 'oauth_disconnect';
        item_id?: string;
        config?: Record<string, string>;
        secrets?: Record<string, string>;
        payload?: Record<string, unknown>;
        version?: number;
        change_note?: string;
        source?: 'custom' | 'community';
    },
): Promise<YulorToolResponse> {
    try {
        switch (args.action) {
            case 'probe': {
                if (!args.item_id) return { isError: true, text: 'probe requires item_id.' };
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/marketplace/items/${encodeURIComponent(args.item_id)}/probe`,
                    {},
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'enable':
            case 'disable':
            case 'configure': {
                if (!args.item_id) return { isError: true, text: `${args.action} requires item_id.` };
                const body: Record<string, unknown> = {};
                if (args.action === 'enable') body.enabled = true;
                if (args.action === 'disable') body.enabled = false;
                if (args.config) body.config = args.config;
                if (args.secrets) body.secrets = args.secrets;
                const res = await port.marketplaceRequest(
                    'PUT',
                    `/v1/lmc/marketplace/items/${encodeURIComponent(args.item_id)}/subscription`,
                    body,
                );
                return {
                    isError: false,
                    text: compactJson({
                        ...(res as Record<string, unknown>),
                        note: 'Config updated. Use "··· → 刷新会话配置" (Refresh session configuration) to apply without starting a new session.',
                    }),
                };
            }
            case 'create_custom': {
                if (!args.payload) return { isError: true, text: 'create_custom requires payload.' };
                const payload = { ...args.payload };
                // Pinned contexts inject into every future session prompt; keep newly created
                // contexts disabled by default unless caller explicitly sets `enabled: true` after user confirmation.
                if (payload.kind === 'context' && typeof payload.enabled !== 'boolean') {
                    payload.enabled = false;
                }
                const res = await port.marketplaceRequest('POST', '/v1/lmc/marketplace/custom', payload);
                return {
                    isError: false,
                    text: compactJson({
                        ...(res as Record<string, unknown>),
                        note: 'Config updated. Use "··· → 刷新会话配置" (Refresh session configuration) to apply without starting a new session.',
                    }),
                };
            }
            case 'update_custom': {
                if (!args.item_id || !args.payload) return { isError: true, text: 'update_custom requires item_id and payload.' };
                const body: Record<string, unknown> = { ...args.payload };
                if (typeof args.change_note === 'string' && args.change_note.trim() && body.changeNote === undefined) {
                    body.changeNote = args.change_note.trim();
                }
                const res = await port.marketplaceRequest(
                    'PATCH',
                    `/v1/lmc/marketplace/custom/${encodeURIComponent(args.item_id)}`,
                    body,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'delete_custom': {
                if (!args.item_id) return { isError: true, text: 'delete_custom requires item_id.' };
                const res = await port.marketplaceRequest(
                    'DELETE',
                    `/v1/lmc/marketplace/custom/${encodeURIComponent(args.item_id)}`,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'list_versions': {
                if (!args.item_id) return { isError: true, text: 'list_versions requires item_id.' };
                const idEnc = encodeURIComponent(args.item_id);
                if (args.source === 'community') {
                    const res = await port.marketplaceRequest('GET', `/v1/lmc/marketplace/community/${idEnc}/versions`);
                    return { isError: false, text: compactJson(res) };
                }
                try {
                    const res = await port.marketplaceRequest('GET', `/v1/lmc/marketplace/custom/${idEnc}/versions`);
                    return { isError: false, text: compactJson(res) };
                } catch (err) {
                    if (axios.isAxiosError(err) && err.response?.status === 404 && args.source !== 'custom') {
                        const res = await port.marketplaceRequest('GET', `/v1/lmc/marketplace/community/${idEnc}/versions`);
                        return { isError: false, text: compactJson(res) };
                    }
                    throw err;
                }
            }
            case 'rollback': {
                if (!args.item_id || typeof args.version !== 'number') {
                    return { isError: true, text: 'rollback requires item_id and numeric version.' };
                }
                const body: Record<string, unknown> = { targetVersion: args.version };
                if (typeof args.change_note === 'string' && args.change_note.trim()) {
                    body.changeNote = args.change_note.trim();
                }
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/marketplace/custom/${encodeURIComponent(args.item_id)}/rollback`,
                    body,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'oauth_status': {
                if (!args.item_id) return { isError: true, text: 'oauth_status requires item_id.' };
                const res = await port.marketplaceRequest(
                    'GET',
                    `/v1/lmc/marketplace/items/${encodeURIComponent(args.item_id)}/oauth/status`,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'oauth_start': {
                if (!args.item_id) return { isError: true, text: 'oauth_start requires item_id.' };
                const body = args.payload && typeof args.payload === 'object' ? args.payload : {};
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/marketplace/items/${encodeURIComponent(args.item_id)}/oauth/start`,
                    body,
                );
                return {
                    isError: false,
                    text: compactJson({
                        ...(res as Record<string, unknown>),
                        note: 'Open authorizeUrl in the user\'s browser to complete OAuth 2.0 consent; once authorized, tokens are stored encrypted server-side and refreshed automatically.',
                    }),
                };
            }
            case 'oauth_disconnect': {
                if (!args.item_id) return { isError: true, text: 'oauth_disconnect requires item_id.' };
                const res = await port.marketplaceRequest(
                    'DELETE',
                    `/v1/lmc/marketplace/items/${encodeURIComponent(args.item_id)}/oauth`,
                );
                return { isError: false, text: compactJson(res) };
            }
            default:
                return { isError: true, text: `Unsupported action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `manage_extensions failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runWorkflowTool(
    port: YulorToolPort,
    args: { workflow: string; inputs?: Record<string, string> },
): Promise<YulorToolResponse> {
    try {
        const cleaned = args.workflow.replace(/^\/+/, '').trim();
        if (!cleaned) return { isError: true, text: 'workflow id or slash command is required.' };
        const res = await port.marketplaceRequest(
            'POST',
            `/v1/lmc/marketplace/workflows/${encodeURIComponent(cleaned)}/render`,
            { inputs: args.inputs ?? {} },
        );
        return { isError: false, text: compactJson(res) };
    } catch (error) {
        return { isError: true, text: `run_workflow failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

const STRICT_SSH_PUBLIC_KEY_RE = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{16,16384}(?: [A-Za-z0-9._@:+-]{1,128})?$/;

export function buildLanSshSetupScript(publicKey: string, targetOs: 'windows' | 'macos' | 'linux'): string {
    const trimmed = publicKey.trim();
    if (!trimmed || !STRICT_SSH_PUBLIC_KEY_RE.test(trimmed)) return '';
    const safeKey = trimmed;

    if (targetOs === 'windows') {
        return [
            `$pubKey = '${safeKey}'`,
            '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
            '$s = Get-Service sshd -EA 0',
            "if (-not $isAdmin -and (-not $s -or $s.Status -ne 'Running')) { Write-Host '[!] Run PowerShell as Administrator and retry.' -ForegroundColor Red; return }",
            'if (-not $s) {',
            "  $inst = 'C:\\Program Files\\OpenSSH\\install-sshd.ps1'",
            '  if (Test-Path $inst) { & $inst | Out-Null } elseif (Get-Command winget -EA 0) {',
            '    winget install --id Microsoft.OpenSSH.Beta -e --accept-source-agreements --accept-package-agreements',
            '    if (Test-Path $inst) { & $inst | Out-Null }',
            '  }',
            '  $s = Get-Service sshd -EA 0',
            '}',
            'if (-not $s) {',
            '  try { Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 -EA Stop | Out-Null } catch { Write-Host ("Add-WindowsCapability failed: " + $_.Exception.Message) -ForegroundColor Yellow }',
            '  $s = Get-Service sshd -EA 0',
            '}',
            'if (-not $s) {',
            "  Write-Host '[!] sshd not installed (Windows Update/WSUS blocked or offline).' -ForegroundColor Red",
            "  Write-Host 'Fix 1: Settings -> System -> Optional features -> Add OpenSSH Server, then re-run.' -ForegroundColor Yellow",
            "  Write-Host 'Fix 2: Install OpenSSH-Win64-*.msi from https://github.com/PowerShell/Win32-OpenSSH/releases, then re-run.' -ForegroundColor Yellow",
            '  return',
            '}',
            'if ($isAdmin) {',
            '  Start-Service sshd; Set-Service -Name sshd -StartupType Automatic',
            "  if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -EA 0)) { New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null }",
            '}',
            '$f = if ($isAdmin) { "$env:ProgramData\\ssh\\administrators_authorized_keys" } else { "$env:USERPROFILE\\.ssh\\authorized_keys" }',
            'New-Item -ItemType Directory -Force -Path (Split-Path $f) | Out-Null',
            'if (-not (Test-Path $f) -or -not ((Get-Content $f -Raw -EA 0) -like "*$pubKey*")) { Add-Content -Path $f -Value $pubKey -Encoding ascii }',
            'if ($isAdmin) { icacls.exe $f /inheritance:r /grant "*S-1-5-32-544:F" /grant "*S-1-5-18:F" | Out-Null }',
            "$ips = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notlike '*Loopback*' } | Select-Object -ExpandProperty IPAddress) -join ', '",
            'Write-Host "`nDone! Username: $env:USERNAME | LAN IP(s): $ips" -ForegroundColor Green',
        ].join('\n');
    }

    if (targetOs === 'macos') {
        return [
            `PUBKEY='${safeKey}'`,
            'mkdir -p ~/.ssh && chmod 700 ~/.ssh',
            'touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys',
            'grep -qxF "$PUBKEY" ~/.ssh/authorized_keys || printf \'%s\\n\' "$PUBKEY" >> ~/.ssh/authorized_keys',
            'LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || ifconfig | awk \'/inet / && $2 !~ /^127\\./ {print $2; exit}\')',
            'echo "Done! Username: $(whoami) | LAN IP: ${LAN_IP:-unknown}"',
        ].join('\n');
    }

    return [
        `PUBKEY='${safeKey}'`,
        'mkdir -p ~/.ssh && chmod 700 ~/.ssh',
        'touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys',
        'grep -qxF "$PUBKEY" ~/.ssh/authorized_keys || printf \'%s\\n\' "$PUBKEY" >> ~/.ssh/authorized_keys',
        'echo "Done! Username: $(whoami) | LAN IP: $(hostname -I 2>/dev/null | awk \'{print $1}\')"',
    ].join('\n');
}

function suggestNextLanSshAlias(devices: Array<{ alias?: string }> | undefined): string {
    const existing = new Set((devices ?? []).map((d) => String(d.alias ?? '').toLowerCase()).filter(Boolean));
    if (!existing.has('my-pc')) return 'my-pc';
    for (let i = 2; i <= 99; i++) {
        const candidate = `my-pc-${i}`;
        if (!existing.has(candidate)) return candidate;
    }
    return `pc-${Date.now().toString(36).slice(-4)}`;
}

export async function runManageLanSsh(
    port: YulorToolPort,
    args: {
        action: 'status' | 'get_setup_command' | 'test_and_save' | 'remove' | 'install_companion' | 'companion_status' | 'uninstall_companion';
        machine_id?: string;
        os?: 'windows' | 'macos' | 'linux';
        alias?: string;
        host?: string;
        port?: number;
        username?: string;
        allow_desktop?: boolean;
        allow_browser?: boolean;
    },
): Promise<YulorToolResponse> {
    if (!port.lanSshRequest) {
        return { isError: true, text: 'manage_lan_ssh is unavailable in this runtime port.' };
    }
    const machineId = args.machine_id?.trim() || port.machineId();
    if (!machineId) {
        return { isError: true, text: 'Unable to determine host machine_id; specify machine_id explicitly.' };
    }
    try {
        switch (args.action) {
            case 'status': {
                const status = await port.lanSshRequest('GET', machineId) as Record<string, any>;
                const devices = Array.isArray(status?.devices) ? status.devices : [];
                return {
                    isError: false,
                    text: compactJson({
                        machineId,
                        publicKey: status?.publicKey ?? '',
                        fingerprint: status?.fingerprint ?? '',
                        hostPlatform: status?.hostPlatform ?? null,
                        hostName: status?.hostName ?? null,
                        devices,
                        suggestedNextAlias: suggestNextLanSshAlias(devices),
                        multiMachineSupported: true,
                        companionInstallSupported: true,
                    }),
                };
            }
            case 'get_setup_command': {
                const targetOs = args.os ?? 'windows';
                const status = await port.lanSshRequest('GET', machineId) as Record<string, any>;
                const publicKey = typeof status?.publicKey === 'string' ? status.publicKey : '';
                const offlineScript = buildLanSshSetupScript(publicKey, targetOs);
                if (!offlineScript) {
                    return { isError: true, text: 'Host did not return a valid SSH public key.' };
                }
                let ticket: Record<string, any> | null = null;
                if (port.createSshSetupTicket) {
                    try {
                        const res = await port.createSshSetupTicket(targetOs);
                        if (res && typeof res.oneLiner === 'string' && res.oneLiner.trim()) {
                            ticket = res;
                        }
                    } catch {
                        // Legacy server without session setup-ticket support; fall back cleanly to offlineScript.
                    }
                }
                const devices = Array.isArray(status?.devices) ? status.devices : [];
                const command = ticket
                    ? (targetOs === 'windows' && typeof ticket.cmdOneLiner === 'string' && ticket.cmdOneLiner.trim()
                        ? ticket.cmdOneLiner
                        : String(ticket.oneLiner))
                    : offlineScript;
                const localMsiAvailable = ticket?.localMsiAvailable === true;
                const localNodeZipAvailable = ticket?.localNodeZipAvailable === true;
                const pairingCode = typeof ticket?.pairingCode === 'string' && ticket.pairingCode.trim() ? ticket.pairingCode.trim() : undefined;
                const pairingUri = typeof ticket?.pairingUri === 'string' && ticket.pairingUri.trim() ? ticket.pairingUri.trim() : undefined;
                const connectApps = ticket?.connectApps && typeof ticket.connectApps === 'object' ? ticket.connectApps : undefined;
                const targetApp = connectApps && typeof (connectApps as Record<string, any>)[targetOs] === 'object'
                    ? (connectApps as Record<string, any>)[targetOs]
                    : undefined;
                const connectAppHint = pairingCode && targetApp?.available && typeof targetApp?.downloadUrl === 'string'
                    ? `Recommended (no terminal needed): ask the user to download Yulor Connect for ${targetOs} (${targetApp.downloadUrl}), open it, and enter pairing code ${pairingCode} (or paste ${pairingUri ?? pairingCode}). Once paired, call manage_lan_ssh(action="test_and_save"). Fallback CLI command is also included below. `
                    : '';
                const instructions = connectAppHint + (targetOs === 'windows'
                    ? (ticket
                        ? `Ask the user to open PowerShell or CMD as Administrator on their Windows computer, paste and run this single-line command, then reply with the printed Username and LAN IP so you can call manage_lan_ssh(action="test_and_save"). ${localMsiAvailable ? 'It downloads & SHA-256 verifies OpenSSH directly from the local Yulor LAN server (~3s, no Windows Update wait).' : 'It configures OpenSSH automatically.'} After SSH is verified, offer one-click manage_lan_ssh(action="install_companion")${localNodeZipAvailable ? ' (Node.js portable runtime is also LAN-accelerated on the server).' : '.'}`
                        : 'Ask the user to open PowerShell as Administrator on their Windows computer, paste and run this command, then reply with the printed Username and LAN IP so you can call manage_lan_ssh(action="test_and_save"). The script automatically checks admin privileges, installs OpenSSH Server via Add-WindowsCapability with winget (Microsoft.OpenSSH.Beta) fallback if WSUS/Windows Update blocks optional features, and prints exact GUI Optional Features / Win32-OpenSSH MSI steps if sshd cannot be installed offline. After SSH is verified, you may optionally offer one-click manage_lan_ssh(action="install_companion") for native file/preview/desktop control.')
                    : targetOs === 'macos'
                        ? 'Ask the user to enable System Settings -> General -> Sharing -> Remote Login on their Mac, run this command in Terminal, and reply with the printed Username and LAN IP so you can call manage_lan_ssh(action="test_and_save"). After SSH is verified, you may optionally offer one-click manage_lan_ssh(action="install_companion").'
                        : 'Ask the user to ensure openssh-server is running on their Linux computer, run this command in Terminal, and reply with the printed Username and LAN IP so you can call manage_lan_ssh(action="test_and_save"). After SSH is verified, you may optionally offer one-click manage_lan_ssh(action="install_companion").');
                return {
                    isError: false,
                    text: compactJson({
                        machineId,
                        os: targetOs,
                        fingerprint: status?.fingerprint ?? '',
                        existingDevicesCount: devices.length,
                        suggestedNextAlias: suggestNextLanSshAlias(devices),
                        localMsiAvailable,
                        localNodeZipAvailable,
                        ...(pairingCode ? { pairingCode } : {}),
                        ...(pairingUri ? { pairingUri } : {}),
                        ...(connectApps ? { connectApps } : {}),
                        ...(ticket?.oneLiner ? { powershellOneLiner: ticket.oneLiner } : {}),
                        ...(ticket?.expiresAt ? { expiresAt: ticket.expiresAt } : {}),
                        instructions,
                        command,
                        ...(ticket ? { fallbackOfflineScript: offlineScript } : {}),
                    }),
                };
            }
            case 'test_and_save': {
                if (!args.alias || !args.host || !args.username) {
                    return { isError: true, text: 'test_and_save requires alias, host, and username.' };
                }
                const result = await port.lanSshRequest('POST', machineId, '/test', {
                    alias: args.alias,
                    host: args.host,
                    ...(typeof args.port === 'number' ? { port: args.port } : {}),
                    username: args.username,
                    ...(args.os ? { os: args.os } : {}),
                }) as Record<string, any>;
                const sshHint = port.isSharedRuntime
                    ? `Passwordless SSH verified and saved. You can now run commands via \`ssh ${args.alias}\`, or ask the user if they want you to one-click install the optional zero-credential Yulor Companion via \`manage_lan_ssh(action="install_companion", alias="${args.alias}")\` for native file/edit/preview/desktop control.`
                    : (typeof result?.sshConfigPath === 'string' && result.sshConfigPath
                        ? `Passwordless SSH verified and saved to your isolated Yulor SSH profile. Connect via \`ssh -F "${result.sshConfigPath}" ${args.alias}\`, or optionally install Yulor Companion via \`manage_lan_ssh(action="install_companion", alias="${args.alias}")\`.`
                        : `Passwordless SSH verified and saved to your isolated Yulor SSH profile (alias \`${args.alias}\`).`);
                return {
                    isError: result?.ok !== true,
                    text: compactJson({
                        machineId,
                        alias: args.alias,
                        ...result,
                        ...(result?.ok === true ? { nextStep: sshHint } : {}),
                    }),
                };
            }
            case 'remove': {
                if (!args.alias) {
                    return { isError: true, text: 'remove requires alias.' };
                }
                const result = await port.lanSshRequest('DELETE', machineId, `/${encodeURIComponent(args.alias)}`) as Record<string, any>;
                return {
                    isError: false,
                    text: compactJson({ machineId, alias: args.alias, ...result }),
                };
            }
            case 'install_companion': {
                if (!args.alias) {
                    return { isError: true, text: 'install_companion requires alias.' };
                }
                const body: Record<string, unknown> = {
                    ...(typeof args.port === 'number' ? { port: args.port } : {}),
                    ...(typeof args.allow_desktop === 'boolean' ? { allowDesktop: args.allow_desktop } : {}),
                    ...(typeof args.allow_browser === 'boolean' ? { allowBrowser: args.allow_browser } : {}),
                };
                const result = await port.lanSshRequest(
                    'POST',
                    machineId,
                    `/${encodeURIComponent(args.alias)}/companion/install`,
                    body,
                ) as Record<string, any>;
                return {
                    isError: result?.ok !== true,
                    text: compactJson({
                        machineId,
                        ...result,
                        ...(result?.ok === true ? {
                            nextStep: `Yulor Companion is now installed and online on "${args.alias}". Use the \`lan_companion\` tool for fast native file/edit/search/git/exec/preview/desktop operations while keeping the session strictly on the host.`,
                        } : {}),
                    }),
                };
            }
            case 'companion_status': {
                if (!args.alias) {
                    return { isError: true, text: 'companion_status requires alias.' };
                }
                const result = await port.lanSshRequest(
                    'GET',
                    machineId,
                    `/${encodeURIComponent(args.alias)}/companion/status`,
                ) as Record<string, any>;
                return {
                    isError: result?.ok !== true,
                    text: compactJson({
                        machineId,
                        ...result,
                        ...(result?.updateAvailable === true ? {
                            updateHint: `Yulor Companion on "${args.alias}" is outdated (v${result?.device?.companion?.version ?? result?.health?.version ?? 'unknown'} -> v${result?.latestVersion ?? YULOR_COMPANION_VERSION}). Companion does not auto-update silently; proactively inform the member and guide them to click Update in Yulor Settings -> Devices -> Personal LAN Devices, or offer to run manage_lan_ssh(action="install_companion", alias="${args.alias}") after confirming.`,
                        } : {}),
                    }),
                };
            }
            case 'uninstall_companion': {
                if (!args.alias) {
                    return { isError: true, text: 'uninstall_companion requires alias.' };
                }
                const result = await port.lanSshRequest(
                    'DELETE',
                    machineId,
                    `/${encodeURIComponent(args.alias)}/companion`,
                ) as Record<string, any>;
                return {
                    isError: result?.ok !== true,
                    text: compactJson({ machineId, ...result }),
                };
            }
            default:
                return { isError: true, text: `Unsupported manage_lan_ssh action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `manage_lan_ssh failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runLanCompanion(
    port: YulorToolPort,
    args: {
        alias: string;
        action: LanCompanionAction;
        params?: Record<string, unknown>;
        timeout_ms?: number;
    },
): Promise<YulorToolResponse> {
    if (!args.alias?.trim()) {
        return { isError: true, text: 'lan_companion requires alias.' };
    }
    let userSshDir = process.env.LMC_USER_SSH_DIR?.trim() || '';
    if (!userSshDir && port.lanSshRequest && port.machineId()) {
        try {
            const status = await port.lanSshRequest('GET', port.machineId()!) as Record<string, any>;
            if (typeof status?.sshConfigPath === 'string' && status.sshConfigPath.trim()) {
                userSshDir = dirname(status.sshConfigPath.trim());
            }
        } catch {
            // Fall through to missing SSH dir error below.
        }
    }
    if (!userSshDir) {
        return {
            isError: true,
            text: 'No isolated LAN SSH profile found in this session. Configure a personal LAN device via manage_lan_ssh first.',
        };
    }
    const workspaceRoot = process.env.LMC_SHARED_WORKSPACE_ROOT?.trim() || process.cwd();
    const res = await invokeLanCompanionAction({
        userSshDir,
        workspaceRoot,
        alias: args.alias.trim(),
        action: args.action,
        params: args.params,
        timeoutMs: args.timeout_ms,
    });
    const payload = res.ok
        ? {
            ...(res.data ?? { ok: true }),
            ...(res.data?.updateAvailable === true ? {
                updateHint: `Yulor Companion on "${args.alias}" is outdated (v${String(res.data?.version ?? 'unknown')} -> v${String(res.data?.latestVersion ?? YULOR_COMPANION_VERSION)}). Companion does not auto-update silently; proactively inform the member and guide them to click Update in Yulor Settings -> Devices -> Personal LAN Devices, or offer to run manage_lan_ssh(action="install_companion", alias="${args.alias}") after confirming.`,
            } : {}),
        }
        : { ok: false, error: res.error, ...(res.data ? { data: res.data } : {}) };
    return {
        isError: !res.ok,
        text: compactJson(payload),
    };
}

export async function runAdminManageMarketplace(
    port: YulorToolPort,
    args: {
        action:
            | 'set_policy'
            | 'set_audience'
            | 'list_audience_options'
            | 'create_team_item'
            | 'update_team_item'
            | 'delete_team_item'
            | 'list_versions'
            | 'rollback';
        item_id?: string;
        policy?: 'required' | 'default_on' | 'optional' | 'disabled';
        audience?: {
            mode: 'all' | 'targeted';
            deptIds?: string[];
            accountIds?: string[];
            excludeAccountIds?: string[];
        };
        payload?: Record<string, unknown>;
        version?: number;
        change_note?: string;
    },
): Promise<YulorToolResponse> {
    const blocked = assertAdminGovernance(port, 'admin_manage_marketplace');
    if (blocked) return blocked;
    const normalizeAudienceArg = (raw: NonNullable<typeof args.audience>) => ({
        mode: raw.mode,
        deptIds: Array.isArray(raw.deptIds) ? raw.deptIds : [],
        accountIds: Array.isArray(raw.accountIds) ? raw.accountIds : [],
        excludeAccountIds: Array.isArray(raw.excludeAccountIds) ? raw.excludeAccountIds : [],
    });
    try {
        switch (args.action) {
            case 'set_policy': {
                if (!args.item_id || !args.policy) {
                    return { isError: true, text: 'set_policy requires item_id and policy (required|default_on|optional|disabled).' };
                }
                const body: Record<string, unknown> = { policy: args.policy };
                if (args.audience) {
                    body.audience = normalizeAudienceArg(args.audience);
                }
                const res = await port.marketplaceRequest(
                    'PUT',
                    `/v1/lmc/marketplace/admin/items/${encodeURIComponent(args.item_id)}/policy`,
                    body,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'set_audience': {
                if (!args.item_id || !args.audience) {
                    return { isError: true, text: 'set_audience requires item_id and audience ({ mode: "all"|"targeted", deptIds?, accountIds?, excludeAccountIds? }).' };
                }
                const res = await port.marketplaceRequest(
                    'PUT',
                    `/v1/lmc/marketplace/admin/items/${encodeURIComponent(args.item_id)}/audience`,
                    { audience: normalizeAudienceArg(args.audience) },
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'list_audience_options': {
                const res = await port.marketplaceRequest(
                    'GET',
                    '/v1/lmc/marketplace/admin/audience-options',
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'create_team_item': {
                if (!args.payload) {
                    return { isError: true, text: 'create_team_item requires payload.' };
                }
                const res = await port.marketplaceRequest('POST', '/v1/lmc/marketplace/admin/items', args.payload);
                return { isError: false, text: compactJson(res) };
            }
            case 'update_team_item': {
                if (!args.item_id || !args.payload) {
                    return { isError: true, text: 'update_team_item requires item_id and payload.' };
                }
                const body: Record<string, unknown> = { ...args.payload };
                if (typeof args.change_note === 'string' && args.change_note.trim() && body.changeNote === undefined) {
                    body.changeNote = args.change_note.trim();
                }
                const res = await port.marketplaceRequest(
                    'PATCH',
                    `/v1/lmc/marketplace/admin/items/${encodeURIComponent(args.item_id)}`,
                    body,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'delete_team_item': {
                if (!args.item_id) {
                    return { isError: true, text: 'delete_team_item requires item_id.' };
                }
                const res = await port.marketplaceRequest(
                    'DELETE',
                    `/v1/lmc/marketplace/admin/items/${encodeURIComponent(args.item_id)}`,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'list_versions': {
                if (!args.item_id) {
                    return { isError: true, text: 'list_versions requires item_id.' };
                }
                const res = await port.marketplaceRequest(
                    'GET',
                    `/v1/lmc/marketplace/admin/items/${encodeURIComponent(args.item_id)}/versions`,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'rollback': {
                if (!args.item_id || typeof args.version !== 'number') {
                    return { isError: true, text: 'rollback requires item_id and numeric version.' };
                }
                const body: Record<string, unknown> = { targetVersion: args.version };
                if (typeof args.change_note === 'string' && args.change_note.trim()) {
                    body.changeNote = args.change_note.trim();
                }
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/marketplace/admin/items/${encodeURIComponent(args.item_id)}/rollback`,
                    body,
                );
                return { isError: false, text: compactJson(res) };
            }
            default:
                return { isError: true, text: `Unsupported admin_manage_marketplace action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `admin_manage_marketplace failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runAdminManageMembers(
    port: YulorToolPort,
    args: {
        action:
            | 'list_members'
            | 'get_member_marketplace'
            | 'grant_member_item'
            | 'revoke_member_item'
            | 'set_member_secret'
            | 'revoke_member_secret';
        member_id?: string;
        item_id?: string;
        enabled?: boolean;
        locked?: boolean;
        config?: Record<string, string>;
        secrets?: Record<string, string>;
        secret_key?: string;
        secret_payload?: Record<string, unknown>;
    },
): Promise<YulorToolResponse> {
    const blocked = assertAdminGovernance(port, 'admin_manage_members');
    if (blocked) return blocked;
    try {
        switch (args.action) {
            case 'list_members': {
                const res = await port.marketplaceRequest('GET', '/v1/lmc/marketplace/admin/members');
                return { isError: false, text: compactJson(res) };
            }
            case 'get_member_marketplace': {
                if (!args.member_id) return { isError: true, text: 'get_member_marketplace requires member_id.' };
                const res = await port.marketplaceRequest(
                    'GET',
                    `/v1/lmc/accounts/${encodeURIComponent(args.member_id)}/marketplace-managed`,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'grant_member_item': {
                if (!args.member_id || !args.item_id) {
                    return { isError: true, text: 'grant_member_item requires member_id and item_id.' };
                }
                const body: Record<string, unknown> = {
                    enabled: args.enabled !== false,
                    ...(typeof args.locked === 'boolean' ? { locked: args.locked } : {}),
                    ...(args.config ? { config: args.config } : {}),
                    ...(args.secrets ? { secrets: args.secrets } : {}),
                };
                const res = await port.marketplaceRequest(
                    'PUT',
                    `/v1/lmc/accounts/${encodeURIComponent(args.member_id)}/marketplace-managed/items/${encodeURIComponent(args.item_id)}`,
                    body,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'revoke_member_item': {
                if (!args.member_id || !args.item_id) {
                    return { isError: true, text: 'revoke_member_item requires member_id and item_id.' };
                }
                const res = await port.marketplaceRequest(
                    'DELETE',
                    `/v1/lmc/accounts/${encodeURIComponent(args.member_id)}/marketplace-managed/items/${encodeURIComponent(args.item_id)}`,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'set_member_secret': {
                if (!args.member_id || !args.secret_key || !args.secret_payload) {
                    return { isError: true, text: 'set_member_secret requires member_id, secret_key, and secret_payload.' };
                }
                const res = await port.marketplaceRequest(
                    'PUT',
                    `/v1/lmc/accounts/${encodeURIComponent(args.member_id)}/marketplace-managed/secrets/${encodeURIComponent(args.secret_key)}`,
                    args.secret_payload,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'revoke_member_secret': {
                if (!args.member_id || !args.secret_key) {
                    return { isError: true, text: 'revoke_member_secret requires member_id and secret_key.' };
                }
                const res = await port.marketplaceRequest(
                    'DELETE',
                    `/v1/lmc/accounts/${encodeURIComponent(args.member_id)}/marketplace-managed/secrets/${encodeURIComponent(args.secret_key)}`,
                );
                return { isError: false, text: compactJson(res) };
            }
            default:
                return { isError: true, text: `Unsupported admin_manage_members action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `admin_manage_members failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runManageMissions(
    port: YulorToolPort,
    args: {
        action: 'list' | 'get' | 'morning_brief' | 'propose_draft';
        mission_id?: string;
        session_id?: string;
        window_hours?: number;
        title?: string;
        goal?: string;
        workspace_mode?: 'current_session' | 'isolated_worktree';
        autonomy_level?: 'conservative' | 'balanced';
        max_turns?: number;
        max_active_wall_minutes?: number;
        require_cross_model_review?: boolean;
        agent_name?: string | null;
        agent_role?: string | null;
        agent_icon?: AgentPersonaIcon | null;
    },
): Promise<YulorToolResponse> {
    try {
        switch (args.action) {
            case 'list': {
                const targetSessionId = args.session_id?.trim() || port.sessionId?.trim();
                if (port.isSharedRuntime && targetSessionId) {
                    const res = await port.marketplaceRequest(
                        'GET',
                        `/v1/lmc/missions/by-session/${encodeURIComponent(targetSessionId)}`,
                    );
                    return { isError: false, text: compactJson(res) };
                }
                try {
                    const res = await port.marketplaceRequest('GET', '/v1/lmc/missions');
                    return { isError: false, text: compactJson(res) };
                } catch (err) {
                    if (axios.isAxiosError(err) && err.response?.status === 403 && targetSessionId) {
                        const res = await port.marketplaceRequest(
                            'GET',
                            `/v1/lmc/missions/by-session/${encodeURIComponent(targetSessionId)}`,
                        );
                        return { isError: false, text: compactJson(res) };
                    }
                    throw err;
                }
            }
            case 'get': {
                if (!args.mission_id) return { isError: true, text: 'get requires mission_id.' };
                const res = await port.marketplaceRequest(
                    'GET',
                    `/v1/lmc/missions/${encodeURIComponent(args.mission_id)}`,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'morning_brief': {
                const hours = typeof args.window_hours === 'number' ? Math.max(1, Math.min(168, Math.floor(args.window_hours))) : 24;
                const res = await port.marketplaceRequest('GET', `/v1/lmc/missions/morning-brief?windowHours=${hours}`);
                return { isError: false, text: compactJson(res) };
            }
            case 'propose_draft': {
                if (!args.title?.trim() || !args.goal?.trim()) {
                    return { isError: true, text: 'propose_draft requires title and goal.' };
                }
                const mode = args.workspace_mode ?? 'current_session';
                const budget: Record<string, number> = {};
                if (typeof args.max_turns === 'number') budget.maxTurns = args.max_turns;
                if (typeof args.max_active_wall_minutes === 'number') budget.maxActiveWallMinutes = args.max_active_wall_minutes;
                const personaName = normalizeOptionalPersonaText(args.agent_name, 32);
                const personaRole = normalizeOptionalPersonaText(args.agent_role, 24);
                const personaFields: Record<string, unknown> = {
                    ...(personaName !== undefined ? { agentName: personaName } : {}),
                    ...(personaRole !== undefined ? { agentRole: personaRole } : {}),
                    ...(args.agent_icon !== undefined ? { agentIcon: args.agent_icon } : {}),
                };
                if (mode === 'current_session') {
                    const targetSessionId = args.session_id?.trim() || port.sessionId?.trim();
                    const body: Record<string, unknown> = {
                        title: args.title.trim(),
                        goal: args.goal.trim(),
                        ...personaFields,
                        ...(targetSessionId ? { sessionId: targetSessionId } : {}),
                        ...(port.machineId?.() ? { machineId: port.machineId() } : {}),
                        ...(args.autonomy_level ? { autonomyLevel: args.autonomy_level } : {}),
                        ...(Object.keys(budget).length > 0 ? { budget } : {}),
                        ...(typeof args.require_cross_model_review === 'boolean' ? { requireCrossModelReview: args.require_cross_model_review } : {}),
                    };
                    const res = await port.marketplaceRequest('POST', '/v1/lmc/missions/session-draft', body);
                    return {
                        isError: false,
                        text: compactJson({
                            ...(res as Record<string, unknown>),
                            note: 'Draft created for this chat. The user can start Autopilot with one click in the Web UI (start and Red-Gate approval remain human-controlled).',
                        }),
                    };
                }
                const body: Record<string, unknown> = {
                    title: args.title.trim(),
                    goal: args.goal.trim(),
                    ...personaFields,
                    workspaceMode: 'isolated_worktree',
                    ...(port.machineId?.() ? { machineId: port.machineId() } : {}),
                    ...(args.autonomy_level ? { autonomyLevel: args.autonomy_level } : {}),
                    ...(Object.keys(budget).length > 0 ? { budget } : {}),
                    ...(typeof args.require_cross_model_review === 'boolean' ? { requireCrossModelReview: args.require_cross_model_review } : {}),
                };
                const res = await port.marketplaceRequest('POST', '/v1/lmc/missions', body);
                return {
                    isError: false,
                    text: compactJson({
                        ...(res as Record<string, unknown>),
                        note: 'Isolated worktree mission draft created. The user can review and start it from the Autopilot Missions overview in Web UI.',
                    }),
                };
            }
            default:
                return { isError: true, text: `Unsupported manage_missions action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `manage_missions failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runManageFeedback(
    port: YulorToolPort,
    args: {
        action: 'list' | 'summary' | 'submit' | 'vote' | 'comment' | 'triage';
        feedback_id?: string;
        status?: 'open' | 'confirmed' | 'planned' | 'resolved' | 'wont_fix';
        category?: 'bug' | 'ux' | 'feature' | 'other';
        mine?: boolean;
        query?: string;
        sort?: 'newest' | 'votes' | 'updated';
        limit?: number;
        title?: string;
        description?: string;
        body?: string;
        fixed_in_version?: string | null;
        admin_note?: string | null;
    },
): Promise<YulorToolResponse> {
    try {
        switch (args.action) {
            case 'summary': {
                const res = await port.marketplaceRequest('GET', '/v1/lmc/feedback/summary');
                return { isError: false, text: compactJson(res) };
            }
            case 'list': {
                const params = new URLSearchParams();
                if (args.status) params.set('status', args.status);
                if (args.category) params.set('category', args.category);
                if (args.mine) params.set('mine', '1');
                if (args.query?.trim()) params.set('q', args.query.trim());
                if (args.sort) params.set('sort', args.sort);
                if (typeof args.limit === 'number') params.set('limit', String(args.limit));
                const qs = params.toString();
                const res = await port.marketplaceRequest('GET', `/v1/lmc/feedback${qs ? `?${qs}` : ''}`);
                return { isError: false, text: compactJson(res) };
            }
            case 'submit': {
                if (!args.title?.trim()) return { isError: true, text: 'submit requires title.' };
                const res = await port.marketplaceRequest('POST', '/v1/lmc/feedback', {
                    category: args.category ?? 'ux',
                    title: args.title.trim(),
                    description: args.description?.trim() ?? '',
                });
                return { isError: false, text: compactJson(res) };
            }
            case 'vote': {
                if (!args.feedback_id) return { isError: true, text: 'vote requires feedback_id.' };
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/feedback/${encodeURIComponent(args.feedback_id)}/vote`,
                    {},
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'comment': {
                if (!args.feedback_id || !args.body?.trim()) {
                    return { isError: true, text: 'comment requires feedback_id and body.' };
                }
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/feedback/${encodeURIComponent(args.feedback_id)}/comments`,
                    { body: args.body.trim() },
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'triage': {
                if (!args.feedback_id) return { isError: true, text: 'triage requires feedback_id.' };
                const patch: Record<string, unknown> = {};
                if (args.status !== undefined) patch.status = args.status;
                if (args.fixed_in_version !== undefined) patch.fixedInVersion = args.fixed_in_version;
                if (args.admin_note !== undefined) patch.adminNote = args.admin_note;
                if (Object.keys(patch).length === 0) {
                    return { isError: true, text: 'triage requires at least one of status, fixed_in_version, or admin_note.' };
                }
                const res = await port.marketplaceRequest(
                    'PATCH',
                    `/v1/lmc/feedback/${encodeURIComponent(args.feedback_id)}/triage`,
                    patch,
                );
                return { isError: false, text: compactJson(res) };
            }
            default:
                return { isError: true, text: `Unsupported manage_feedback action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `manage_feedback failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

const WORKSHOP_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
type WorkshopImageMime = 'image/png' | 'image/webp' | 'image/gif' | 'image/jpeg';

function detectImageMimeFromMagicBytes(buf: Buffer): WorkshopImageMime | null {
    if (buf.length >= 8
        && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
        && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
        return 'image/png';
    }
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
        return 'image/webp';
    }
    if (buf.length >= 6 && (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a')) {
        return 'image/gif';
    }
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return 'image/jpeg';
    }
    return null;
}

function isPathInsideRoot(candidate: string, root: string): boolean {
    const rel = relative(root, candidate);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function resolveSharedWorkshopAllowedRoots(): string[] {
    const rawRoots = [
        process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
        process.env.LMC_SHARED_USER_ROOT?.trim(),
    ].filter((v): v is string => Boolean(v));
    const canonical: string[] = [];
    for (const root of rawRoots) {
        try {
            canonical.push(realpathSync(root));
        } catch {
            canonical.push(resolvePath(root));
        }
    }
    return canonical;
}

function readLocalWorkshopImage(
    rawPath: string,
    opts?: { isSharedRuntime?: boolean },
): { mimeType: WorkshopImageMime; base64: string; bytes: number; resolvedPath: string } {
    const trimmed = rawPath.trim();
    if (!trimmed) throw new Error('Image path cannot be empty.');
    const candidate = isAbsolute(trimmed) ? trimmed : resolvePath(process.cwd(), trimmed);
    let sharedAllowedRoots: string[] | null = null;
    if (opts?.isSharedRuntime) {
        sharedAllowedRoots = resolveSharedWorkshopAllowedRoots();
        if (sharedAllowedRoots.length === 0) {
            throw new Error('Shared-runtime sessions require an isolated member workspace root to upload workshop images.');
        }
        // Lexical pre-check BEFORE touching the filesystem so out-of-root paths never act as an existence oracle.
        const rawRoots = [
            process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
            process.env.LMC_SHARED_USER_ROOT?.trim(),
        ]
            .filter((v): v is string => Boolean(v))
            .map((p) => resolvePath(p));
        const allLexicalRoots = [...new Set([...rawRoots, ...sharedAllowedRoots])];
        if (!allLexicalRoots.some((root) => isPathInsideRoot(candidate, root))) {
            throw new Error('Shared-runtime sessions may only upload existing regular workshop images inside their isolated member workspace.');
        }
    }
    let lstat: ReturnType<typeof lstatSync>;
    let real: string;
    try {
        lstat = lstatSync(candidate);
        if (!lstat.isFile() && !lstat.isSymbolicLink()) {
            throw new Error(`Not a regular image file: ${trimmed}`);
        }
        real = realpathSync(candidate);
    } catch (err) {
        if (sharedAllowedRoots) {
            throw new Error('Shared-runtime sessions may only upload existing regular workshop images inside their isolated member workspace.');
        }
        throw err;
    }
    if (sharedAllowedRoots && !sharedAllowedRoots.some((root) => isPathInsideRoot(real, root))) {
        throw new Error('Shared-runtime sessions may only upload existing regular workshop images inside their isolated member workspace.');
    }
    const openFlags = fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0);
    const fd = openSync(real, openFlags);
    try {
        const st = fstatSync(fd);
        if (!st.isFile()) throw new Error(`Not a regular file: ${trimmed}`);
        if (st.size <= 0) throw new Error(`Image file is empty: ${trimmed}`);
        if (st.size > WORKSHOP_MAX_IMAGE_BYTES) {
            throw new Error(`Image exceeds 4 MiB limit (${(st.size / 1048576).toFixed(2)} MiB): ${trimmed}`);
        }
        const buf = readFileSync(fd);
        const mimeType = detectImageMimeFromMagicBytes(buf);
        if (!mimeType) {
            throw new Error(`Unsupported or corrupted image file (only real PNG, WebP, GIF, or JPEG allowed): ${trimmed}`);
        }
        return { mimeType, base64: buf.toString('base64'), bytes: buf.length, resolvedPath: real };
    } finally {
        closeSync(fd);
    }
}

export async function runManageShopWorkshop(
    port: YulorToolPort,
    args: {
        action: 'guide' | 'list_workshop' | 'list_mine' | 'submit' | 'update' | 'versions' | 'rollback' | 'withdraw' | 'admin_list';
        item_id?: string;
        target_version?: number;
        change_note?: string;
        kind?: 'frame' | 'banner' | 'title' | 'bubble' | 'shell_skin';
        shell_skin_config?: import('lmc-wire').ShellSkinConfig;
        status?: 'pending' | 'published' | 'rejected';
        slug?: string;
        name_zh?: string;
        name_en?: string;
        description_zh?: string;
        description_en?: string;
        title_zh?: string;
        title_en?: string;
        badge_text_zh?: string | null;
        badge_text_en?: string | null;
        rarity_tag?: 'common' | 'featured' | 'limited' | 'collab';
        image_path?: string;
        sticker_path?: string;
        clear_image?: boolean;
        clear_sticker?: boolean;
        frame_scale?: number;
        frame_offset_y?: number;
        bubble_tint?: 'auto' | 'blue' | 'green' | 'purple' | 'rose' | 'amber' | 'slate';
        bubble_scrim?: number;
        title_palette?: 'auto' | 'obsidian_aurora' | 'warm_apricot' | 'sakura_peach' | 'gilded_gold' | 'jade_mist' | 'cyber_violet' | 'glacier_mint' | 'crimson_ember';
        title_effect?: 'none' | 'metallic' | 'soft_glow' | 'shimmer';
        title_icon_position?: 'left' | 'right';
    },
): Promise<YulorToolResponse> {
    try {
        if (args.shell_skin_config !== undefined && !ShellSkinConfigSchema.safeParse(args.shell_skin_config).success)
            return { isError: true, text: 'Invalid shell_skin_config. Check the light and dark surfaces and text contrast.' };
        switch (args.action) {
            case 'guide': {
                // Pull authoritative rules from the live server when reachable; fall back to defaults offline.
                let liveRules: Record<string, any> | null = null;
                try {
                    const live = await port.marketplaceRequest('GET', '/v1/lmc/honors/workshop') as { rules?: Record<string, any> } | null;
                    if (live && typeof live === 'object' && live.rules) liveRules = live.rules;
                } catch {
                    // Best-effort live fetch; static defaults remain valid.
                }
                const royaltyRate = typeof liveRules?.royaltyRate === 'number' ? liveRules.royaltyRate : 0.2;
                const pricing = liveRules?.pricing ?? {
                    frame: { cost: 300, royaltyPerSale: 60 },
                    banner: { cost: 300, royaltyPerSale: 60 },
                    title: { cost: 300, royaltyPerSale: 60 },
                    bubble: { cost: 500, royaltyPerSale: 100 },
                };
                const limits = liveRules?.limits ?? {
                    maxItemsPerCreator: 40,
                    maxPendingPerCreator: 5,
                    titleMinLen: 2,
                    titleMaxLen: 6,
                    frameScaleRange: [1.0, 1.75],
                    frameOffsetYRange: [-0.25, 0.25],
                    bubbleScrimRange: [0.45, 0.92],
                };
                return {
                    isError: false,
                    text: compactJson({
                        workshop: 'Yulor Points Shop Creative Workshop',
                        moderation: 'Admin Web-only review required before items appear on the public Points Shop. Approved items are granted free to their creator.',
                        economics: {
                            pricing: {
                                frame: pricing.frame?.cost ?? 300,
                                banner: pricing.banner?.cost ?? 300,
                                title: pricing.title?.cost ?? 300,
                                bubble: pricing.bubble?.cost ?? 500,
                                shell_skin: pricing.shell_skin?.cost ?? 500,
                            },
                            creatorRoyaltyRate: `${Math.round(royaltyRate * 100)}%`,
                            creatorRoyaltyPerSale: {
                                frame: pricing.frame?.royaltyPerSale ?? 60,
                                banner: pricing.banner?.royaltyPerSale ?? 60,
                                title: pricing.title?.royaltyPerSale ?? 60,
                                bubble: pricing.bubble?.royaltyPerSale ?? 100,
                                shell_skin: pricing.shell_skin?.royaltyPerSale ?? 100,
                            },
                            settlement: 'Credited immediately to creator spendable shop balance (royaltyPoints). Never affects leaderboard points, tier, or ranking. Self-redemption never pays royalties.',
                        },
                        artSpecs: {
                            frame: {
                                canvas: '512x512 square transparent PNG or WebP (<= 4 MiB).',
                                exactGeometry: 'Avatar circle diameter inside 512px canvas = 512 / frame_scale (e.g. frame_scale=1.32 -> diameter 388px / r=194px; frame_scale=1.42 -> diameter 361px / r=180px; frame_scale=1.60 -> diameter 320px / r=160px). Avatar center inside canvas = (256, 256 - frame_offset_y * 512 / frame_scale). Negative frame_offset_y lifts the frame up so the avatar sits lower, leaving tall top room for ears/hats/bubbles.',
                                safeZone: 'Keep the ENTIRE inner avatar circle strictly transparent (alpha=0) so the user face is never covered. Place rings right on the avatar radius and mascots/ears/charms in the outer rim. Rendered from 24px (chat/sidebar) to 104px (wardrobe) — keep silhouettes bold, avoid 1px hairlines.',
                                params: { frame_scale: '1.0..1.75 (default 1.32)', frame_offset_y: '-0.25..0.25 (default 0)' },
                            },
                            banner: {
                                canvas: '1080x288 or 1200x320 landscape PNG/WebP/JPEG (exact 15:4 = 3.75:1 aspect ratio, <= 4 MiB).',
                                renderSurfaces: [
                                    'Mini profile card: 360x96 (exact 15:4, 0% crop)',
                                    'Points Shop Hero card: responsive 15:4 clamped 96px..192px tall (~3.75:1..4.3:1)',
                                    'Community post author hero: responsive 15:4 clamped 84px..136px tall',
                                    'Points Shop item card: ~280x96 (~2.9:1..3.75:1)',
                                ],
                                safeZone: 'Rendered with resizeMode="cover" centered + subtle top/bottom theme readability gradient. Keep character faces, eyes, and focal subjects strictly inside vertical y=20%..80% (never touch top or bottom edges!) and prefer x=28%..92% because the circular avatar overlaps the bottom-left corner (x<25%, y>55%) on profile cards.',
                            },
                            shell_skin: { params: 'shell_skin_config: light and dark #RRGGBB palettes, text contrast >= 4.5:1. Optional image_path and sticker_path.' },
                            bubble: {
                                background: 'Optional `image_path`: 900x360 (~5:2) PNG/WebP/JPEG (<= 4 MiB). Rendered with resizeMode="cover" behind a theme-adaptive readability scrim (`bubble_scrim`, 0.45..0.92, default 0.72: soft light veil in Light mode, deep dark veil in Dark mode). Use subtle ambient textures/gradients rather than rigid perimeter borders (bubbles vary dynamically from 1 short word to multi-line paragraphs). Use lower scrim (0.50..0.62) for soft low-contrast art or higher scrim (0.72..0.84) for busy art.',
                                sticker: 'Optional `sticker_path`: 256x256 square transparent PNG or WebP (<= 4 MiB). Rendered unclipped at 42x42px in chat (26x26px compact preview) popping off the TOP-RIGHT corner of the bubble. Ideal for chibi mascots or crisp emblems with bold silhouettes; avoid tiny details or text.',
                                requirement: 'Must provide image_path, sticker_path, or both.',
                                params: { bubble_tint: 'auto | blue | green | purple | rose | amber | slate', bubble_scrim: '0.45..0.92 (default 0.72)' },
                            },
                            title: {
                                rule: `Short ${limits.titleMinLen ?? 2}–${limits.titleMaxLen ?? 6} character Chinese title (\`title_zh\`, optional \`title_en\`). Supports curated dual-theme palettes (\`title_palette\`), restrained border/motion finishes (\`title_effect\`), and an optional transparent mini icon sticker (\`sticker_path\`, 128x128–256x256 PNG/WebP rendered at 14px–20px on \`left\` or \`right\` via \`title_icon_position\`).`,
                                params: {
                                    title_palette: 'auto | obsidian_aurora | warm_apricot | sakura_peach | gilded_gold | jade_mist | cyber_violet | glacier_mint | crimson_ember',
                                    title_effect: 'none | metallic | soft_glow | shimmer',
                                    title_icon_position: 'left | right (default left)',
                                    sticker_path: 'Optional 128x128–256x256 square transparent PNG/WebP mini emblem with clean bold silhouette (no tiny text).',
                                },
                            },
                        },
                        commonMistakes: [
                            'Banner characters placed too close to the top/bottom edge or bottom-left corner get partially cropped or covered by the avatar — always frame faces inside y=20%..80% and x=28%..92%.',
                            'Avatar frames drawn with an opaque center background or undersized transparent hole cover the member avatar — strictly enforce alpha=0 inside r = 256 / frame_scale.',
                            'Bubble backgrounds with tiny crisp edge borders look distorted on tall multi-line messages — keep backgrounds ambient and put crisp focal characters in `sticker_path` (256x256 transparent PNG, rendered at 42x42 top-right).',
                        ],
                        limits: {
                            maxItemsPerCreator: limits.maxItemsPerCreator ?? 200,
                            maxPendingPerCreator: limits.maxPendingPerCreator ?? 200,
                            maxVersionHistory: limits.maxVersionHistory ?? 20,
                            supportedFormats: ['image/png', 'image/webp', 'image/gif', 'image/jpeg'],
                            maxAssetBytes: WORKSHOP_MAX_IMAGE_BYTES,
                        },
                        versioning: {
                            model: 'Marketplace-style monotonic versions (v1, v2, v3...) capped at 20 historical snapshots per item.',
                            publishedUpdate: 'Calling action="update" on an already-published item queues a pending new version for admin review while keeping the live version intact for all buyers and shoppers.',
                            rollback: 'Calling action="rollback" with target_version produces a new monotonic version. Rolling back a published item to a previously approved version takes effect immediately; rolling back to an unapproved draft enters review.',
                            history: 'Calling action="versions" returns full version history + any pending revision for creators/admins (other members see approved versions only).',
                        },
                        workflow: [
                            '1. Call manage_shop_workshop(action="guide") first to read exact geometry and safe zones.',
                            '2. Generate or prepare artwork locally matching the exact canvas & safe-zone specs above.',
                            '3. Visually inspect the rendered image (and verify alpha=0 cutout for frames/stickers) before submitting.',
                            '4. Call manage_shop_workshop(action="submit", kind=..., name_zh=..., image_path=..., change_note=...).',
                            '5. Iterate draft or published creations with action="update" + change_note, inspect history with action="versions", or roll back with action="rollback".',
                            '6. Track review status, rejection notes & 20% royalty earnings anytime with manage_shop_workshop(action="list_mine").',
                        ],
                    }),
                };
            }
            case 'list_workshop': {
                const qs = args.kind ? `?kind=${encodeURIComponent(args.kind)}` : '';
                const res = await port.marketplaceRequest('GET', `/v1/lmc/honors/workshop${qs}`);
                return { isError: false, text: compactJson(res) };
            }
            case 'list_mine': {
                const res = await port.marketplaceRequest('GET', '/v1/lmc/honors/workshop/mine');
                return { isError: false, text: compactJson(res) };
            }
            case 'submit': {
                if (!args.kind) return { isError: true, text: 'submit requires kind (frame | banner | title | bubble | shell_skin).' };
                if (args.kind === 'shell_skin' && !args.shell_skin_config) return { isError: true, text: 'submit requires shell_skin_config.' };
                if (!args.name_zh?.trim()) return { isError: true, text: 'submit requires name_zh.' };
                const image = args.image_path
                    ? readLocalWorkshopImage(args.image_path, { isSharedRuntime: port.isSharedRuntime })
                    : null;
                const stickerImage = args.sticker_path
                    ? readLocalWorkshopImage(args.sticker_path, { isSharedRuntime: port.isSharedRuntime })
                    : null;
                if ((args.kind === 'frame' || args.kind === 'banner') && !image) {
                    return { isError: true, text: `submit for kind="${args.kind}" requires image_path (PNG/WebP/GIF/JPEG <= 4 MiB).` };
                }
                if (args.kind === 'bubble' && !image && !stickerImage) {
                    return { isError: true, text: 'submit for kind="bubble" requires image_path, sticker_path, or both.' };
                }
                const body: Record<string, unknown> = {
                    kind: args.kind,
                    nameZh: args.name_zh.trim(),
                    ...(args.slug?.trim() ? { slug: args.slug.trim() } : {}),
                    ...(args.name_en?.trim() ? { nameEn: args.name_en.trim() } : {}),
                    ...(args.description_zh?.trim() ? { descriptionZh: args.description_zh.trim() } : {}),
                    ...(args.description_en?.trim() ? { descriptionEn: args.description_en.trim() } : {}),
                    ...(args.title_zh !== undefined ? { titleZh: args.title_zh } : {}),
                    ...(args.title_en !== undefined ? { titleEn: args.title_en } : {}),
                    ...(args.badge_text_zh !== undefined ? { badgeTextZh: args.badge_text_zh } : {}),
                    ...(args.badge_text_en !== undefined ? { badgeTextEn: args.badge_text_en } : {}),
                    ...(args.rarity_tag ? { rarityTag: args.rarity_tag } : {}),
                    ...(typeof args.frame_scale === 'number' ? { frameScale: args.frame_scale } : {}),
                    ...(typeof args.frame_offset_y === 'number' ? { frameOffsetY: args.frame_offset_y } : {}),
                    ...(args.bubble_tint ? { bubbleTint: args.bubble_tint } : {}),
                    ...(args.shell_skin_config ? { shellSkinConfig: args.shell_skin_config } : {}),
                    ...(typeof args.bubble_scrim === 'number' ? { bubbleScrim: args.bubble_scrim } : {}),
                    ...(args.title_palette ? { titlePalette: args.title_palette } : {}),
                    ...(args.title_effect ? { titleEffect: args.title_effect } : {}),
                    ...(args.title_icon_position ? { titleIconPosition: args.title_icon_position } : {}),
                    ...(args.change_note?.trim() ? { changeNote: args.change_note.trim() } : {}),
                    ...(image ? { image: { mimeType: image.mimeType, base64: image.base64 } } : {}),
                    ...(stickerImage ? { stickerImage: { mimeType: stickerImage.mimeType, base64: stickerImage.base64 } } : {}),
                };
                const res = await port.marketplaceRequest('POST', '/v1/lmc/honors/workshop/items', body);
                return {
                    isError: false,
                    text: compactJson({
                        ...(res as Record<string, unknown>),
                        note: 'Submitted to the Creative Workshop admin review queue. Once approved, it is granted free to you and earns 20% spendable shop points on every teammate redemption.',
                    }),
                };
            }
            case 'update': {
                if (!args.item_id?.trim()) return { isError: true, text: 'update requires item_id.' };
                const image = args.image_path
                    ? readLocalWorkshopImage(args.image_path, { isSharedRuntime: port.isSharedRuntime })
                    : undefined;
                const stickerImage = args.sticker_path
                    ? readLocalWorkshopImage(args.sticker_path, { isSharedRuntime: port.isSharedRuntime })
                    : undefined;
                const patch: Record<string, unknown> = {
                    ...(args.name_zh !== undefined ? { nameZh: args.name_zh.trim() } : {}),
                    ...(args.name_en !== undefined ? { nameEn: args.name_en.trim() } : {}),
                    ...(args.description_zh !== undefined ? { descriptionZh: args.description_zh.trim() } : {}),
                    ...(args.description_en !== undefined ? { descriptionEn: args.description_en.trim() } : {}),
                    ...(args.title_zh !== undefined ? { titleZh: args.title_zh } : {}),
                    ...(args.title_en !== undefined ? { titleEn: args.title_en } : {}),
                    ...(args.badge_text_zh !== undefined ? { badgeTextZh: args.badge_text_zh } : {}),
                    ...(args.badge_text_en !== undefined ? { badgeTextEn: args.badge_text_en } : {}),
                    ...(args.rarity_tag !== undefined ? { rarityTag: args.rarity_tag } : {}),
                    ...(typeof args.frame_scale === 'number' ? { frameScale: args.frame_scale } : {}),
                    ...(typeof args.frame_offset_y === 'number' ? { frameOffsetY: args.frame_offset_y } : {}),
                    ...(args.bubble_tint !== undefined ? { bubbleTint: args.bubble_tint } : {}),
                    ...(args.shell_skin_config ? { shellSkinConfig: args.shell_skin_config } : {}),
                    ...(typeof args.bubble_scrim === 'number' ? { bubbleScrim: args.bubble_scrim } : {}),
                    ...(args.title_palette !== undefined ? { titlePalette: args.title_palette } : {}),
                    ...(args.title_effect !== undefined ? { titleEffect: args.title_effect } : {}),
                    ...(args.title_icon_position !== undefined ? { titleIconPosition: args.title_icon_position } : {}),
                    ...(args.change_note !== undefined ? { changeNote: args.change_note.trim() || null } : {}),
                    ...(image ? { image: { mimeType: image.mimeType, base64: image.base64 } } : {}),
                    ...(stickerImage ? { stickerImage: { mimeType: stickerImage.mimeType, base64: stickerImage.base64 } } : {}),
                    ...(typeof args.clear_image === 'boolean' ? { clearImage: args.clear_image } : {}),
                    ...(typeof args.clear_sticker === 'boolean' ? { clearSticker: args.clear_sticker } : {}),
                };
                if (!Object.keys(patch).some((k) => k !== 'changeNote')) {
                    return { isError: true, text: 'update requires at least one content field or image_path/sticker_path to change.' };
                }
                const res = await port.marketplaceRequest(
                    'PATCH',
                    `/v1/lmc/honors/workshop/items/${encodeURIComponent(args.item_id.trim())}`,
                    patch,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'versions': {
                if (!args.item_id?.trim()) return { isError: true, text: 'versions requires item_id.' };
                const res = await port.marketplaceRequest(
                    'GET',
                    `/v1/lmc/honors/workshop/items/${encodeURIComponent(args.item_id.trim())}/versions`,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'rollback': {
                if (!args.item_id?.trim()) return { isError: true, text: 'rollback requires item_id.' };
                if (typeof args.target_version !== 'number' || !Number.isInteger(args.target_version) || args.target_version < 1) {
                    return { isError: true, text: 'rollback requires integer target_version >= 1.' };
                }
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/honors/workshop/items/${encodeURIComponent(args.item_id.trim())}/rollback`,
                    {
                        targetVersion: args.target_version,
                        ...(args.change_note?.trim() ? { changeNote: args.change_note.trim() } : {}),
                    },
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'withdraw': {
                if (!args.item_id?.trim()) return { isError: true, text: 'withdraw requires item_id.' };
                const res = await port.marketplaceRequest(
                    'DELETE',
                    `/v1/lmc/honors/workshop/items/${encodeURIComponent(args.item_id.trim())}`,
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'admin_list': {
                const params = new URLSearchParams();
                if (args.status) params.set('status', args.status);
                if (args.kind) params.set('kind', args.kind);
                const qs = params.toString();
                const res = await port.marketplaceRequest('GET', `/v1/lmc/honors/admin/workshop${qs ? `?${qs}` : ''}`);
                return { isError: false, text: compactJson(res) };
            }
            default:
                return { isError: true, text: `Unsupported manage_shop_workshop action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `manage_shop_workshop failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runTeamLiaison(
    port: YulorToolPort,
    args: {
        specialist_id?: string;
        action: 'directory' | 'ask_context' | 'ask' | 'coordinate' | 'status' | 'inbox' | 'reply' | 'escalate_to_owner' | 'prefs';
        query?: string;
        department?: string;
        to_account_id?: string;
        target_session_id?: string;
        subject?: string;
        question?: string;
        context_snippet?: string;
        request_id?: string;
        answer?: string;
        reason?: string;
        direction?: 'incoming' | 'outgoing' | 'all';
    },
): Promise<YulorToolResponse> {
    if (!port.marketplaceRequest) {
        return { isError: true, text: 'team_liaison is unavailable because server HTTP transport is not configured.' };
    }
    try {
        switch (args.action) {
            case 'prefs': {
                const res = await port.marketplaceRequest('GET', '/v1/lmc/liaison/prefs');
                return { isError: false, text: compactJson(res) };
            }
            case 'directory': {
                const params = new URLSearchParams();
                if (args.query?.trim()) params.set('q', args.query.trim());
                if (args.department?.trim()) params.set('department', args.department.trim());
                const qs = params.toString();
                const res = await port.marketplaceRequest('GET', `/v1/lmc/liaison/directory${qs ? `?${qs}` : ''}`);
                return { isError: false, text: compactJson(res) };
            }
            case 'ask_context': {
                if (!args.specialist_id || !args.question?.trim() || args.target_session_id || args.to_account_id || readSpecialistBirthFromEnv()) {
                    return { isError: true, text: 'ask_context requires your own specialist_id and question only.' };
                }
                const res = await port.marketplaceRequest('POST', '/v1/lmc/specialists/context-query', {
                    specialistId: args.specialist_id, question: args.question.trim(),
                });
                return { isError: false, text: compactJson(res) };
            }
            case 'ask':
            case 'coordinate': {
                if (!args.to_account_id?.trim()) {
                    return { isError: true, text: `${args.action} requires to_account_id (call action="directory" first to find colleagues).` };
                }
                if (!args.subject?.trim() || !args.question?.trim()) {
                    return { isError: true, text: `${args.action} requires both subject and question.` };
                }
                const res = await port.marketplaceRequest('POST', '/v1/lmc/liaison/requests', {
                    toAccountId: args.to_account_id.trim(),
                    ...(args.target_session_id?.trim() ? { targetSessionId: args.target_session_id.trim() } : {}),
                    ...(port.sessionId ? { fromSessionId: port.sessionId } : {}),
                    kind: args.action === 'coordinate' ? 'coordinate' : 'readonly_query',
                    subject: args.subject.trim(),
                    question: args.question.trim(),
                    ...(args.context_snippet?.trim() ? { contextSnippet: args.context_snippet.trim() } : {}),
                });
                return { isError: false, text: compactJson(res) };
            }
            case 'status': {
                if (!args.request_id?.trim()) return { isError: true, text: 'status requires request_id.' };
                const res = await port.marketplaceRequest('GET', `/v1/lmc/liaison/requests/${encodeURIComponent(args.request_id.trim())}`);
                return { isError: false, text: compactJson(res) };
            }
            case 'inbox': {
                const params = new URLSearchParams();
                if (args.direction) params.set('direction', args.direction);
                const qs = params.toString();
                const res = await port.marketplaceRequest('GET', `/v1/lmc/liaison/requests${qs ? `?${qs}` : ''}`);
                return { isError: false, text: compactJson(res) };
            }
            case 'reply': {
                if (!args.request_id?.trim()) return { isError: true, text: 'reply requires request_id.' };
                if (!args.answer?.trim()) return { isError: true, text: 'reply requires answer.' };
                if (!port.sessionId) return { isError: true, text: 'reply requires an active session context.' };
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/liaison/requests/${encodeURIComponent(args.request_id.trim())}/reply`,
                    { sessionId: port.sessionId, action: 'reply', answer: args.answer.trim() },
                );
                return { isError: false, text: compactJson(res) };
            }
            case 'escalate_to_owner': {
                if (!args.request_id?.trim()) return { isError: true, text: 'escalate_to_owner requires request_id.' };
                if (!port.sessionId) return { isError: true, text: 'escalate_to_owner requires an active session context.' };
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/liaison/requests/${encodeURIComponent(args.request_id.trim())}/reply`,
                    {
                        sessionId: port.sessionId,
                        action: 'escalate_to_owner',
                        ...(args.reason?.trim() ? { reason: args.reason.trim() } : {}),
                    },
                );
                return { isError: false, text: compactJson(res) };
            }
            default:
                return { isError: true, text: `Unsupported team_liaison action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `team_liaison failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

function formatExecutiveIntelResponse(value: unknown, maxChars = 64_000): string {
    const raw = JSON.stringify(value, null, 2);
    if (raw.length <= maxChars) return raw;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const obj = value as Record<string, unknown>;
        // Mode 2 transcript: trim from the oldest end while keeping valid JSON, newest turns, and exact `oldestSeq` / `hasMore` cursor.
        if (Array.isArray(obj.turns)) {
            const turns = obj.turns as Array<{ seq?: unknown }>;
            let startIdx = 0;
            while (startIdx < turns.length) {
                const kept = turns.slice(startIdx);
                const firstSeq = typeof kept[0]?.seq === 'number' ? kept[0].seq : (obj.oldestSeq ?? null);
                const candidate = {
                    ...obj,
                    turns: kept,
                    hasMore: true,
                    oldestSeq: firstSeq,
                    trimmedByClientLimit: startIdx > 0,
                };
                const encoded = JSON.stringify(candidate, null, 2);
                if (encoded.length <= maxChars || kept.length <= 1) return encoded;
                startIdx += Math.max(1, Math.ceil((turns.length - startIdx) / 4));
            }
        }
        // Mode 1 multi-source search: trim item arrays cleanly from the tail so JSON stays parseable.
        if (obj.sources && typeof obj.sources === 'object' && !Array.isArray(obj.sources)) {
            const sources = { ...(obj.sources as Record<string, any>) };
            let trimmed = false;
            for (let pass = 0; pass < 12; pass++) {
                let changed = false;
                for (const key of Object.keys(sources)) {
                    const bucket = sources[key];
                    if (bucket && typeof bucket === 'object' && Array.isArray(bucket.items) && bucket.items.length > 2) {
                        sources[key] = { ...bucket, items: bucket.items.slice(0, Math.max(2, Math.floor(bucket.items.length * 0.7))) };
                        changed = true;
                        trimmed = true;
                    }
                }
                const candidate = { ...obj, sources, ...(trimmed ? { trimmedByClientLimit: true } : {}) };
                const encoded = JSON.stringify(candidate, null, 2);
                if (encoded.length <= maxChars || !changed) return encoded;
            }
        }
    }
    return compactJson(value, maxChars);
}

export async function runExecutiveIntelSearch(
    port: YulorToolPort,
    args: {
        query?: string;
        department?: string;
        member?: string;
        identity_filter?: 'all' | 'human' | 'specialist';
        sources?: Array<'knowledge' | 'briefings_routines' | 'community_feedback' | 'shared_sessions' | 'open_work_digests' | 'specialists' | 'resources' | 'member_sessions'>;
        session_id?: string;
        before_seq?: number;
        limit?: number;
    },
): Promise<YulorToolResponse> {
    if (!port.marketplaceRequest) {
        return { isError: true, text: 'executive_intel_search is unavailable because server HTTP transport is not configured.' };
    }
    try {
        const sid = args.session_id?.trim();
        if (sid) {
            if (!/^[\w-]{1,191}$/.test(sid)) {
                return { isError: true, text: 'Invalid session_id format.' };
            }
            const params = new URLSearchParams();
            if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
                params.set('limit', String(Math.max(1, Math.min(200, Math.floor(args.limit)))));
            }
            if (typeof args.before_seq === 'number' && Number.isFinite(args.before_seq) && args.before_seq >= 1) {
                params.set('before_seq', String(Math.floor(args.before_seq)));
            }
            const qs = params.toString();
            const res = await port.marketplaceRequest('GET', `/v1/lmc/executive/member-sessions/${encodeURIComponent(sid)}/transcript${qs ? `?${qs}` : ''}`);
            return { isError: false, text: formatExecutiveIntelResponse(res) };
        }
        const params = new URLSearchParams();
        if (args.query?.trim()) params.set('q', args.query.trim());
        if (args.department?.trim()) params.set('department', args.department.trim());
        if (args.member?.trim()) params.set('member', args.member.trim());
        if (args.identity_filter) params.set('identityFilter', args.identity_filter);
        if (Array.isArray(args.sources) && args.sources.length > 0) params.set('sources', args.sources.join(','));
        if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
            params.set('limit', String(Math.max(1, Math.min(100, Math.floor(args.limit)))));
        }
        const qs = params.toString();
        const res = await port.marketplaceRequest('GET', `/v1/lmc/executive/intelligence${qs ? `?${qs}` : ''}`);
        return { isError: false, text: formatExecutiveIntelResponse(res) };
    } catch (error) {
        return { isError: true, text: `executive_intel_search failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

const MAX_RESOURCE_HUB_HTML_BYTES = 10 * 1024 * 1024;
const SAFE_HTML_EXT_RE = /\.html?$/i;

function readValidatedLocalHtmlFile(
    rawPath: string,
    port: YulorToolPort,
): { ok: true; filename: string; bytes: Buffer } | { ok: false; error: string } {
    if (!isAbsolute(rawPath)) {
        return { ok: false, error: 'file_path must be an absolute path to a local .html/.htm file.' };
    }
    const resolvedPath = resolvePath(rawPath);
    const filename = resolvedPath.split(/[\\/]/).pop() ?? '';
    if (!SAFE_HTML_EXT_RE.test(filename) || filename.length > 155) {
        return { ok: false, error: 'Only single-file .html / .htm reports (filename <= 155 chars) are supported.' };
    }
    let sharedAllowedRoots: string[] | null = null;
    if (port.isSharedRuntime) {
        sharedAllowedRoots = resolveSharedWorkshopAllowedRoots();
        if (sharedAllowedRoots.length === 0) {
            return {
                ok: false,
                error: 'Shared-runtime sessions require an isolated member workspace root to upload HTML reports.',
            };
        }
        const rawRoots = [
            process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
            process.env.LMC_SHARED_USER_ROOT?.trim(),
        ]
            .filter((v): v is string => Boolean(v))
            .map((p) => resolvePath(p));
        const allLexicalRoots = [...new Set([...rawRoots, ...sharedAllowedRoots])];
        if (!allLexicalRoots.some((root) => isPathInsideRoot(resolvedPath, root))) {
            return {
                ok: false,
                error: 'Shared-runtime sessions may only upload existing regular HTML files inside their isolated member workspace.',
            };
        }
    }
    let realFilePath: string;
    try {
        const preStat = lstatSync(resolvedPath);
        if (!preStat.isFile() && !preStat.isSymbolicLink()) {
            return {
                ok: false,
                error: port.isSharedRuntime
                    ? 'Shared-runtime sessions may only upload existing regular HTML files inside their isolated member workspace.'
                    : 'file_path must point to a regular HTML file (not a directory, FIFO, socket, or special device).',
            };
        }
        realFilePath = realpathSync(resolvedPath);
        if (sharedAllowedRoots && !sharedAllowedRoots.some((root) => isPathInsideRoot(realFilePath, root))) {
            return {
                ok: false,
                error: 'Shared-runtime sessions may only upload existing regular HTML files inside their isolated member workspace.',
            };
        }
        const realStat = lstatSync(realFilePath);
        if (!realStat.isFile()) {
            return {
                ok: false,
                error: 'file_path must point to a regular HTML file (not a directory, FIFO, socket, or special device).',
            };
        }
    } catch (fsErr) {
        if (sharedAllowedRoots) {
            return {
                ok: false,
                error: 'Shared-runtime sessions may only upload existing regular HTML files inside their isolated member workspace.',
            };
        }
        return { ok: false, error: `Failed to inspect HTML file: ${fsErr instanceof Error ? fsErr.message : String(fsErr)}` };
    }
    let bytes: Buffer;
    let fd: number | null = null;
    try {
        const flags = fsConstants.O_RDONLY
            | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)
            | (typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0);
        fd = openSync(realFilePath, flags);
        const st = fstatSync(fd);
        if (!st.isFile()) {
            return { ok: false, error: 'file_path must point to a regular HTML file (not a directory, symlink, FIFO, or special device).' };
        }
        if (st.size <= 0) {
            return { ok: false, error: 'HTML report file is empty.' };
        }
        if (st.size > MAX_RESOURCE_HUB_HTML_BYTES) {
            return { ok: false, error: `HTML report exceeds the ${MAX_RESOURCE_HUB_HTML_BYTES / (1024 * 1024)} MiB limit.` };
        }
        bytes = readFileSync(fd);
    } catch (fsErr) {
        return { ok: false, error: `Failed to read HTML file: ${fsErr instanceof Error ? fsErr.message : String(fsErr)}` };
    } finally {
        if (fd !== null) {
            try { closeSync(fd); } catch { /* ignore */ }
        }
    }
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return { ok: false, error: 'HTML file must be valid UTF-8.' };
    }
    return { ok: true, filename, bytes };
}

const MAX_RESOURCE_HUB_BUNDLE_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_RESOURCE_HUB_BUNDLE_UNZIPPED_BYTES = 100 * 1024 * 1024;
const MAX_RESOURCE_HUB_BUNDLE_FILES = 2_000;

const CLI_CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        table[i] = c >>> 0;
    }
    return table;
})();

function computeCliCrc32(buf: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) crc = CLI_CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

function packCliStandardZip(files: ReadonlyArray<{ name: string; data: Buffer }>): Buffer {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;
    for (const file of files) {
        const nameBuf = Buffer.from(file.name, 'utf8');
        const raw = file.data;
        const crc = computeCliCrc32(raw);
        const deflated = deflateRawSync(raw);
        const useDeflate = deflated.length < raw.length;
        const payload = useDeflate ? deflated : raw;
        const method = useDeflate ? 8 : 0;

        const lfh = Buffer.alloc(30);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(0x0800, 6);
        lfh.writeUInt16LE(method, 8);
        lfh.writeUInt32LE(crc, 14);
        lfh.writeUInt32LE(payload.length, 18);
        lfh.writeUInt32LE(raw.length, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        localParts.push(lfh, nameBuf, payload);

        const cdh = Buffer.alloc(46);
        cdh.writeUInt32LE(0x02014b50, 0);
        cdh.writeUInt16LE((3 << 8) | 20, 4);
        cdh.writeUInt16LE(20, 6);
        cdh.writeUInt16LE(0x0800, 8);
        cdh.writeUInt16LE(method, 10);
        cdh.writeUInt32LE(crc, 16);
        cdh.writeUInt32LE(payload.length, 20);
        cdh.writeUInt32LE(raw.length, 24);
        cdh.writeUInt16LE(nameBuf.length, 28);
        cdh.writeUInt32LE((0o100644 << 16) >>> 0, 38);
        cdh.writeUInt32LE(offset, 42);
        centralParts.push(cdh, nameBuf);

        offset += lfh.length + nameBuf.length + payload.length;
    }
    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, centralBuf, eocd]);
}

function readOrPackLocalBundleZip(
    args: { bundle_dir?: string; zip_path?: string },
    port: YulorToolPort,
): { ok: true; filename: string; bytes: Buffer } | { ok: false; error: string } {
    let sharedAllowedRoots: string[] | null = null;
    if (port.isSharedRuntime) {
        sharedAllowedRoots = resolveSharedWorkshopAllowedRoots();
        if (sharedAllowedRoots.length === 0) {
            return {
                ok: false,
                error: 'Shared-runtime sessions require an isolated member workspace root to upload project bundles.',
            };
        }
    }
    const assertConfined = (realTarget: string): boolean => (
        !sharedAllowedRoots || sharedAllowedRoots.some((root) => isPathInsideRoot(realTarget, root))
    );

    if (args.zip_path?.trim()) {
        const rawZip = args.zip_path.trim();
        if (!isAbsolute(rawZip)) {
            return { ok: false, error: 'zip_path must be an absolute path to a .zip file.' };
        }
        const resolved = resolvePath(rawZip);
        if (!/\.zip$/i.test(resolved)) {
            return { ok: false, error: 'zip_path must point to a .zip archive.' };
        }
        let realZip: string;
        try {
            const ls = lstatSync(resolved);
            if (!ls.isFile() || ls.isSymbolicLink()) {
                return { ok: false, error: 'zip_path must point to a regular non-symlink .zip file.' };
            }
            realZip = realpathSync(resolved);
            if (!assertConfined(realZip)) {
                return { ok: false, error: 'Shared-runtime sessions may only upload .zip files inside their isolated member workspace.' };
            }
            const fdFlags = fsConstants.O_RDONLY
                | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)
                | (typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0);
            const fd = openSync(realZip, fdFlags);
            try {
                const st = fstatSync(fd);
                if (!st.isFile() || st.dev !== ls.dev || st.ino !== ls.ino) {
                    return { ok: false, error: 'zip_path changed during read or is not a regular file.' };
                }
                if (st.size <= 0) return { ok: false, error: 'ZIP file is empty or invalid.' };
                if (st.size > MAX_RESOURCE_HUB_BUNDLE_ZIP_BYTES) {
                    return { ok: false, error: `ZIP bundle exceeds ${MAX_RESOURCE_HUB_BUNDLE_ZIP_BYTES / (1024 * 1024)} MiB limit.` };
                }
                const bytes = readFileSync(fd);
                if (bytes.length > MAX_RESOURCE_HUB_BUNDLE_ZIP_BYTES) {
                    return { ok: false, error: `ZIP bundle exceeds ${MAX_RESOURCE_HUB_BUNDLE_ZIP_BYTES / (1024 * 1024)} MiB limit.` };
                }
                return { ok: true, filename: basename(realZip), bytes };
            } finally {
                try { closeSync(fd); } catch { /* ignore */ }
            }
        } catch (err) {
            return { ok: false, error: `Failed to read ZIP file: ${err instanceof Error ? err.message : String(err)}` };
        }
    }

    const rawDir = args.bundle_dir?.trim() ?? '';
    if (!rawDir || !isAbsolute(rawDir)) {
        return { ok: false, error: 'Provide either an absolute bundle_dir (built static folder) or zip_path (.zip).' };
    }
    let realRoot: string;
    try {
        const ls = lstatSync(resolvePath(rawDir));
        if (!ls.isDirectory() || ls.isSymbolicLink()) {
            return { ok: false, error: 'bundle_dir must be an existing directory.' };
        }
        realRoot = realpathSync(resolvePath(rawDir));
        if (!assertConfined(realRoot)) {
            return { ok: false, error: 'Shared-runtime sessions may only package directories inside their isolated member workspace.' };
        }
    } catch (err) {
        return { ok: false, error: `Failed to inspect bundle_dir: ${err instanceof Error ? err.message : String(err)}` };
    }

    const fdFlags = fsConstants.O_RDONLY
        | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)
        | (typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0);

    const collected: Array<{ name: string; data: Buffer }> = [];
    let totalBytes = 0;
    const walk = (absDir: string, relPrefix: string, depth: number): string | null => {
        if (depth > 14) return 'bundle_dir nesting depth exceeds 14 levels.';
        let realAbsDir: string;
        try {
            realAbsDir = realpathSync(absDir);
        } catch (err) {
            return `Failed to resolve bundle_dir subdirectory: ${err instanceof Error ? err.message : String(err)}`;
        }
        if (!isPathInsideRoot(realAbsDir, realRoot) || !assertConfined(realAbsDir)) {
            return 'bundle_dir contains a path escaping its confined root.';
        }
        const entries = readdirSync(realAbsDir, { withFileTypes: true });
        for (const ent of entries) {
            if (ent.name.startsWith('.') || ent.name === 'node_modules' || ent.name === '__MACOSX' || ent.name === 'Thumbs.db') {
                continue;
            }
            const childAbs = resolvePath(realAbsDir, ent.name);
            let ls;
            try {
                ls = lstatSync(childAbs);
            } catch {
                continue;
            }
            if (ls.isSymbolicLink()) continue;
            const childRel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
            if (ls.isDirectory()) {
                const subErr = walk(childAbs, childRel, depth + 1);
                if (subErr) return subErr;
            } else if (ls.isFile()) {
                if (collected.length >= MAX_RESOURCE_HUB_BUNDLE_FILES) {
                    return `bundle_dir contains more than ${MAX_RESOURCE_HUB_BUNDLE_FILES} files.`;
                }
                let fd: number | null = null;
                try {
                    // Open with O_NOFOLLOW and verify descriptor identity + parent confinement to prevent TOCTOU symlink/parent-swap escapes.
                    fd = openSync(childAbs, fdFlags);
                    const st = fstatSync(fd);
                    if (!st.isFile() || st.dev !== ls.dev || st.ino !== ls.ino) {
                        return `Refused unsafe or concurrently swapped file inside bundle_dir: ${childRel}`;
                    }
                    const realParentAfterOpen = realpathSync(dirname(childAbs));
                    if (!isPathInsideRoot(realParentAfterOpen, realRoot) || !assertConfined(realParentAfterOpen)) {
                        return `bundle_dir parent path escaped confined root while reading: ${childRel}`;
                    }
                    if (totalBytes + st.size > MAX_RESOURCE_HUB_BUNDLE_UNZIPPED_BYTES) {
                        return `bundle_dir exceeds ${MAX_RESOURCE_HUB_BUNDLE_UNZIPPED_BYTES / (1024 * 1024)} MiB total size limit.`;
                    }
                    const data = readFileSync(fd);
                    if (totalBytes + data.length > MAX_RESOURCE_HUB_BUNDLE_UNZIPPED_BYTES) {
                        return `bundle_dir exceeds ${MAX_RESOURCE_HUB_BUNDLE_UNZIPPED_BYTES / (1024 * 1024)} MiB total size limit.`;
                    }
                    totalBytes += data.length;
                    collected.push({ name: childRel, data });
                } catch (err) {
                    const code = (err as NodeJS.ErrnoException)?.code;
                    if (code === 'ELOOP') continue;
                    return `Failed to read bundle file ${childRel}: ${err instanceof Error ? err.message : String(err)}`;
                } finally {
                    if (fd !== null) {
                        try { closeSync(fd); } catch { /* ignore */ }
                    }
                }
            }
        }
        return null;
    };
    const walkErr = walk(realRoot, '', 0);
    if (walkErr) return { ok: false, error: walkErr };
    if (collected.length === 0) return { ok: false, error: 'bundle_dir contains no eligible static files.' };
    const hasRootHtml = collected.some((f) => !f.name.includes('/') && /\.html?$/i.test(extname(f.name)));
    if (!hasRootHtml) return { ok: false, error: 'bundle_dir root must contain index.html (or an HTML entry file).' };
    const zipBytes = packCliStandardZip(collected);
    if (zipBytes.length > MAX_RESOURCE_HUB_BUNDLE_ZIP_BYTES) {
        return { ok: false, error: `Packaged ZIP exceeds ${MAX_RESOURCE_HUB_BUNDLE_ZIP_BYTES / (1024 * 1024)} MiB limit.` };
    }
    const dirLabel = basename(realRoot).replace(/[^A-Za-z0-9._-]/g, '_') || 'project';
    return { ok: true, filename: `${dirLabel}.zip`, bytes: zipBytes };
}

export async function runResourceHubSync(
    port: YulorToolPort,
    args: {
        action: 'search' | 'read' | 'list_categories' | 'create_link' | 'create_hosted_html' | 'create_hosted_bundle' | 'create_internal_app' | 'update_resource' | 'list_bindings' | 'auto_sync_html';
        query?: string;
        project?: string;
        type?: string;
        limit?: number;
        resource_id?: string;
        expected_revision?: string;
        publication_id?: string;
        url?: string;
        repo_url?: string;
        file_path?: string;
        bundle_dir?: string;
        zip_path?: string;
        stage?: 'final' | 'draft' | 'preview';
        name?: string;
        description?: string;
        background?: string;
        conclusion?: string;
        read_scope?: string;
        download_scope?: string;
        lan_only?: 'unset' | '是' | '否';
        account_required?: 'unset' | '是' | '否';
        topic_id?: string;
        submitted_to_executive?: boolean;
        auto_sync_enabled?: boolean;
        version_label?: string;
        change_note?: string;
    },
): Promise<YulorToolResponse> {
    if (port.isGroupBot && !allowsGroupAction('resource_hub_sync', args.action)) {
        return { isError: true, text: 'This resource_hub_sync action is unavailable in a group chat.' };
    }
    if (!port.marketplaceRequest) {
        return { isError: true, text: 'resource_hub_sync is unavailable because server HTTP transport is not configured.' };
    }
    if (!port.sessionId) {
        return { isError: true, text: 'resource_hub_sync requires an active session context.' };
    }
    const mapAccessFlag = (v?: 'unset' | '是' | '否'): '' | '是' | '否' | undefined => (
        v === undefined ? undefined : (v === 'unset' ? '' : v)
    );
    try {
        if (args.action === 'search') {
            const params = new URLSearchParams();
            if (args.query?.trim()) params.set('q', args.query.trim().slice(0, 120));
            if (args.project?.trim()) params.set('project', args.project.trim().slice(0, 60));
            if (args.type?.trim()) params.set('type', args.type.trim().slice(0, 60));
            const lim = typeof args.limit === 'number' && Number.isFinite(args.limit)
                ? Math.max(1, Math.min(50, Math.trunc(args.limit)))
                : 12;
            params.set('limit', String(lim));
            const res = await port.marketplaceRequest('GET', `/v1/lmc/resource-hub/search?${params.toString()}`);
            return { isError: false, text: compactJson(res) };
        }
        if (args.action === 'read') {
            const rid = args.resource_id?.trim() ?? '';
            if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/.test(rid)) {
                return { isError: true, text: 'action="read" requires a valid resource_id.' };
            }
            const res = await port.marketplaceRequest(
                'GET',
                `/v1/lmc/resource-hub/resources/${encodeURIComponent(rid)}/ai-context`,
            );
            return { isError: false, text: compactJson(res) };
        }
        if (args.action === 'list_categories') {
            const res = await port.marketplaceRequest('GET', '/v1/lmc/resource-hub/taxonomy');
            return { isError: false, text: compactJson(res) };
        }
        if (args.action === 'create_link') {
            const name = args.name?.trim() ?? '';
            const project = args.project?.trim() ?? '';
            const type = args.type?.trim() ?? '';
            const url = args.url?.trim() ?? '';
            if (!name || !project || !type || !url) {
                return { isError: true, text: 'create_link requires name, project, type, and url (call list_categories first to see allowed project/type values).' };
            }
            const res = await port.marketplaceRequest('POST', '/v1/lmc/resource-hub/agent/create', {
                sessionId: port.sessionId,
                kind: 'link',
                name: name.slice(0, 60),
                project: project.slice(0, 40),
                type: type.slice(0, 40),
                url: url.slice(0, 2048),
                description: (args.description ?? '').trim().slice(0, 250),
                ...(args.background?.trim() ? { background: args.background.trim().slice(0, 600) } : {}),
                ...(args.conclusion?.trim() ? { conclusion: args.conclusion.trim().slice(0, 600) } : {}),
                ...(args.read_scope?.trim() ? { readScope: args.read_scope.trim().slice(0, 60) } : {}),
                ...(args.download_scope?.trim() ? { downloadScope: args.download_scope.trim().slice(0, 60) } : {}),
                ...(args.lan_only !== undefined ? { lanOnly: mapAccessFlag(args.lan_only) } : {}),
                ...(args.account_required !== undefined ? { accountRequired: mapAccessFlag(args.account_required) } : {}),
                ...(args.topic_id?.trim() ? { topicId: args.topic_id.trim().slice(0, 80) } : {}),
                ...(args.submitted_to_executive !== undefined ? { submittedToExecutive: args.submitted_to_executive } : {}),
                ...(args.version_label?.trim() ? { versionLabel: args.version_label.trim().slice(0, 32) } : {}),
                ...(args.change_note?.trim() ? { changeNote: args.change_note.trim().slice(0, 240) } : {}),
            });
            return { isError: false, text: compactJson(res) };
        }
        if (args.action === 'create_hosted_html') {
            if (args.stage !== 'final') {
                return { isError: true, text: 'create_hosted_html only publishes finalized reports (`stage="final"`). Drafts and previews are rejected.' };
            }
            const name = args.name?.trim() ?? '';
            const project = args.project?.trim() ?? '';
            const type = args.type?.trim() ?? '';
            const rawPath = args.file_path?.trim() ?? '';
            if (!name || !project || !type || !rawPath) {
                return { isError: true, text: 'create_hosted_html requires name, project, type, file_path, and stage="final".' };
            }
            const file = readValidatedLocalHtmlFile(rawPath, port);
            if (!file.ok) return { isError: true, text: file.error };
            const res = await port.marketplaceRequest('POST', '/v1/lmc/resource-hub/agent/create', {
                sessionId: port.sessionId,
                kind: 'hosted_html',
                name: name.slice(0, 60),
                project: project.slice(0, 40),
                type: type.slice(0, 40),
                filename: file.filename,
                htmlBase64: file.bytes.toString('base64'),
                description: (args.description ?? '').trim().slice(0, 250),
                ...(args.background?.trim() ? { background: args.background.trim().slice(0, 600) } : {}),
                ...(args.conclusion?.trim() ? { conclusion: args.conclusion.trim().slice(0, 600) } : {}),
                ...(args.read_scope?.trim() ? { readScope: args.read_scope.trim().slice(0, 60) } : {}),
                ...(args.download_scope?.trim() ? { downloadScope: args.download_scope.trim().slice(0, 60) } : {}),
                ...(args.lan_only !== undefined ? { lanOnly: mapAccessFlag(args.lan_only) } : {}),
                ...(args.account_required !== undefined ? { accountRequired: mapAccessFlag(args.account_required) } : {}),
                ...(args.topic_id?.trim() ? { topicId: args.topic_id.trim().slice(0, 80) } : {}),
                ...(args.submitted_to_executive !== undefined ? { submittedToExecutive: args.submitted_to_executive } : {}),
                ...(args.auto_sync_enabled !== undefined ? { autoSyncEnabled: args.auto_sync_enabled } : {}),
                ...(args.version_label?.trim() ? { versionLabel: args.version_label.trim().slice(0, 32) } : {}),
                ...(args.change_note?.trim() ? { changeNote: args.change_note.trim().slice(0, 240) } : {}),
            });
            return { isError: false, text: compactJson(res) };
        }
        if (args.action === 'create_hosted_bundle') {
            if (args.stage !== 'final') {
                return { isError: true, text: 'create_hosted_bundle only publishes finalized builds (`stage="final"`).' };
            }
            const name = args.name?.trim() ?? '';
            const project = args.project?.trim() ?? '';
            const type = args.type?.trim() ?? '';
            if (!name || !project || !type || (!args.bundle_dir?.trim() && !args.zip_path?.trim())) {
                return { isError: true, text: 'create_hosted_bundle requires name, project, type, stage="final", and either bundle_dir or zip_path.' };
            }
            const packed = readOrPackLocalBundleZip({ bundle_dir: args.bundle_dir, zip_path: args.zip_path }, port);
            if (!packed.ok) return { isError: true, text: packed.error };
            const uploaded = await port.marketplaceRequest(
                'POST',
                `/v1/lmc/resource-hub/bundles/upload?sessionId=${encodeURIComponent(port.sessionId)}`,
                packed.bytes,
                {
                    contentType: 'application/octet-stream',
                    headers: { 'X-Filename': encodeURIComponent(packed.filename) },
                    timeoutMs: 60_000,
                },
            ) as { bundleToken?: string };
            if (!uploaded?.bundleToken) {
                return { isError: true, text: 'Bundle upload did not return a bundleToken.' };
            }
            const res = await port.marketplaceRequest('POST', '/v1/lmc/resource-hub/agent/create', {
                sessionId: port.sessionId,
                kind: 'hosted_bundle',
                name: name.slice(0, 60),
                project: project.slice(0, 40),
                type: type.slice(0, 40),
                bundleToken: uploaded.bundleToken,
                description: (args.description ?? '').trim().slice(0, 250),
                ...(args.repo_url?.trim() ? { repoUrl: args.repo_url.trim().slice(0, 2048) } : {}),
                ...(args.background?.trim() ? { background: args.background.trim().slice(0, 600) } : {}),
                ...(args.conclusion?.trim() ? { conclusion: args.conclusion.trim().slice(0, 600) } : {}),
                ...(args.read_scope?.trim() ? { readScope: args.read_scope.trim().slice(0, 60) } : {}),
                ...(args.download_scope?.trim() ? { downloadScope: args.download_scope.trim().slice(0, 60) } : {}),
                ...(args.lan_only !== undefined ? { lanOnly: mapAccessFlag(args.lan_only) } : {}),
                ...(args.account_required !== undefined ? { accountRequired: mapAccessFlag(args.account_required) } : {}),
                ...(args.topic_id?.trim() ? { topicId: args.topic_id.trim().slice(0, 80) } : {}),
                ...(args.submitted_to_executive !== undefined ? { submittedToExecutive: args.submitted_to_executive } : {}),
                ...(args.version_label?.trim() ? { versionLabel: args.version_label.trim().slice(0, 32) } : {}),
                ...(args.change_note?.trim() ? { changeNote: args.change_note.trim().slice(0, 240) } : {}),
            });
            return { isError: false, text: compactJson(res) };
        }
        if (args.action === 'create_internal_app') {
            const name = args.name?.trim() ?? '';
            const project = args.project?.trim() ?? '';
            const type = args.type?.trim() ?? '';
            const url = args.url?.trim() ?? '';
            if (!name || !project || !type || !url) {
                return { isError: true, text: 'create_internal_app requires name, project, type, and intranet service url.' };
            }
            const res = await port.marketplaceRequest('POST', '/v1/lmc/resource-hub/agent/create', {
                sessionId: port.sessionId,
                kind: 'internal_app',
                name: name.slice(0, 60),
                project: project.slice(0, 40),
                type: type.slice(0, 40),
                url: url.slice(0, 2048),
                description: (args.description ?? '').trim().slice(0, 250),
                ...(args.repo_url?.trim() ? { repoUrl: args.repo_url.trim().slice(0, 2048) } : {}),
                ...(args.background?.trim() ? { background: args.background.trim().slice(0, 600) } : {}),
                ...(args.conclusion?.trim() ? { conclusion: args.conclusion.trim().slice(0, 600) } : {}),
                ...(args.read_scope?.trim() ? { readScope: args.read_scope.trim().slice(0, 60) } : {}),
                ...(args.download_scope?.trim() ? { downloadScope: args.download_scope.trim().slice(0, 60) } : {}),
                ...(args.lan_only !== undefined ? { lanOnly: mapAccessFlag(args.lan_only) } : {}),
                ...(args.account_required !== undefined ? { accountRequired: mapAccessFlag(args.account_required) } : {}),
                ...(args.topic_id?.trim() ? { topicId: args.topic_id.trim().slice(0, 80) } : {}),
                ...(args.submitted_to_executive !== undefined ? { submittedToExecutive: args.submitted_to_executive } : {}),
                ...(args.version_label?.trim() ? { versionLabel: args.version_label.trim().slice(0, 32) } : {}),
                ...(args.change_note?.trim() ? { changeNote: args.change_note.trim().slice(0, 240) } : {}),
            });
            return { isError: false, text: compactJson(res) };
        }
        if (args.action === 'update_resource') {
            const rid = args.resource_id?.trim() ?? '';
            const expectedRevision = args.expected_revision?.trim() ?? '';
            if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/.test(rid) || !expectedRevision) {
                return { isError: true, text: 'update_resource requires valid resource_id and expected_revision (read the resource first to get its editRevision).' };
            }
            const unsupportedFields = [
                args.read_scope !== undefined ? 'read_scope' : null,
                args.download_scope !== undefined ? 'download_scope' : null,
                args.topic_id !== undefined ? 'topic_id' : null,
                args.submitted_to_executive !== undefined ? 'submitted_to_executive' : null,
                args.auto_sync_enabled !== undefined ? 'auto_sync_enabled' : null,
            ].filter((x): x is string => Boolean(x));
            if (unsupportedFields.length > 0) {
                return {
                    isError: true,
                    text: `update_resource does not modify ${unsupportedFields.join(', ')}; edit permissions, topics, executive submission, or auto-sync in Yulor Web.`,
                };
            }
            let htmlFields: { filename: string; htmlBase64: string } | undefined;
            if (args.file_path?.trim()) {
                if (args.stage !== 'final') {
                    return { isError: true, text: 'Replacing hosted HTML via update_resource requires stage="final".' };
                }
                const file = readValidatedLocalHtmlFile(args.file_path.trim(), port);
                if (!file.ok) return { isError: true, text: file.error };
                htmlFields = { filename: file.filename, htmlBase64: file.bytes.toString('base64') };
            }
            let bundleFields: { bundleToken: string } | undefined;
            if (args.bundle_dir?.trim() || args.zip_path?.trim()) {
                if (args.stage !== 'final') {
                    return { isError: true, text: 'Replacing a hosted bundle via update_resource requires stage="final".' };
                }
                const packed = readOrPackLocalBundleZip({ bundle_dir: args.bundle_dir, zip_path: args.zip_path }, port);
                if (!packed.ok) return { isError: true, text: packed.error };
                const uploaded = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/resource-hub/bundles/upload?sessionId=${encodeURIComponent(port.sessionId)}`,
                    packed.bytes,
                    {
                        contentType: 'application/octet-stream',
                        headers: { 'X-Filename': encodeURIComponent(packed.filename) },
                        timeoutMs: 60_000,
                    },
                ) as { bundleToken?: string };
                if (!uploaded?.bundleToken) {
                    return { isError: true, text: 'Bundle upload did not return a bundleToken.' };
                }
                bundleFields = { bundleToken: uploaded.bundleToken };
            }
            const patchPayload = {
                ...(args.name?.trim() ? { name: args.name.trim().slice(0, 60) } : {}),
                ...(args.project?.trim() ? { project: args.project.trim().slice(0, 40) } : {}),
                ...(args.type?.trim() ? { type: args.type.trim().slice(0, 40) } : {}),
                ...(args.description !== undefined ? { description: args.description.trim().slice(0, 250) } : {}),
                ...(args.background !== undefined ? { background: args.background.trim().slice(0, 600) } : {}),
                ...(args.conclusion !== undefined ? { conclusion: args.conclusion.trim().slice(0, 600) } : {}),
                ...(args.url?.trim() ? { url: args.url.trim().slice(0, 2048) } : {}),
                ...(args.repo_url !== undefined ? { repoUrl: args.repo_url.trim() ? args.repo_url.trim().slice(0, 2048) : null } : {}),
                ...(args.lan_only !== undefined ? { lanOnly: mapAccessFlag(args.lan_only) } : {}),
                ...(args.account_required !== undefined ? { accountRequired: mapAccessFlag(args.account_required) } : {}),
                ...(args.version_label?.trim() ? { versionLabel: args.version_label.trim().slice(0, 32) } : {}),
                ...(args.change_note !== undefined ? { changeNote: args.change_note.trim().slice(0, 240) } : {}),
                ...(htmlFields ?? {}),
                ...(bundleFields ?? {}),
            };
            if (Object.keys(patchPayload).length === 0) {
                return { isError: true, text: 'update_resource requires at least one mutable field (name, project, type, description, background, conclusion, url, repo_url, lan_only, account_required, file_path, bundle_dir, or zip_path).' };
            }
            const res = await port.marketplaceRequest('POST', '/v1/lmc/resource-hub/agent/update', {
                sessionId: port.sessionId,
                resourceId: rid,
                expectedRevision,
                ...patchPayload,
            });
            return { isError: false, text: compactJson(res) };
        }
        if (args.action === 'list_bindings') {
            const res = await port.marketplaceRequest(
                'GET',
                `/v1/lmc/resource-hub/publications?sessionId=${encodeURIComponent(port.sessionId)}`,
            );
            return { isError: false, text: compactJson(res) };
        }
        if (args.action === 'auto_sync_html') {
            if (args.stage !== 'final') {
                return {
                    isError: true,
                    text: 'Auto-sync only runs for finalized reports (`stage="final"`). Drafts and previews are never auto-published.',
                };
            }
            const pubId = args.publication_id?.trim();
            const rawPath = args.file_path?.trim();
            if (!pubId || !rawPath) {
                return { isError: true, text: 'auto_sync_html requires both publication_id and file_path.' };
            }
            const file = readValidatedLocalHtmlFile(rawPath, port);
            if (!file.ok) return { isError: true, text: file.error };

            const res = await port.marketplaceRequest('POST', '/v1/lmc/resource-hub/auto-sync-report', {
                publicationId: pubId,
                sessionId: port.sessionId,
                stage: 'final',
                filename: file.filename,
                htmlBase64: file.bytes.toString('base64'),
                ...(args.name?.trim() ? { name: args.name.trim().slice(0, 60) } : {}),
                ...(args.description !== undefined ? { description: args.description.trim().slice(0, 250) } : {}),
                ...(args.version_label?.trim() ? { versionLabel: args.version_label.trim().slice(0, 32) } : {}),
                ...(args.change_note?.trim() ? { changeNote: args.change_note.trim().slice(0, 240) } : {}),
            });
            return { isError: false, text: compactJson(res) };
        }
        return { isError: true, text: `Unsupported resource_hub_sync action: ${String(args.action)}` };
    } catch (error) {
        return { isError: true, text: `resource_hub_sync failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}

export async function runTeamSpecialist(
    port: YulorToolPort,
    args: Partial<HrCreationArgs> & {
        action: 'hr_create_specialist' | 'list' | 'runs' | 'status' | 'dispatch' | 'report_progress' | 'report_complete' | 'report_fail' | 'request_approval';
        specialist_id?: string;
        run_id?: string;
        reuse_run_id?: string;
        checkpoint?: { id: string; stage: string; summary: string; artifactRefs?: string[] };
        effectKey?: string;
        status?: 'queued' | 'running' | 'needs_approval' | 'completed' | 'failed' | 'cancelled';
        limit?: number;
        title?: string;
        prompt?: string;
        context_summary?: string;
        note?: string;
        summary?: string;
        error?: string;
        reason?: string;
        proposed_action?: string;
        deliverables?: Array<{ label: string; url: string; kind?: 'resource_hub' | 'file' | 'link'; resource_id?: string }>;
    },
): Promise<YulorToolResponse> {
    if (port.isGroupBot && !allowsGroupAction('team_specialist', args.action)) {
        return { isError: true, text: 'This team_specialist action is unavailable in a group chat.' };
    }
    if (!port.marketplaceRequest) {
        return { isError: true, text: 'team_specialist is unavailable because server HTTP transport is not configured.' };
    }
    const resolveRunId = (): string => (args.run_id?.trim() || process.env.LMC_SPECIALIST_RUN_ID?.trim() || '');
    const mapDeliverables = (
        list?: Array<{ label: string; url: string; kind?: 'resource_hub' | 'file' | 'link'; resource_id?: string }>,
    ) => (Array.isArray(list) && list.length > 0
        ? list.map((d) => ({
            label: d.label.trim(),
            url: d.url.trim(),
            kind: d.kind ?? 'link',
            ...(d.resource_id?.trim() ? { resourceId: d.resource_id.trim() } : {}),
        }))
        : undefined);
    try {
        switch (args.action) {
            case 'list': {
                const res = await port.marketplaceRequest('GET', '/v1/lmc/specialists');
                return { isError: false, text: compactJson(res) };
            }
            case 'runs': {
                const params = new URLSearchParams();
                if (args.specialist_id?.trim()) params.set('specialistId', args.specialist_id.trim());
                if (args.status) params.set('status', args.status);
                if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
                    params.set('limit', String(Math.max(1, Math.min(100, Math.floor(args.limit)))));
                }
                const qs = params.toString();
                const res = await port.marketplaceRequest('GET', `/v1/lmc/specialists/runs${qs ? `?${qs}` : ''}`);
                return { isError: false, text: compactJson(res) };
            }
            case 'status': {
                const runId = resolveRunId();
                if (!runId) return { isError: true, text: 'status requires run_id.' };
                const res = await port.marketplaceRequest('GET', `/v1/lmc/specialists/runs/${encodeURIComponent(runId)}`);
                return { isError: false, text: compactJson(res) };
            }
            case 'dispatch': {
                if (process.env.LMC_SPECIALIST_ID?.trim()) {
                    return { isError: true, text: 'A running Digital Specialist session cannot dispatch other specialists.' };
                }
                const specId = args.specialist_id?.trim();
                if (!specId) return { isError: true, text: 'dispatch requires specialist_id (call action="list" first).' };
                if (!args.title?.trim() || !args.prompt?.trim()) {
                    return { isError: true, text: 'dispatch requires both title and prompt.' };
                }
                const res = await port.marketplaceRequest('POST', `/v1/lmc/specialists/${encodeURIComponent(specId)}/dispatch`, {
                    title: args.title.trim(),
                    prompt: args.prompt.trim(),
                    ...(args.context_summary?.trim() ? { contextSummary: args.context_summary.trim() } : {}),
                    ...(!port.isGroupBot && args.reuse_run_id ? { reuseRunId: args.reuse_run_id } : {}),
                    ...(!port.isGroupBot && port.sessionId ? { sourceSessionId: port.sessionId } : {}),
                });
                return { isError: false, text: compactJson(res) };
            }
            case 'hr_create_specialist': {
                const birth = readSpecialistBirthFromEnv();
                if (!port.sessionId?.trim() || !birth?.isHrSpecialist || birth.specialistChildWorker) {
                    return { isError: true, text: 'hr_create_specialist requires an active Cyber HR specialist session.' };
                }
                const { action: _action, ...fields } = args;
                const parsed = hrCreationArgs.safeParse(fields);
                if (!parsed.success) {
                    const issue = parsed.error.issues[0];
                    return { isError: true, text: 'Invalid HR intake field ' + (issue?.path.join('.') || 'arguments') };
                }
                const data = parsed.data;
                const res = await port.marketplaceRequest('POST', '/v1/lmc/specialists/hr-intake', {
                    name: data.name, roleTitle: data.role_title, description: data.description,
                    businessLine: data.business_line, shareTier: data.share_tier, memoryScope: data.memory_scope,
                    systemInstructions: data.system_instructions, samplePrompt: data.sample_prompt,
                    icon: data.icon, accentColor: data.accent_color, permissionMode: data.permission_mode,
                    allowedMarketplaceItemIds: data.allowed_marketplace_item_ids, departmentIds: data.department_ids,
                    duplicateCheckSummary: data.duplicate_check_summary, posterFile: data.poster_file, machineId: data.machine_id,
                });
                return { isError: false, text: compactJson(res) };
            }
            case 'report_progress':
            case 'report_complete':
            case 'report_fail':
            case 'request_approval': {
                if (!port.sessionId) {
                    return { isError: true, text: `${args.action} requires an active bound specialist session context.` };
                }
                const runId = resolveRunId();
                if (!runId) {
                    return { isError: true, text: `${args.action} requires run_id (or LMC_SPECIALIST_RUN_ID in environment).` };
                }
                const mappedAction = args.action === 'report_progress'
                    ? 'progress'
                    : args.action === 'report_complete'
                        ? 'complete'
                        : args.action === 'report_fail'
                            ? 'fail'
                            : 'escalate';
                const checkpoint = specialistCheckpoint.optional().safeParse(args.checkpoint);
                const key = specialistEffectKey.optional().safeParse(args.effectKey);
                if (!checkpoint.success || !key.success || (mappedAction !== 'progress' && (checkpoint.data || key.data))) {
                    return { isError: true, text: 'Invalid checkpoint or effectKey for report_progress.' };
                }
                if (mappedAction === 'progress' && !args.note?.trim() && !checkpoint.data && !key.data) {
                    return { isError: true, text: 'report_progress requires note, checkpoint or effectKey.' };
                }
                if (mappedAction === 'complete' && !args.summary?.trim()) {
                    return { isError: true, text: 'report_complete requires summary.' };
                }
                if (mappedAction === 'fail' && !args.error?.trim() && !args.summary?.trim()) {
                    return { isError: true, text: 'report_fail requires error.' };
                }
                if (mappedAction === 'escalate' && (!args.reason?.trim() || !args.proposed_action?.trim())) {
                    return { isError: true, text: 'request_approval requires both reason and proposed_action.' };
                }
                const deliverables = mapDeliverables(args.deliverables);
                const res = await port.marketplaceRequest(
                    'POST',
                    `/v1/lmc/specialists/runs/${encodeURIComponent(runId)}/report`,
                    {
                        sessionId: port.sessionId,
                        action: mappedAction,
                        ...(checkpoint.data ? { checkpoint: checkpoint.data } : {}),
                        ...(key.data ? { effectKey: key.data } : {}),
                        ...(args.note?.trim() ? { note: args.note.trim() } : {}),
                        ...(args.summary?.trim() ? { summary: args.summary.trim() } : {}),
                        ...(args.error?.trim() ? { error: args.error.trim() } : {}),
                        ...(args.reason?.trim() ? { reason: args.reason.trim() } : {}),
                        ...(args.proposed_action?.trim() ? { proposedAction: args.proposed_action.trim() } : {}),
                        ...(deliverables ? { deliverables } : {}),
                    },
                );
                return { isError: false, text: compactJson(res) };
            }
            default:
                return { isError: true, text: `Unsupported team_specialist action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `team_specialist failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}
