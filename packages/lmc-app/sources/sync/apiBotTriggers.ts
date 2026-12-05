import { accountRequest } from './apiAccounts';

export type BotTriggerProvider = 'dingtalk' | 'yunxiao' | 'github' | 'generic';
export type BotTriggerAgent = 'claude' | 'codex' | 'agy';

export interface SanitizedBotTrigger {
    id: string;
    name: string;
    provider: BotTriggerProvider;
    enabled: boolean;
    secretPreview: string;
    webhookUrl: string;
    machineId: string;
    directory: string;
    agent: BotTriggerAgent;
    model?: string;
    effort?: string;
    useWorktree: boolean;
    promptTemplate: string;
    createdAt: number;
    updatedAt: number;
    lastTriggeredAt: number | null;
    triggerCount: number;
}

export interface BotTriggerExecutionReceipt {
    id: string;
    triggerId: string;
    triggerName: string;
    provider: BotTriggerProvider;
    status: 'dispatched' | 'dry_run' | 'failed';
    event: string;
    sender: string;
    title: string;
    sessionId?: string;
    error?: string;
    createdAt: number;
}

export interface BotTriggersListResponse {
    triggers: SanitizedBotTrigger[];
    receipts: BotTriggerExecutionReceipt[];
    defaultPromptTemplate: string;
}

export async function fetchBotTriggers(): Promise<BotTriggersListResponse> {
    return await accountRequest<BotTriggersListResponse>('/v1/lmc/bot-triggers', { method: 'GET' });
}

export async function createBotTrigger(input: {
    name: string;
    provider: BotTriggerProvider;
    machineId: string;
    directory: string;
    agent: BotTriggerAgent;
    useWorktree: boolean;
    promptTemplate?: string;
    secret?: string;
}): Promise<{ trigger: SanitizedBotTrigger; secret: string }> {
    return await accountRequest<{ trigger: SanitizedBotTrigger; secret: string }>('/v1/lmc/bot-triggers', {
        method: 'POST',
        body: JSON.stringify(input),
    });
}

export async function updateBotTrigger(
    id: string,
    patch: {
        name?: string;
        enabled?: boolean;
        rotateSecret?: boolean;
        machineId?: string;
        directory?: string;
        agent?: BotTriggerAgent;
        useWorktree?: boolean;
        promptTemplate?: string;
    },
): Promise<{ trigger: SanitizedBotTrigger; secret?: string }> {
    return await accountRequest<{ trigger: SanitizedBotTrigger; secret?: string }>(`/v1/lmc/bot-triggers/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
    });
}

export async function deleteBotTrigger(id: string): Promise<{ ok: boolean }> {
    return await accountRequest<{ ok: boolean }>(`/v1/lmc/bot-triggers/${encodeURIComponent(id)}`, {
        method: 'DELETE',
    });
}

export async function testBotTrigger(
    id: string,
    opts: { dryRun?: boolean; title?: string; message?: string } = { dryRun: true },
): Promise<{ ok: boolean; dryRun: boolean; renderedPrompt: string; receipt: BotTriggerExecutionReceipt }> {
    return await accountRequest(`/v1/lmc/bot-triggers/${encodeURIComponent(id)}/test`, {
        method: 'POST',
        body: JSON.stringify(opts),
    });
}
