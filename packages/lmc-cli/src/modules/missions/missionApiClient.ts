import {
    AutopilotMissionSchema,
    MissionHookRuleSchema,
    MissionPacingDecisionSchema,
    type AgentPersonaIcon,
    type AutopilotMission,
    type MissionEngine,
    type MissionHookRule,
    type MissionPacingDecision,
} from 'lmc-wire';
import { configuration } from '@/configuration';
import type { MissionControlPlaneClient } from './autopilotRunner';

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export class MissionApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly code?: string,
    ) {
        super(message);
        this.name = 'MissionApiError';
    }
}

export interface MissionApiClientOptions {
    token: string;
    serverUrl?: string;
    timeoutMs?: number;
    fetchFn?: typeof fetch;
}

async function readBoundedJson(res: Response): Promise<any> {
    if (!res.body) {
        const text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
            throw new MissionApiError('Mission API response exceeded 2 MiB limit', res.status, 'response_too_large');
        }
        return text ? JSON.parse(text) : {};
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_RESPONSE_BYTES) {
                throw new MissionApiError('Mission API response exceeded 2 MiB limit', res.status, 'response_too_large');
            }
            chunks.push(value);
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    return text ? JSON.parse(text) : {};
}

export class MissionApiClient {
    private readonly baseUrl: string;
    private readonly token: string;
    private readonly timeoutMs: number;
    private readonly fetchFn: typeof fetch;

    constructor(opts: MissionApiClientOptions) {
        this.baseUrl = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
        this.token = opts.token;
        this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        this.fetchFn = opts.fetchFn ?? fetch;
    }

