import { stripInlineComposerPrediction } from 'lmc-wire';
import type { Message } from '@/sync/typesMessage';
import type { Metadata } from '@/sync/storageTypes';

export type ContextHealthLevel = 'healthy' | 'warn' | 'critical';
export type ContextHealthReason = 'capacity' | 'latency';

export interface ContextHealthEvaluation {
    level: ContextHealthLevel;
    reason: ContextHealthReason | null;
    percent: number;
    contextSize: number;
    contextWindow: number;
}

export const CONTEXT_WARN_PERCENT = 75;
export const CONTEXT_CRITICAL_PERCENT = 85;
/**
 * For large-window models (e.g. 1M context), waiting until 75% (750k tokens) lets sessions silently
 * sit at 200k-400k tokens with severe prefill latency. Warn at 180k and mark critical at 350k so
 * users get a timely prompt to compact or lower reasoning effort while keeping default effort unchanged.
 */
export const CONTEXT_LARGE_WINDOW_MIN = 400_000;
export const CONTEXT_SLOW_WARN_TOKENS = 180_000;
export const CONTEXT_SLOW_CRITICAL_TOKENS = 350_000;
const FALLBACK_CONTEXT_WINDOW = 200_000;

export function evaluateContextHealth(
    contextSize?: number | null,
    contextWindow?: number | null,
): ContextHealthEvaluation | null {
    if (typeof contextSize !== 'number' || !Number.isFinite(contextSize) || contextSize <= 0) {
        return null;
    }
    const resolvedWindow = typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0
        ? contextWindow
        : (contextSize >= FALLBACK_CONTEXT_WINDOW * 0.75 ? FALLBACK_CONTEXT_WINDOW : null);
    if (!resolvedWindow) return null;

    const percent = Math.min(100, Math.round((contextSize / resolvedWindow) * 100));
    const capacityLevel: ContextHealthLevel = percent >= CONTEXT_CRITICAL_PERCENT
        ? 'critical'
        : percent >= CONTEXT_WARN_PERCENT
            ? 'warn'
            : 'healthy';
    const largeWindow = resolvedWindow >= CONTEXT_LARGE_WINDOW_MIN;
    const latencyLevel: ContextHealthLevel = !largeWindow
        ? 'healthy'
        : contextSize >= CONTEXT_SLOW_CRITICAL_TOKENS
            ? 'critical'
            : contextSize >= CONTEXT_SLOW_WARN_TOKENS
                ? 'warn'
                : 'healthy';

    const rank: Record<ContextHealthLevel, number> = { healthy: 0, warn: 1, critical: 2 };
    const level: ContextHealthLevel = rank[capacityLevel] >= rank[latencyLevel] ? capacityLevel : latencyLevel;
    const reason: ContextHealthReason | null = level === 'healthy'
        ? null
        : (rank[capacityLevel] >= rank[latencyLevel] ? 'capacity' : 'latency');

    return {
        level,
        reason,
        percent,
        contextSize,
        contextWindow: resolvedWindow,
    };
}

export function normalizeChronologicalMessages(messages: readonly Message[]): Message[] {
    if (messages.length <= 1) return [...messages];
    const first = messages[0].createdAt;
    const last = messages[messages.length - 1].createdAt;
    return first > last ? [...messages].reverse() : [...messages];
}

export function buildHandoffSummaryPrompt(
    sessionTitle: string,
    messages: readonly Message[],
    maxChars = 4200,
): string {
    const ordered = normalizeChronologicalMessages(messages);
    const turns: string[] = [];
    for (const msg of ordered) {
        if (msg.kind === 'user-text') {
            const text = (msg.displayText || msg.text || '').trim();
            if (!text) continue;
            turns.push(`**用户**：${text.slice(0, 600)}`);
        } else if (msg.kind === 'agent-text' && !msg.isThinking) {
            const text = stripInlineComposerPrediction(msg.text || '').trim();
            if (!text) continue;
            turns.push(`**助手**：${text.slice(0, 800)}`);
        }
    }

    const recent: string[] = [];
    let used = 0;
    for (let i = turns.length - 1; i >= 0; i--) {
        const chunk = turns[i];
        if (used + chunk.length > maxChars && recent.length > 0) break;
        recent.unshift(chunk);
        used += chunk.length + 2;
    }

    const header = `这是从会话「${sessionTitle || '未命名会话'}」承接过来的上下文摘要（原会话上下文已接近上限）。请先确认当前目标与最新进展，再继续下一步工作：\n`;
    if (recent.length === 0) {
        return `${header}\n（原会话暂无可提取的文本记录，请说明接下来的目标。）`;
    }
    return `${header}\n${recent.join('\n\n')}`;
}

export type ContextAnatomySegmentKey = 'cached' | 'conversation' | 'tools' | 'other' | 'headroom';

