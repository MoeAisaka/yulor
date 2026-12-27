import {
    COMPOSER_PREDICTION_PROMPT_HEADER,
    composerPredictionDisabledNotice,
    composerPredictionTurnReminder,
    type EngineModelCatalog,
} from 'lmc-wire';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { normalizeRemotePermissionMode } from '@/claude/utils/permissionMode';
import type { PermissionMode } from '@/api/types';
import { resolveAgySelection } from './modelSelection';

export type AgyTurnMode = {
    model: string;
    effort?: string;
    permissionMode: PermissionMode;
    appendSystemPrompt?: string;
};

/** Keep the settings at send time, even when a later prompt changes them. */
export function resolveAgyTurnMode(
    meta: { model?: string | null; effort?: string | null; permissionMode?: string; appendSystemPrompt?: string | null } | undefined,
    current: AgyTurnMode,
    catalog?: EngineModelCatalog,
): AgyTurnMode {
    const selection = meta && ('model' in meta || 'effort' in meta)
        ? resolveAgySelection('model' in meta ? meta.model : current.model,
            'effort' in meta ? meta.effort : 'model' in meta ? undefined : current.effort, catalog)
        : { model: current.model, effort: current.effort };
    let appendSystemPrompt = current.appendSystemPrompt;
    if (meta && 'appendSystemPrompt' in meta) {
        const trimmed = typeof meta.appendSystemPrompt === 'string' ? meta.appendSystemPrompt.trim() : '';
        appendSystemPrompt = trimmed || undefined;
    }
    return {
        ...selection,
        permissionMode: normalizeRemotePermissionMode(meta?.permissionMode) ?? current.permissionMode,
        ...(appendSystemPrompt !== undefined ? { appendSystemPrompt } : {}),
    };
}

export function createAgyTurnQueue() {
    return new MessageQueue2<AgyTurnMode>(mode => JSON.stringify([mode.model, mode.effort, mode.permissionMode, mode.appendSystemPrompt ?? '']));
}

/**
 * Cache-safe per-session tracker for client `meta.appendSystemPrompt` blocks in Antigravity:
 * - Injects the full `appendSystemPrompt` once per distinct value (committing only after delivery).
 * - On subsequent eligible human turns with inline prediction still enabled, emits only a compact
 *   single-line reminder inside the new turn's system header so context compaction and long threads
 *   never lose the rule while leaving earlier prefix caches untouched.
 * - Emits a concise disable override once if the user switches off predictions mid-session.
 */
export function createAgyAppendSystemPromptTracker() {
    let lastInjected: string | null = null;
    return {
        plan(input: { appendSystemPrompt?: string; eligible: boolean }): { block: string; nextState: string | null } | null {
            if (!input.eligible) return null;
            const next = input.appendSystemPrompt?.trim() || null;
            if (next === lastInjected) {
                if (next?.includes(COMPOSER_PREDICTION_PROMPT_HEADER)) {
                    return { block: composerPredictionTurnReminder(), nextState: lastInjected };
                }
                return null;
            }
            if (next) {
                const hadPrediction = Boolean(lastInjected?.includes(COMPOSER_PREDICTION_PROMPT_HEADER));
                const hasPrediction = next.includes(COMPOSER_PREDICTION_PROMPT_HEADER);
                const block = hadPrediction && !hasPrediction
                    ? `${next}\n\n${composerPredictionDisabledNotice()}`
                    : next;
                return { block, nextState: next };
            }
            if (lastInjected?.includes(COMPOSER_PREDICTION_PROMPT_HEADER)) {
                return { block: composerPredictionDisabledNotice(), nextState: null };
            }
            return null;
        },
        commit(nextState: string | null): void {
            lastInjected = nextState;
        },
        reset(): void {
            lastInjected = null;
        },
    };
}
