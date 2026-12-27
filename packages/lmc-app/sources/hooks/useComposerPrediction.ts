import * as React from 'react';
import { getAccountRequestScopeKey } from '@/sync/apiAccounts';
import { predictComposerInputApi } from '@/sync/apiMarketplace';
import type { SessionState } from '@/sync/sessionState';
import type { Message } from '@/sync/typesMessage';
import {
    canPredictComposerInput,
    extractComposerPredictionContext,
    predictComposerInput,
    type ComposerPrediction,
    type ComposerPredictionContext,
} from '@/utils/lmc/composerInputPrediction';

const MAX_CACHE_ENTRIES = 80;
const LLM_DEBOUNCE_MS = 180;

/** Per-session, per-turn in-memory LRU cache keyed by account scope so switching chats never repeats requests. */
const llmPredictionCache = new Map<string, string | null>();
let lastCacheScopeKey: string | null = null;

function readCache(scopeKey: string, entryKey: string): { hit: true; value: string | null } | { hit: false } {
    if (lastCacheScopeKey !== scopeKey) {
        llmPredictionCache.clear();
        lastCacheScopeKey = scopeKey;
        return { hit: false };
    }
    if (!llmPredictionCache.has(entryKey)) return { hit: false };
    const value = llmPredictionCache.get(entryKey) ?? null;
    llmPredictionCache.delete(entryKey);
    llmPredictionCache.set(entryKey, value);
    return { hit: true, value };
}

function writeCache(scopeKey: string, entryKey: string, value: string | null): void {
    if (lastCacheScopeKey !== scopeKey) {
        llmPredictionCache.clear();
        lastCacheScopeKey = scopeKey;
    }
    if (llmPredictionCache.has(entryKey)) {
        llmPredictionCache.delete(entryKey);
    }
    llmPredictionCache.set(entryKey, value);
    if (llmPredictionCache.size > MAX_CACHE_ENTRIES) {
        const oldestKey = llmPredictionCache.keys().next().value;
        if (oldestKey !== undefined) llmPredictionCache.delete(oldestKey);
    }
}

export function clearComposerPredictionCacheForTests(): void {
    llmPredictionCache.clear();
    lastCacheScopeKey = null;
}

export interface UseComposerPredictionParams {
    enabled: boolean;
    state: SessionState;
    canSend: boolean;
    busy: boolean;
    sessionId: string;
    messages: readonly Message[];
    /** True only when the server advertises `capabilities.composerPredictionLlm`. */
    llmEnabled: boolean;
}

/**
 * Dual-layer composer prediction:
 * 1. Synchronous zero-latency local rule engine always provides immediate ghost text and offline fallback.
 * 2. When `llmEnabled` is true and local rules produced no suggestion (`localPrediction === null`),
 *    quietly fetches a short contextual prediction from the server's opt-in fast LLM endpoint with debounce,
 *    per-turn caching, and immediate abort on turn/session/state changes. Because LLM only fills empty
 *    turns, a visible local suggestion is never swapped out under the user's fingers before Tab.
 */
export function useComposerPrediction(params: UseComposerPredictionParams): ComposerPrediction | null {
    const { enabled, state, canSend, busy, sessionId, messages, llmEnabled } = params;

    const canPredict = canPredictComposerInput({ enabled, state, canSend, busy });
    const localPrediction = React.useMemo(
        () => (canPredict ? predictComposerInput(messages) : null),
        [canPredict, messages],
    );
    const context = React.useMemo(
        () => (canPredict && llmEnabled && localPrediction === null
            ? extractComposerPredictionContext(messages)
            : null),
        [canPredict, llmEnabled, localPrediction, messages],
    );

    const contextRef = React.useRef<ComposerPredictionContext | null>(context);
    contextRef.current = context;

    const turnId = context?.turnId ?? null;
    const replyLen = context?.turns[context.turns.length - 1]?.text.length ?? 0;
    const [remote, setRemote] = React.useState<{ key: string; text: string | null } | null>(null);

    const scopeKey = getAccountRequestScopeKey();
    const cacheKey = scopeKey && turnId ? `${scopeKey}:${sessionId}:${turnId}:${replyLen}` : null;

    React.useEffect(() => {
        if (!cacheKey || !scopeKey) return;
        const snapshot = contextRef.current;
        if (!snapshot) return;

        const cached = readCache(scopeKey, cacheKey);
        if (cached.hit) {
            setRemote({ key: cacheKey, text: cached.value });
            return;
        }

        const controller = new AbortController();
        const timer = setTimeout(() => {
            void predictComposerInputApi(
                {
                    turns: snapshot.turns,
                    toolSummary: snapshot.toolSummary,
                    language: snapshot.language,
                },
                { signal: controller.signal },
            ).then((res) => {
                if (controller.signal.aborted) return;
                const text = typeof res?.prediction === 'string' && res.prediction.trim()
                    ? res.prediction.trim()
                    : null;
                if (res?.source === 'llm' || res?.source === 'unconfigured') {
                    writeCache(scopeKey, cacheKey, text);
                }
                setRemote({ key: cacheKey, text });
            }).catch(() => {
                // Silent fallback.
            });
        }, LLM_DEBOUNCE_MS);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [cacheKey, scopeKey]);

    if (!canPredict) return null;
    if (localPrediction) return localPrediction;
    if (cacheKey && remote && remote.key === cacheKey && remote.text) {
        return { turnId: turnId!, text: remote.text, rule: 'llm' };
    }
    return null;
}