export interface ContextAnatomySegment {
    key: ContextAnatomySegmentKey;
    tokens: number;
    /** Fraction of the whole bar (0..1). */
    share: number;
    /** Reported by the engine, estimated from the transcript, or the arithmetic remainder. */
    source: 'reported' | 'estimated' | 'remainder';
}

/** Null means the session does not report that inventory, which is not the same as zero. */
export interface ContextInventory {
    pinnedContexts: number | null;
    pinnedContextTokens: number | null;
    skills: number | null;
    workflows: number | null;
    mcpServers: number | null;
    mcpTools: number | null;
}

export interface ContextAnatomy {
    contextSize: number;
    contextWindow: number;
    segments: ContextAnatomySegment[];
    inventory: ContextInventory;
}

const WIDE_CHAR_RE = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/g;

/** Rough tokenizer-free estimate: one token per CJK character, four other characters per token. */
function estimateTokens(text: string): number {
    if (!text) return 0;
    const wide = text.match(WIDE_CHAR_RE)?.length ?? 0;
    return Math.ceil(wide + (text.length - wide) / 4);
}

function serialize(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    try {
        return JSON.stringify(value) ?? '';
    } catch {
        return '';
    }
}

/**
 * Estimates transcript content in the uncached tail, newest first, never
 * exceeding `budget`. Stops at a compaction: older messages left the context.
 */
function attributeTranscript(messages: readonly Message[], budget: number) {
    let conversation = 0;
    let tools = 0;
    const ordered = normalizeChronologicalMessages(messages);
    for (let i = ordered.length - 1; i >= 0 && conversation + tools < budget; i--) {
        const message = ordered[i];
        const room = budget - conversation - tools;
        if (message.kind === 'agent-event') {
            if (message.event.type === 'message' && message.event.message === 'Compaction completed') break;
        } else if (message.kind === 'tool-call') {
            // Nested sub-agent messages never enter this context; only the call and its result do.
            const size = estimateTokens(serialize(message.tool.input)) + estimateTokens(serialize(message.tool.result));
            tools += Math.min(room, size);
        } else if (message.kind === 'user-text') {
            conversation += Math.min(room, estimateTokens(message.text));
        } else if (!message.isThinking) {
            conversation += Math.min(room, estimateTokens(message.text));
        }
    }
    return { conversation, tools };
}

function readInventory(metadata: Metadata | null | undefined): ContextInventory {
    const summary = metadata?.marketplaceSummary;
    const contexts = summary?.activeContexts;
    const estimated = contexts?.filter((c) => typeof c.estimatedTokens === 'number') ?? [];
    return {
        pinnedContexts: contexts ? contexts.length : summary?.contextCount ?? null,
        pinnedContextTokens: estimated.length
            ? estimated.reduce((sum, c) => sum + (c.estimatedTokens ?? 0), 0)
            : summary?.contextEstimatedTokens ?? null,
        skills: summary?.activeSkills ? summary.activeSkills.length : metadata?.skills?.length ?? null,
        workflows: summary?.activeWorkflows ? summary.activeWorkflows.length : null,
        mcpServers: metadata?.mcpServers ? metadata.mcpServers.length : summary?.activeMcps?.length ?? null,
        mcpTools: metadata?.tools ? metadata.tools.filter((name) => name.startsWith('mcp__')).length : null,
    };
}

const tokenCount = (value: unknown): number => (
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
);

/**
 * Splits the engine-reported context size into evidence-based segments. The
 * used segments always add up to `contextSize`: the cached prefix is what the
 * engine read from cache, the rest is attributed to transcript content where it
 * can be estimated, and the remainder is left unattributed rather than guessed.
 */
export function analyzeContextAnatomy(input: {
    contextSize: number;
    contextWindow: number;
    cacheRead?: number;
    messages: readonly Message[];
    metadata?: Metadata | null;
}): ContextAnatomy | null {
    const contextSize = tokenCount(input.contextSize);
    const contextWindow = tokenCount(input.contextWindow);
    if (!contextSize || !contextWindow) return null;

    const cached = Math.min(contextSize, tokenCount(input.cacheRead));
    const uncached = contextSize - cached;
    const { conversation, tools } = attributeTranscript(input.messages, uncached);
    const total = Math.max(contextWindow, contextSize);
    const segment = (
        key: ContextAnatomySegmentKey,
        tokens: number,
        source: ContextAnatomySegment['source'],
    ): ContextAnatomySegment => ({ key, tokens, source, share: tokens / total });

    return {
        contextSize,
        contextWindow,
        segments: [
            segment('cached', cached, 'reported'),
            segment('conversation', conversation, 'estimated'),
            segment('tools', tools, 'estimated'),
            segment('other', uncached - conversation - tools, 'remainder'),
            segment('headroom', Math.max(0, contextWindow - contextSize), 'remainder'),
        ],
        inventory: readInventory(input.metadata),
    };
}
