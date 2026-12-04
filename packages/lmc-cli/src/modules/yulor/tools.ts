import axios from 'axios';
import os from 'node:os';
import { configuration } from '@/configuration';
import { hasAccountQuotaSource, readDashboardQuota } from '@/daemon/accountQuota';
import { createPoeBalanceReader } from '@/daemon/poeBalance';
import type { AgentMailClient, DirectoryEntry } from '@/modules/agentMail/agentMail';
import { readPersistedSessions } from '@/persistence';
import {
    createHttpKvClient,
    dispatchPromptToLocalSession,
    mutateRoutinesWithCas,
    QUOTA_KV_KEY,
    readRoutinesFromKv,
    type KvClient,
    type ScheduledRoutine,
} from './routines';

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
        const msg = data?.errorDetail?.message || data?.error || error.message;
        return status ? `HTTP ${status}: ${msg}` : String(msg || fallback);
    }
    return error instanceof Error ? error.message : fallback;
}

export interface YulorToolPort {
    sessionId: string;
    sessionTitle(): string;
    machineId(): string | null;
    webappUrl: string;
    kv: KvClient;
    listDirectorySessions(): Promise<DirectoryEntry[]>;
    sendMail(toSessionId: string, text: string): Promise<{ ok: boolean; error?: string }>;
    readLocalQuota(force?: boolean): Promise<unknown | null>;
    readPoeBalance(): Promise<unknown | null>;
    fetchMachines(): Promise<Array<{ id: string; active: boolean; activeAt: number; updatedAt: number; name?: string; platform?: string; agentVersion?: string }>>;
    queryUsage(params: { startTime: number; endTime: number; groupBy: 'hour' | 'day' }): Promise<unknown>;
    sendPushEvent(sessionId: string, payload: { kind: 'done' | 'permission' | 'question'; title: string; body: string; data?: Record<string, unknown> }): Promise<unknown>;
    listFiles(limit: number): Promise<unknown>;
    dispatchRoutinePrompt(routine: ScheduledRoutine): Promise<{ delivered: boolean; channel?: string; error?: string }>;
    marketplaceRequest(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<unknown>;
    lanSshRequest?(method: 'GET' | 'POST' | 'DELETE', machineId: string, suffix?: string, body?: unknown): Promise<unknown>;
}

const poeReader = createPoeBalanceReader();

export function createHttpYulorPort(opts: {
    token: string;
    sessionId: string;
    sessionTitle: () => string;
    machineId: () => string | null;
    mail: AgentMailClient | null;
    deliverSelf?: (prompt: string, title: string) => Promise<boolean> | boolean;
    serverUrl?: string;
    webappUrl?: string;
}): YulorToolPort {
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const webappUrl = (opts.webappUrl ?? configuration.webappUrl).replace(/\/$/, '');
    const authHeaders = { Authorization: `Bearer ${opts.token}`, 'Content-Type': 'application/json' };
    const kv = createHttpKvClient(opts.token, base);

    return {
        sessionId: opts.sessionId,
        sessionTitle: opts.sessionTitle,
        machineId: opts.machineId,
        webappUrl,
        kv,
        async listDirectorySessions() {
            if (!opts.mail) return [];
            return opts.mail.list();
        },
        async sendMail(toSessionId: string, text: string) {
            if (!opts.mail) return { ok: false, error: 'Agent mail is unavailable' };
            return opts.mail.send(toSessionId, text, 1);
        },
        async readLocalQuota(force = false) {
            if (!hasAccountQuotaSource()) return null;
            try {
                return await readDashboardQuota(force);
            } catch {
                return null;
            }
        },
        async readPoeBalance() {
            try {
                return await poeReader();
            } catch {
                return null;
            }
        },
        async fetchMachines() {
            const res = await axios.get<Array<{ id: string; active: boolean; activeAt: number; updatedAt: number }>>(
                `${base}/v1/machines`,
                { headers: authHeaders, timeout: 15_000 },
            );
            return Array.isArray(res.data) ? res.data : [];
        },
        async queryUsage(params) {
            const res = await axios.post(
                `${base}/v1/usage/query`,
                params,
                { headers: authHeaders, timeout: 15_000 },
            );
            return res.data;
        },
        async sendPushEvent(sessionId, payload) {
            const res = await axios.post(
                `${base}/v1/sessions/${encodeURIComponent(sessionId)}/push-event`,
                payload,
                { headers: authHeaders, timeout: 15_000 },
            );
            return res.data;
        },
        async listFiles(limit: number) {
            const res = await axios.get(
                `${base}/v1/files`,
                { params: { limit }, headers: authHeaders, timeout: 15_000 },
            );
            return res.data;
        },
        async dispatchRoutinePrompt(routine: ScheduledRoutine) {
            if (routine.sessionId === opts.sessionId && opts.deliverSelf) {
                const ok = await opts.deliverSelf(`[Scheduled Routine · ${routine.title}]\n${routine.prompt}`, routine.title);
                if (ok) return { delivered: true, channel: 'current-session' };
            }
            const local = await dispatchPromptToLocalSession(opts.token, routine.sessionId, routine.prompt, routine.title, base);
            if (local.delivered) return local;
            if (opts.mail && routine.sessionId !== opts.sessionId) {
                const sent = await opts.mail.send(routine.sessionId, `[Scheduled Routine · ${routine.title}]\n${routine.prompt}`, 1);
                if (sent.ok) return { delivered: true, channel: 'agent-mail' };
                return { delivered: false, error: sent.error };
            }
            return { delivered: false, error: 'Target session is unavailable for immediate routine dispatch' };
        },
        async marketplaceRequest(method, routePath, body) {
            const res = await axios.request({
                method,
                url: `${base}${routePath}`,
                headers: {
                    Authorization: `Bearer ${opts.token}`,
                    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                },
                data: body,
                timeout: 15_000,
            });
            return res.data;
        },
        async lanSshRequest(method, machineId, suffix = '', body) {
            const pathSuffix = suffix ? (suffix.startsWith('/') ? suffix : `/${suffix}`) : '';
            const res = await axios.request({
                method,
                url: `${base}/v1/lmc/machines/${encodeURIComponent(machineId)}/ssh${pathSuffix}`,
                headers: {
                    Authorization: `Bearer ${opts.token}`,
                    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                },
                data: body,
                timeout: method === 'POST' ? 28_000 : 15_000,
            });
            return res.data;
        },
    };
}

export async function runGetQuotaStatus(
    port: YulorToolPort,
    args: { include_usage_hours?: number; force_refresh?: boolean },
): Promise<YulorToolResponse> {
    try {
        const hours = args.include_usage_hours ?? 24;
        const now = Date.now();

        let providerQuota: unknown = await port.readLocalQuota(args.force_refresh === true);
        let quotaSource = providerQuota ? 'local-daemon-source' : 'none';
        if (!providerQuota) {
            const cached = await port.kv.get(QUOTA_KV_KEY).catch(() => null);
            if (cached?.value) {
                try {
                    providerQuota = JSON.parse(cached.value);
                    quotaSource = 'kv-snapshot';
                } catch { /* ignore malformed */ }
            }
        }

        const [poeBalance, usage] = await Promise.all([
            port.readPoeBalance(),
            port.queryUsage({
                startTime: Math.floor((now - hours * 3600_000) / 1000),
                endTime: Math.floor(now / 1000),
                groupBy: hours <= 48 ? 'hour' : 'day',
            }).catch((error) => ({ error: extractHttpError(error, 'usage query failed') })),
        ]);

        return {
            isError: false,
            text: compactJson({
                capturedAt: new Date(now).toISOString(),
                quotaSource,
                providerQuota,
                poeBalance,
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
        const [machines, directory] = await Promise.all([
            port.fetchMachines(),
            port.listDirectorySessions(),
        ]);

        const sessionsByMachine = new Map<string, Array<{ sessionId: string; engine: string; title: string; path?: string }>>();
        for (const entry of directory) {
            const key = entry.descriptor.machine || 'unknown';
            const list = sessionsByMachine.get(key) ?? [];
            list.push({
                sessionId: entry.sessionId,
                engine: entry.descriptor.engine,
                title: entry.descriptor.title,
                ...(entry.descriptor.path ? { path: entry.descriptor.path } : {}),
            });
            sessionsByMachine.set(key, list);
        }

        const selfMachineId = port.machineId();
        const selfHost = os.hostname();
        const filtered = includeOffline ? machines : machines.filter(m => m.active);

        return {
            isError: false,
            text: compactJson({
                currentMachine: { id: selfMachineId, hostname: selfHost },
                machines: filtered.map(m => ({
                    id: m.id,
                    ...(m.name ? { name: m.name } : {}),
                    ...(m.platform ? { platform: m.platform } : {}),
                    isCurrentMachine: m.id === selfMachineId,
                    ...(m.id === selfMachineId ? { hostname: selfHost } : {}),
                    active: m.active,
                    lastActiveAt: m.activeAt ? new Date(m.activeAt).toISOString() : null,
                    ...(m.agentVersion ? { agentVersion: m.agentVersion } : {}),
                })),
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
        const [directory, usage, routinesData] = await Promise.all([
            port.listDirectorySessions(),
            port.queryUsage({
                startTime: Math.floor((now - hours * 3600_000) / 1000),
                endTime: Math.floor(now / 1000),
                groupBy: hours <= 48 ? 'hour' : 'day',
            }).catch((error) => ({ error: extractHttpError(error, 'usage query failed') })),
            readRoutinesFromKv(port.kv).catch(() => ({ routines: [] as ScheduledRoutine[], version: -1 })),
        ]);

        const persistedCount = Object.keys(readPersistedSessions()).length;

        return {
            isError: false,
            text: compactJson({
                generatedAt: new Date(now).toISOString(),
                windowHours: hours,
                currentSession: { id: port.sessionId, title: port.sessionTitle() },
                activeSessions: directory.map(e => ({
                    sessionId: e.sessionId,
                    machine: e.descriptor.machine,
                    engine: e.descriptor.engine,
                    title: e.descriptor.title,
                    path: e.descriptor.path ?? null,
                    updatedAt: e.updatedAt,
                })),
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

export async function runManageRoutines(
    port: YulorToolPort,
    args: {
        action: 'list' | 'upsert' | 'toggle' | 'delete' | 'run_now';
        id?: string;
        title?: string;
        session_id?: string;
        prompt?: string;
        schedule_kind?: 'interval' | 'daily' | 'weekdays';
        interval_minutes?: number;
        time_of_day?: string;
        enabled?: boolean;
    },
): Promise<YulorToolResponse> {
    try {
        if (args.action === 'list') {
            const { routines, version } = await readRoutinesFromKv(port.kv);
            return { isError: false, text: compactJson({ version, count: routines.length, routines }) };
        }

        if (args.action === 'upsert') {
            const now = Date.now();
            const out = await mutateRoutinesWithCas(port.kv, (current) => {
                const existing = args.id ? current.find(r => r.id === args.id) : undefined;
                if (existing) {
                    const updated: ScheduledRoutine = {
                        ...existing,
                        title: args.title?.trim() || existing.title,
                        sessionId: args.session_id?.trim() || existing.sessionId,
                        prompt: args.prompt?.trim() || existing.prompt,
                        scheduleKind: args.schedule_kind ?? existing.scheduleKind,
                        intervalMinutes: args.interval_minutes ?? existing.intervalMinutes,
                        timeOfDay: args.time_of_day ?? existing.timeOfDay,
                        enabled: args.enabled ?? existing.enabled,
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
                const created: ScheduledRoutine = {
                    id: args.id?.trim() || `rt_${now}_${Math.random().toString(36).slice(2, 7)}`,
                    title: args.title.trim(),
                    sessionId: args.session_id?.trim() || port.sessionId,
                    prompt: args.prompt.trim(),
                    scheduleKind: args.schedule_kind ?? 'daily',
                    intervalMinutes: args.interval_minutes ?? 60,
                    timeOfDay: args.time_of_day ?? '09:00',
                    enabled: args.enabled ?? true,
                    lastRunAt: null,
                    lastBucket: null,
                    lastStatus: null,
                    lastError: null,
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
                const updated: ScheduledRoutine = { ...existing, enabled: nextEnabled };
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
            port.listDirectorySessions().catch(() => [] as DirectoryEntry[]),
            port.fetchMachines().catch(() => []),
        ]);
        const persisted = readPersistedSessions();
        const items = rawEntries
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
                    updatedAt: safeUpdated,
                };
            })
            .filter((item) => item.updatedAt >= cutoffMs)
            .sort((a, b) => b.updatedAt - a.updatedAt);

        const markdownLines = [
            `# Work Reflection Summary (${range === 'all' ? 'All' : `Last ${range}d`})`,
            `- Online machines: ${machines.filter((m) => m.active).length} / ${machines.length}`,
            `- Sessions included: ${items.length}`,
            '',
            ...items.slice(0, 40).map((s) => `- **${s.title}** (\`${s.sessionId}\`${s.engine ? ` · ${s.engine}` : ''})`),
        ];

        return {
            isError: false,
            text: compactJson({
                rangeDays: range,
                totalSessions: items.length,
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
    args: { query?: string; machine_id?: string; limit?: number },
): Promise<YulorToolResponse> {
    try {
        const q = (args.query ?? '').trim().toLowerCase();
        const limit = Math.min(100, Math.max(1, args.limit ?? 25));
        const rawEntries = await port.listDirectorySessions();
        const matched = rawEntries
            .filter((entry) => {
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
        action: 'enable' | 'disable' | 'configure' | 'create_custom' | 'update_custom' | 'delete_custom';
        item_id?: string;
        config?: Record<string, string>;
        secrets?: Record<string, string>;
        payload?: Record<string, unknown>;
    },
): Promise<YulorToolResponse> {
    try {
        switch (args.action) {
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
                        note: 'Changes apply automatically to new sessions; refresh an existing session to load updated MCPs/Skills/Workflows/Pinned Contexts.',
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
                return { isError: false, text: compactJson(res) };
            }
            case 'update_custom': {
                if (!args.item_id || !args.payload) return { isError: true, text: 'update_custom requires item_id and payload.' };
                const res = await port.marketplaceRequest(
                    'PATCH',
                    `/v1/lmc/marketplace/custom/${encodeURIComponent(args.item_id)}`,
                    args.payload,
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
            'if (-not (Get-Service sshd -ErrorAction SilentlyContinue)) {',
            '  Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0',
            '}',
            'Start-Service sshd',
            'Set-Service -Name sshd -StartupType Automatic',
            "if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {",
            "  New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null",
            '}',
            '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
            '$keyFile = if ($isAdmin) { "$env:ProgramData\\ssh\\administrators_authorized_keys" } else { "$env:USERPROFILE\\.ssh\\authorized_keys" }',
            'New-Item -ItemType Directory -Force -Path (Split-Path $keyFile) | Out-Null',
            'if (-not (Test-Path $keyFile) -or -not ((Get-Content $keyFile -Raw -ErrorAction SilentlyContinue) -like "*$pubKey*")) {',
            '  Add-Content -Path $keyFile -Value $pubKey -Encoding ascii',
            '}',
            'if ($isAdmin) {',
            '  icacls.exe $keyFile /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F" | Out-Null',
            '}',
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
        action: 'status' | 'get_setup_command' | 'test_and_save' | 'remove';
        machine_id?: string;
        os?: 'windows' | 'macos' | 'linux';
        alias?: string;
        host?: string;
        port?: number;
        username?: string;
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
                    }),
                };
            }
            case 'get_setup_command': {
                const targetOs = args.os ?? 'windows';
                const status = await port.lanSshRequest('GET', machineId) as Record<string, any>;
                const publicKey = typeof status?.publicKey === 'string' ? status.publicKey : '';
                const command = buildLanSshSetupScript(publicKey, targetOs);
                if (!command) {
                    return { isError: true, text: 'Host did not return a valid SSH public key.' };
                }
                const devices = Array.isArray(status?.devices) ? status.devices : [];
                const instructions = targetOs === 'windows'
                    ? 'Ask the user to open PowerShell as Administrator on their Windows computer, paste and run this command, then reply with the printed Username and LAN IP so you can call manage_lan_ssh(action="test_and_save").'
                    : targetOs === 'macos'
                        ? 'Ask the user to enable System Settings -> General -> Sharing -> Remote Login on their Mac, run this command in Terminal, and reply with the printed Username and LAN IP so you can call manage_lan_ssh(action="test_and_save").'
                        : 'Ask the user to ensure openssh-server is running on their Linux computer, run this command in Terminal, and reply with the printed Username and LAN IP so you can call manage_lan_ssh(action="test_and_save").';
                return {
                    isError: false,
                    text: compactJson({
                        machineId,
                        os: targetOs,
                        fingerprint: status?.fingerprint ?? '',
                        existingDevicesCount: devices.length,
                        suggestedNextAlias: suggestNextLanSshAlias(devices),
                        instructions,
                        command,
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
                const sshHint = typeof result?.sshConfigPath === 'string' && result.sshConfigPath
                    ? `Passwordless SSH verified and saved to your Yulor LAN SSH profile. Connect via \`ssh -F "${result.sshConfigPath}" ${args.alias}\`.`
                    : `Passwordless SSH verified and saved to your Yulor LAN SSH profile (alias \`${args.alias}\`).`;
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
            default:
                return { isError: true, text: `Unsupported manage_lan_ssh action: ${String(args.action)}` };
        }
    } catch (error) {
        return { isError: true, text: `manage_lan_ssh failed: ${extractHttpError(error, 'Unknown error')}` };
    }
}
