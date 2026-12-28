/** The one question on screen in the Reading Room. The chat itself is an ordinary session. */
import { create } from 'zustand';

/** Where the question on the card begins in its chat, which may hold older ones. */
export interface QuickAskTurn {
    sessionId: string;
    askedAt: number;
    /** The id the question was sent under. */
    anchorId: string;
    /** What was sent, once that is known: a chat that gives messages ids of its own is recognised by it. */
    sentText: string | null;
    /** What the chat held right before. */
    ignoredMessageIds: readonly string[];
    /** Nothing older belongs to this question, even when it is loaded later. 0 for a new chat. */
    floorCreatedAt: number;
}

export interface LoungeQuickAskState {
    sessionId: string | null;
    open: boolean;
    minimized: boolean;
    /** The first question without the reference material that was sent along. */
    displayQuestion: string;
    askedAt: number;
    /** The first message in full, when it never left. */
    unsent: string | null;
    /** Counts the questions, so each one gets a card of its own. */
    turnId: number;
    /** Kept after the card is closed: its chat may still be answering. */
    turn: QuickAskTurn | null;
    /** A cluster chat that waits for the next question. */
    warmSessionId: string | null;
    /** The same on the person's own computer, with the computer and engine it was started for. */
    ownWarm: { sessionId: string; key: string } | null;
    /** Sessions promoted to Deep Chat in this browser session — never reused by Quick Ask even under capped policies. */
    promotedSessionIds: Record<string, true>;
    /** Own-machine & cluster sessions created by Quick Ask in this browser session so opening full chat auto-upgrades them. */
    quickAskSessionIds: Record<string, true>;
}

const QUICK_ASK_IDS_STORAGE_KEY = 'yulor:quickAskSessionIds';
const PROMOTED_IDS_STORAGE_KEY = 'yulor:promotedQuickAskSessionIds';
const MAX_PERSISTED_QUICK_ASK_IDS = 50;
const MAX_PERSISTED_PROMOTED_IDS = 100;

function readPersistedIdMap(key: string): Record<string, true> {
    try {
        if (typeof localStorage === 'undefined') return {};
        const raw = localStorage.getItem(key);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return {};
        const map: Record<string, true> = {};
        for (const id of parsed) {
            if (typeof id === 'string' && id.trim()) map[id] = true;
        }
        return map;
    } catch {
        return {};
    }
}

function writePersistedIdMap(key: string, map: Record<string, true>, maxEntries: number): void {
    try {
        if (typeof localStorage === 'undefined') return;
        const ids = Object.keys(map);
        const trimmed = ids.length > maxEntries ? ids.slice(ids.length - maxEntries) : ids;
        localStorage.setItem(key, JSON.stringify(trimmed));
    } catch {
        // Best-effort browser persistence; ignore quota or private-mode errors.
    }
}

function removePersistedIdMap(key: string): void {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.removeItem(key);
    } catch {
        // Ignore storage errors.
    }
}

const CLOSED = { sessionId: null, open: false, minimized: false, displayQuestion: '', askedAt: 0, unsent: null } satisfies Partial<LoungeQuickAskState>;
const EMPTY: LoungeQuickAskState = { ...CLOSED, turnId: 0, turn: null, warmSessionId: null, ownWarm: null, promotedSessionIds: {}, quickAskSessionIds: {} };

export const useLoungeQuickAskStore = create<LoungeQuickAskState>(() => ({
    ...EMPTY,
    promotedSessionIds: readPersistedIdMap(PROMOTED_IDS_STORAGE_KEY),
    quickAskSessionIds: readPersistedIdMap(QUICK_ASK_IDS_STORAGE_KEY),
}));

