import { Platform } from 'react-native';
import type { FeedbackCategory, FeedbackImageType } from '@/sync/apiFeedback';
import { getServerUrl } from '@/sync/serverConfig';
import { storage } from '@/sync/storage';

export type FeedbackDraftImage = { id: string; mimeType: FeedbackImageType; base64: string; dataUrl: string; size: number };

export type FeedbackDraft = {
    category: FeedbackCategory;
    title: string;
    description: string;
    includeEnv: boolean;
    images: FeedbackDraftImage[];
};

const KEY_PREFIX = 'lmc.feedback.draft.v1';
const CATEGORIES: readonly string[] = ['ux', 'bug', 'feature', 'other'];

/** Screenshots are too large for localStorage, so they only live as long as the page. */
const memory = new Map<string, FeedbackDraft>();
const listeners = new Set<() => void>();

/** One draft per account and server, so switching either never shows someone else's text. */
function draftKey(): string {
    return `${KEY_PREFIX}:${getServerUrl()}:${storage.getState().profile?.id ?? ''}`;
}

function webStorage(): Storage | null {
    try {
        return Platform.OS === 'web' && typeof window !== 'undefined' ? window.localStorage ?? null : null;
    } catch {
        return null;
    }
}

function hasContent(draft: Pick<FeedbackDraft, 'title' | 'description' | 'images'>): boolean {
    return draft.title.trim().length > 0 || draft.description.trim().length > 0 || draft.images.length > 0;
}

export function loadFeedbackDraft(): FeedbackDraft | null {
    const key = draftKey();
    const kept = memory.get(key);
    if (kept) return kept;
    try {
        const raw = webStorage()?.getItem(key);
        if (!raw) return null;
        const data = JSON.parse(raw) as Partial<FeedbackDraft>;
        const draft: FeedbackDraft = {
            category: CATEGORIES.includes(data.category as string) ? data.category as FeedbackCategory : 'ux',
            title: typeof data.title === 'string' ? data.title : '',
            description: typeof data.description === 'string' ? data.description : '',
            includeEnv: data.includeEnv !== false,
            images: [],
        };
        return hasContent(draft) ? draft : null;
    } catch {
        return null;
    }
}

export function hasFeedbackDraft(): boolean {
    return loadFeedbackDraft() !== null;
}

/** An emptied form is no draft. */
export function saveFeedbackDraft(draft: FeedbackDraft): void {
    if (!hasContent(draft)) {
        clearFeedbackDraft();
        return;
    }
    const key = draftKey();
    memory.set(key, draft);
    try {
        const { images: _images, ...text } = draft;
        webStorage()?.setItem(key, JSON.stringify(text));
    } catch {
        // Full or blocked storage: the in-memory copy still survives reopening.
    }
    listeners.forEach((listener) => listener());
}

export function clearFeedbackDraft(): void {
    const key = draftKey();
    memory.delete(key);
    try {
        webStorage()?.removeItem(key);
    } catch {
        // Nothing to remove if storage is unavailable.
    }
    listeners.forEach((listener) => listener());
}

export function subscribeFeedbackDraft(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
