/** What one execution worker under a lead specialist is called and what it is doing, read from this device where possible. */
import { parseDutyPrefix, stripDutyPrefix } from '@/components/lmc/collaborationDuty';
import type { SessionCollaborationChildWorker } from '@/sync/apiSessionCollaboration';
import { isSessionArchived } from '@/sync/sessionArchive';
import { resolveSessionState } from '@/sync/sessionState';
import type { Session } from '@/sync/storageTypes';
import type { CollaborationTone } from './sessionCollaboration';

export type ChildWorkerState = 'attention' | 'thinking' | 'active' | 'ended';
export type ChildWorkerEngine = 'claude' | 'codex' | 'agy';

export interface ChildWorkerView {
    duty: string | null;
    /** Null when this device holds no readable title; the caller names it by number instead. */
    title: string | null;
    engine: ChildWorkerEngine | null;
    state: ChildWorkerState;
}

export const CHILD_WORKER_ENGINE_NAMES: Record<ChildWorkerEngine, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' };

export const childWorkerTone = (state: ChildWorkerState): CollaborationTone =>
    (state === 'attention' ? 'warning' : state === 'thinking' ? 'accent' : state === 'active' ? 'success' : 'neutral');

const engineOf = (flavor: string | null | undefined): ChildWorkerEngine | null =>
    (flavor === 'claude' || flavor === 'codex' || flavor === 'agy' ? flavor : flavor === 'antigravity' ? 'agy' : null);

/**
 * `session` and `lead` are the decrypted sessions on this device. Pass null for one that is missing or
 * locked: only what the server already says about the worker is used then, so no locked title leaks. A lead
 * keeps the title and duty of its workers too, so a locked worker must come without its lead.
 */
export function describeChildWorker(child: SessionCollaborationChildWorker, session: Session | null, lead: Session | null): ChildWorkerView {
    const orchestration = lead?.metadata?.orchestration;
    const binding = orchestration?.role === 'hub' ? orchestration.workers.find((worker) => worker.sessionId === child.sessionId) : undefined;
    const meta = session?.metadata;
    const name = [session?.customName, meta?.customName, meta?.summary?.text, meta?.name, binding?.title].map((value) => value?.trim()).find(Boolean) ?? '';
    return {
        duty: binding?.duty?.trim() || parseDutyPrefix(name)?.trim() || null,
        title: stripDutyPrefix(name) || null,
        engine: engineOf(meta?.flavor) ?? binding?.agent ?? null,
        state: stateOf(child, session),
    };
}

function stateOf(child: SessionCollaborationChildWorker, session: Session | null): ChildWorkerState {
    if (!session) return child.active ? 'active' : 'ended';
    if (isSessionArchived(session) || !session.active) return 'ended';
    const state = resolveSessionState({ agentState: session.agentState, thinking: session.thinking, isOnline: session.presence === 'online' });
    return state === 'permission_required' || state === 'input_required' ? 'attention' : state === 'thinking' ? 'thinking' : 'active';
}