export function openLoungeQuickAsk({ sessionId, displayQuestion, turn }: { sessionId: string; displayQuestion: string; turn?: Pick<QuickAskTurn, 'anchorId' | 'ignoredMessageIds' | 'floorCreatedAt'> }): void {
    const askedAt = Date.now();
    useLoungeQuickAskStore.setState((state) => {
        const nextQuickAskIds: Record<string, true> = { ...state.quickAskSessionIds, [sessionId]: true };
        writePersistedIdMap(QUICK_ASK_IDS_STORAGE_KEY, nextQuickAskIds, MAX_PERSISTED_QUICK_ASK_IDS);
        return {
            sessionId, displayQuestion, open: true, minimized: false, askedAt, unsent: null, turnId: state.turnId + 1,
            turn: turn ? { ...turn, sessionId, askedAt, sentText: null } : null,
            quickAskSessionIds: nextQuickAskIds,
        };
    });
}
export function noteLoungeQuickAskSent(anchorId: string, sentText: string): void {
    useLoungeQuickAskStore.setState((state) => (state.turn?.anchorId === anchorId ? { turn: { ...state.turn, sentText } } : {}));
}
/** As if nobody had asked anything yet. */
export const resetLoungeQuickAsk = (): void => {
    removePersistedIdMap(QUICK_ASK_IDS_STORAGE_KEY);
    removePersistedIdMap(PROMOTED_IDS_STORAGE_KEY);
    useLoungeQuickAskStore.setState(EMPTY);
};
export function minimizeLoungeQuickAsk(): void {
    if (useLoungeQuickAskStore.getState().open) useLoungeQuickAskStore.setState({ minimized: true });
}
export function restoreLoungeQuickAsk(): void {
    if (useLoungeQuickAskStore.getState().open) useLoungeQuickAskStore.setState({ minimized: false });
}
/** Only puts the card away; the chat stays in the list. */
export function closeLoungeQuickAsk(): void {
    useLoungeQuickAskStore.setState(CLOSED);
}
/** Detaches a session from warm quick-ask caches without marking it promoted yet (e.g. while metadata is still hydrating). */
export function detachQuickAskWarmCache(sessionId: string): void {
    useLoungeQuickAskStore.setState((state) => ({
        ...(state.warmSessionId === sessionId ? { warmSessionId: null } : {}),
        ...(state.ownWarm?.sessionId === sessionId ? { ownWarm: null } : {}),
    }));
}
/** Detaches a promoted deep-chat session from the warm quick-ask cache so the next quick ask starts fresh. */
export function releaseQuickAskWarmSession(sessionId: string): void {
    useLoungeQuickAskStore.setState((state) => {
        const nextPromoted: Record<string, true> = { ...state.promotedSessionIds, [sessionId]: true };
        writePersistedIdMap(PROMOTED_IDS_STORAGE_KEY, nextPromoted, MAX_PERSISTED_PROMOTED_IDS);
        return {
            ...(state.warmSessionId === sessionId ? { warmSessionId: null } : {}),
            ...(state.ownWarm?.sessionId === sessionId ? { ownWarm: null } : {}),
            promotedSessionIds: nextPromoted,
        };
    });
}
export function isQuickAskSessionPromoted(sessionId: string): boolean {
    return useLoungeQuickAskStore.getState().promotedSessionIds[sessionId] === true;
}
export function isTrackedQuickAskSession(sessionId: string): boolean {
    const state = useLoungeQuickAskStore.getState();
    return state.quickAskSessionIds[sessionId] === true
        || state.warmSessionId === sessionId
        || state.ownWarm?.sessionId === sessionId;
}
/** `null` once it has gone out after all. A question asked since then is left alone. */
export function markLoungeQuickAskUnsent(sessionId: string, text: string | null): void {
    if (useLoungeQuickAskStore.getState().sessionId === sessionId) useLoungeQuickAskStore.setState({ unsent: text, askedAt: Date.now() });
}
export const quickAskExpanded = (): boolean => {
    const { open, minimized } = useLoungeQuickAskStore.getState();
    return open && !minimized;
};
