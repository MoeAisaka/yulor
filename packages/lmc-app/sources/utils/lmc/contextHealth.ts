import type { Message } from '@/sync/typesMessage';

export type ContextHealthLevel = 'healthy' | 'warn' | 'critical';

export interface ContextHealthEvaluation {
    level: ContextHealthLevel;
    percent: number;
    contextSize: number;
    contextWindow: number;
}

export const CONTEXT_WARN_PERCENT = 75;
export const CONTEXT_CRITICAL_PERCENT = 85;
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
    const level: ContextHealthLevel = percent >= CONTEXT_CRITICAL_PERCENT
        ? 'critical'
        : percent >= CONTEXT_WARN_PERCENT
            ? 'warn'
            : 'healthy';

    return {
        level,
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
            const text = (msg.text || '').trim();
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
