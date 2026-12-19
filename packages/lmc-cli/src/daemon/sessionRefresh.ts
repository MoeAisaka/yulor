import type { CodexContextLimits } from '@/codex/contextLimits';
import type { CodexServiceTier } from '@/codex/serviceTier';
import { assertCodexModelEffort } from '@/codex/modelEffort';
import type { TrackedSession } from './types';
import type { Metadata } from '@/api/types';
import { findOrphanedSessionPid, type RunningProcess } from './sessionSpawnGuard';
import { REFRESH_EXIT_TIMEOUT } from './lateRefreshRecovery';
/** Detached sessions survive daemon restarts; persisted records intentionally have pid 0. */
export async function canRefreshSession(session: TrackedSession | undefined, pid: number, listProcesses: () => Promise<RunningProcess[]>): Promise<boolean> {
    if (!Number.isSafeInteger(pid) || pid <= 0 || !session?.encryption || !['claude', 'codex', 'agy'].includes(session.happySessionMetadataFromLocalWebhook?.flavor ?? '')) return false;
    if (session.pid === pid) return true;
    // Only the restart placeholder may fall back to persisted identity. Never
    // override another tracked owner, and never trust the caller's pid alone.
    if (session.startedBy !== 'persisted' || session.pid !== 0 || session.happySessionMetadataFromLocalWebhook?.hostPid !== pid) return false;
    try {
        return await findOrphanedSessionPid(session, listProcesses) === pid;
    } catch {
        return false;
    }
}
/** The two engines a session can move between. */
export type SwitchableEngine = 'claude' | 'codex' | 'agy';

/**
 * `engine` turns a refresh into a switch: the same wait-for-idle-then-relaunch,
 * but coming back as the other engine on a new native thread. Absent, this is
 * the ordinary refresh that keeps the engine it has.
 */
export type SessionRefreshOptions = { receiveSeq?: number; model?: string; effort?: string; permissionMode?: string; fastMode?: boolean; codexContextLimits?: CodexContextLimits; codexServiceTier?: CodexServiceTier; engine?: SwitchableEngine; autoReload?: boolean; allowFreshWhenUnstarted?: boolean; expectedMcpRevision?: string; useLkgMcpSnapshot?: boolean };
/** Older Antigravity runners report their last executed model during refresh. */
export function preserveAgyRefreshSelection(options: SessionRefreshOptions, metadata: Metadata): SessionRefreshOptions {
    if (options.engine !== undefined || metadata.flavor !== 'agy') return options;
    return { ...options,
        ...(metadata.modelMode ? { model: metadata.modelMode } : {}),
        ...(metadata.effortLevel ? { effort: metadata.effortLevel } : {}),
        ...(metadata.permissionMode ? { permissionMode: metadata.permissionMode } : {}),
    };
}

/**
 * Reconcile same-engine refresh / resume launch options with the latest synced
 * session metadata across Claude, Codex, and Antigravity so a user's manual
 * model, thinking effort, permission mode, or fast mode pick is never reset
 * back to default during a CLI relaunch.
 */
export function preserveRefreshSelection(options: SessionRefreshOptions, metadata: Metadata): SessionRefreshOptions {
    if (options.engine !== undefined) return options;
    const flavor = metadata.flavor;
    if (flavor !== 'claude' && flavor !== 'codex' && flavor !== 'agy') return options;

    const next: SessionRefreshOptions = { ...options };

    if (metadata.modelMode === null) {
        delete next.model;
    } else if (typeof metadata.modelMode === 'string' && metadata.modelMode.trim()) {
        const pickedModel = metadata.modelMode.trim();
        if (pickedModel === 'default') delete next.model;
        else next.model = pickedModel;
    }

    if (metadata.effortLevel === null) {
        delete next.effort;
    } else if (typeof metadata.effortLevel === 'string' && metadata.effortLevel.trim()) {
        next.effort = metadata.effortLevel.trim();
    }

    if (typeof metadata.permissionMode === 'string' && metadata.permissionMode.trim()) {
        next.permissionMode = metadata.permissionMode.trim();
    }

    if (typeof metadata.fastMode === 'boolean') {
        next.fastMode = metadata.fastMode;
        if (flavor === 'codex') {
            next.codexServiceTier = metadata.fastMode ? 'fast' : 'default';
        }
    } else if (metadata.fastMode === null) {
        delete next.fastMode;
    }

    if (flavor === 'agy' && (!next.model || next.model === 'default')) {
        delete next.effort;
    }
    if (flavor === 'codex' && next.effort) {
        try {
            assertCodexModelEffort(next.model, next.effort);
        } catch {
            delete next.effort;
        }
    }
    return next;
}
/** The daemon never kills the old process; the session exits at its own idle boundary. */
export async function resumeAfterExit(pid: number, alive: (pid: number) => boolean, resume: () => Promise<void>, delay: () => Promise<void>, attempts = 120) {
    for (let i = 0; i < attempts; i++) {
        if (!alive(pid)) { await resume(); return; }
        await delay();
    }
    throw new Error(REFRESH_EXIT_TIMEOUT);
}
