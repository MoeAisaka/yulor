import { stripInlineComposerPrediction } from 'lmc-wire';
import type { Message } from '@/sync/typesMessage';
import { normalizeChronologicalMessages } from './contextHealth';

export interface BranchPromptResult {
    prompt: string;
    includedTurns: number;
    truncated: boolean;
}

/**
 * Slices a conversation up to (and including) `targetMessageId` and packs the
 * transcript snapshot into a clean seed prompt for a branched session.
 */
export function buildBranchContextPrompt(
    sessionTitle: string,
    messages: readonly Message[],
    targetMessageId: string,
    maxChars = 6000,
): BranchPromptResult {
    const ordered = normalizeChronologicalMessages(messages);
    const targetIdx = ordered.findIndex((m) => m.id === targetMessageId);
    const slice = targetIdx >= 0 ? ordered.slice(0, targetIdx + 1) : ordered;

    const entries: string[] = [];
    for (const msg of slice) {
        if (msg.kind === 'user-text') {
            const text = (msg.displayText || msg.text || '').trim();
            if (text) entries.push(`### 用户\n${text.slice(0, 1200)}`);
        } else if (msg.kind === 'agent-text' && !msg.isThinking) {
            const text = stripInlineComposerPrediction(msg.text || '').trim();
            if (text) entries.push(`### 助手\n${text.slice(0, 1600)}`);
        }
    }

    const kept: string[] = [];
    let used = 0;
    let truncated = false;
    for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (used + entry.length > maxChars && kept.length > 0) {
            truncated = true;
            break;
        }
        kept.unshift(entry);
        used += entry.length + 2;
    }

    const prefix = [
        `以下上下文从会话「${sessionTitle || '未命名会话'}」的历史节点分叉而来（共保留 ${kept.length} 条对话${truncated ? '，更早内容已省略' : ''}）。`,
        '请以最后一条回复作为当前状态继续讨论，我将在下方补充新的方向或要求：',
        '',
        '---',
        '',
    ].join('\n');

    return {
        prompt: `${prefix}${kept.join('\n\n')}\n\n---\n\n`,
        includedTurns: kept.length,
        truncated,
    };
}