    private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
        const res = await this.fetchFn(`${this.baseUrl}${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${this.token}`,
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            redirect: 'error',
            signal: AbortSignal.timeout(this.timeoutMs),
        });
        let data: any = null;
        try {
            data = await readBoundedJson(res);
        } catch (err) {
            if (err instanceof MissionApiError) throw err;
            data = null;
        }
        if (!res.ok) {
            const code = typeof data?.code === 'string' ? data.code : undefined;
            const msg = typeof data?.error === 'string' ? data.error : `Mission API HTTP ${res.status}`;
            throw new MissionApiError(msg, res.status, code);
        }
        return data as T;
    }

    async listMissions(): Promise<AutopilotMission[]> {
        const data = await this.request<{ missions?: unknown[] }>('GET', '/v1/lmc/missions');
        const list = Array.isArray(data?.missions) ? data.missions : [];
        const parsed: AutopilotMission[] = [];
        for (const item of list) {
            const res = AutopilotMissionSchema.safeParse(item);
            if (res.success) parsed.push(res.data);
        }
        return parsed;
    }

    async getMission(missionId: string): Promise<AutopilotMission> {
        const data = await this.request<{ mission: unknown }>('GET', `/v1/lmc/missions/${encodeURIComponent(missionId)}`);
        return AutopilotMissionSchema.parse(data.mission);
    }

    async getSessionMission(sessionId: string): Promise<AutopilotMission | null> {
        const data = await this.request<{ mission: unknown }>(
            'GET',
            `/v1/lmc/missions/by-session/${encodeURIComponent(sessionId)}`,
        );
        return data.mission ? AutopilotMissionSchema.parse(data.mission) : null;
    }

    async proposeSessionDraft(input: {
        title: string;
        goal: string;
        agentName?: string | null;
        agentRole?: string | null;
        agentIcon?: AgentPersonaIcon | null;
        autonomyLevel?: 'conservative' | 'balanced';
        engine?: MissionEngine;
        model?: string;
        machineId?: string;
        sessionId?: string;
        worktreePath?: string;
        repoPath?: string;
        branch?: string;
        budget?: {
            maxTurns?: number;
            maxTotalTokens?: number;
            maxActiveWallMinutes?: number;
        };
        requireCrossModelReview?: boolean;
    }): Promise<AutopilotMission> {
        const data = await this.request<{ mission: unknown }>('POST', '/v1/lmc/missions/session-draft', input);
        return AutopilotMissionSchema.parse(data.mission);
    }

    async listManagedHooks(): Promise<MissionHookRule[]> {
        const data = await this.request<{ hooks?: unknown[] }>('GET', '/v1/lmc/missions/hooks');
        const list = Array.isArray(data?.hooks) ? data.hooks : [];
        const parsed: MissionHookRule[] = [];
        for (const item of list) {
            const res = MissionHookRuleSchema.safeParse(item);
            if (res.success) parsed.push(res.data);
        }
        return parsed;
    }

    async wakeMission(missionId: string): Promise<AutopilotMission> {
        const data = await this.request<{ mission: unknown }>(
            'POST',
            `/v1/lmc/missions/${encodeURIComponent(missionId)}/wake`,
            { source: 'schedule' },
        );
        return AutopilotMissionSchema.parse(data.mission);
    }

    createForMission(missionId: string): MissionControlPlaneClient {
        const encoded = encodeURIComponent(missionId);
        return {
            acquireLease: async (input) => {
                const data = await this.request<{ mission: unknown; serverNowMs?: number }>(
                    'POST',
                    `/v1/lmc/missions/${encoded}/lease/acquire`,
                    input,
                );
                return {
                    mission: AutopilotMissionSchema.parse(data.mission),
                    serverNowMs: typeof data.serverNowMs === 'number' && Number.isFinite(data.serverNowMs)
                        ? data.serverNowMs
                        : Date.now(),
                };
            },
            renewLease: async (input) => {
                const data = await this.request<{ mission: unknown; serverNowMs?: number }>(
                    'POST',
                    `/v1/lmc/missions/${encoded}/lease/renew`,
                    input,
                );
                return {
                    mission: AutopilotMissionSchema.parse(data.mission),
                    serverNowMs: typeof data.serverNowMs === 'number' && Number.isFinite(data.serverNowMs)
                        ? data.serverNowMs
                        : Date.now(),
                };
            },
            parkForApproval: async (input) => {
                const data = await this.request<{ mission: unknown }>(
                    'POST',
                    `/v1/lmc/missions/${encoded}/park-approval`,
                    input,
                );
                return AutopilotMissionSchema.parse(data.mission);
            },
            beginExecutingGrant: async (input) => {
                const data = await this.request<{ mission: unknown }>(
                    'POST',
                    `/v1/lmc/missions/${encoded}/grant/begin`,
                    input,
                );
                return AutopilotMissionSchema.parse(data.mission);
            },
            completeExecutingGrant: async (input) => {
                const data = await this.request<{ mission: unknown }>(
                    'POST',
                    `/v1/lmc/missions/${encoded}/grant/complete`,
                    input,
                );
                return AutopilotMissionSchema.parse(data.mission);
            },
            syncProgress: async (input) => {
                const data = await this.request<{ mission: unknown }>(
                    'POST',
                    `/v1/lmc/missions/${encoded}/checkpoint-sync`,
                    input,
                );
                return AutopilotMissionSchema.parse(data.mission);
            },
            checkPacing: async (input) => {
                const data = await this.request<{ mission: unknown; pacingDecision: unknown; serverNowMs?: number }>(
                    'POST',
                    `/v1/lmc/missions/${encoded}/pacing-check`,
                    input,
                );
                return {
                    mission: AutopilotMissionSchema.parse(data.mission),
                    pacingDecision: MissionPacingDecisionSchema.parse(data.pacingDecision) as MissionPacingDecision,
                    serverNowMs: typeof data.serverNowMs === 'number' && Number.isFinite(data.serverNowMs)
                        ? data.serverNowMs
                        : Date.now(),
                };
            },
            transitionStatus: async (input) => {
                const data = await this.request<{ mission: unknown }>(
                    'POST',
                    `/v1/lmc/missions/${encoded}/transition`,
                    input,
                );
                return AutopilotMissionSchema.parse(data.mission);
            },
        };
    }
}
