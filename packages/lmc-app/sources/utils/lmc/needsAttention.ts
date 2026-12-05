import type { BoardEntry, Machine, Session } from '@/sync/storageTypes';
import { resolveSessionState } from '@/sync/sessionState';
import { listArchiveRule } from '@/sync/sessionArchive';
import { describeLmcSessionStatus } from '@/utils/lmc/sessionStatusLine';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { getSessionName } from '@/utils/sessionUtils';
import { getSessionActivityAt } from '@/utils/sessionActivity';

export type NeedsAttentionKind = 'permission' | 'browser' | 'input' | 'task_review' | 'done';

export interface NeedsAttentionItem {
    sessionId: string;
    kind: NeedsAttentionKind;
    priority: number;
    urgent: boolean;
    title: string;
    machineName: string;
    reasonText: string;
    timestamp: number;
    trailing: string;
}

export interface NeedsAttentionSummary {
    items: NeedsAttentionItem[];
    urgentCount: number;
    doneCount: number;
}

const PRIORITY: Record<NeedsAttentionKind, number> = {
    permission: 1,
    browser: 1,
    input: 2,
    task_review: 3,
    done: 4,
};

function isBoardEntryNeedingAttention(entry: Pick<BoardEntry, 'state'>): boolean {
    return entry.state === 'blocked' || entry.state === 'failed' || entry.state === 'rejected';
}

function describeBoardAttention(session: Session): string | null {
    const board = session.metadata?.orchestration?.role === 'hub'
        ? session.metadata.orchestration.board
        : undefined;
    if (!board || !board.some(isBoardEntryNeedingAttention)) return null;
    const blockedCount = board.filter(isBoardEntryNeedingAttention).length;
    return blockedCount === 1 ? '节点任务异常待处理' : `${blockedCount} 项节点任务待处理`;
}

/**
 * Aggregates every non-archived, non-locked session across all machines that
 * currently needs human action: pending permissions, remote browser sign-in
 * handoffs, pending user questions, hub worker reports needing review, and
 * unread finished turns.
 */
export function collectNeedsAttentionItems(input: {
    sessions: readonly Session[];
    machines: readonly Machine[];
    unreadSessionIds: ReadonlySet<string>;
    lockedSessionIds?: ReadonlySet<string> | readonly string[];
    now?: number;
}): NeedsAttentionSummary {
    const now = input.now ?? Date.now();
    const isArchived = listArchiveRule(input.machines as Machine[]);
    const lockedSet = input.lockedSessionIds instanceof Set
        ? input.lockedSessionIds
        : new Set(input.lockedSessionIds ?? []);
    const machineById = new Map<string, Machine>();
    for (const m of input.machines) {
        machineById.set(m.id, m);
    }

    const items: NeedsAttentionItem[] = [];

    for (const session of input.sessions) {
        if (!session || lockedSet.has(session.id)) continue;
        if (isArchived(session)) continue;

        const isOnline = session.presence === 'online';
        const state = resolveSessionState({
            agentState: session.agentState,
            thinking: session.thinking,
            isOnline,
        });
        const statusLine = describeLmcSessionStatus(session, now);
        const unread = input.unreadSessionIds.has(session.id);
        const rowTone = statusLine.tone === 'idle' && unread ? 'done' : statusLine.tone;
        const browserWaiting = session.metadata?.activeBrowserHandoff?.status === 'awaiting_handoff';
        const boardAttentionText = describeBoardAttention(session);

        let kind: NeedsAttentionKind | null = null;
        let reasonText = statusLine.text;

        if (state === 'permission_required') {
            kind = 'permission';
            reasonText = statusLine.text;
        } else if (browserWaiting) {
            kind = 'browser';
            const reason = session.metadata?.activeBrowserHandoff?.reason?.trim();
            reasonText = reason || '隔离浏览器等待扫码或登录';
        } else if (state === 'input_required') {
            kind = 'input';
            reasonText = statusLine.text;
        } else if (boardAttentionText) {
            kind = 'task_review';
            reasonText = boardAttentionText;
        } else if (rowTone === 'done') {
            kind = 'done';
            reasonText = statusLine.text;
        }

        if (!kind) continue;

        const machineId = session.metadata?.machineId;
        const machine = machineId ? machineById.get(machineId) : undefined;
        const machineName = machineDisplayName(machine, session.metadata?.host?.trim() || '');

        items.push({
            sessionId: session.id,
            kind,
            priority: PRIORITY[kind],
            urgent: kind !== 'done',
            title: getSessionName(session),
            machineName,
            reasonText,
            timestamp: getSessionActivityAt(session),
            trailing: statusLine.trailing,
        });
    }

    items.sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        return b.timestamp - a.timestamp;
    });

    const urgentCount = items.reduce((acc, item) => acc + (item.urgent ? 1 : 0), 0);
    return {
        items,
        urgentCount,
        doneCount: items.length - urgentCount,
    };
}
