import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ account: 'acc-1' }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://app.example' }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ profile: { id: mocks.account } }) } }));

const image = { id: 'i1', mimeType: 'image/png' as const, base64: 'AA', dataUrl: 'data:image/png;base64,AA', size: 1 };
const draft = { category: 'bug' as const, title: 'Broken', description: 'Steps', includeEnv: false, images: [image] };

describe('feedbackDraft', () => {
    const store = new Map<string, string>();
    beforeEach(() => {
        store.clear();
        mocks.account = 'acc-1';
        vi.resetModules();
        vi.stubGlobal('window', { localStorage: {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => { store.set(k, v); },
            removeItem: (k: string) => { store.delete(k); },
        } });
    });

    it('keeps images in memory only and restores text after a reload', async () => {
        const first = await import('./feedbackDraft');
        first.saveFeedbackDraft(draft);
        expect(first.loadFeedbackDraft()).toEqual(draft);
        expect([...store.values()].join('')).not.toContain('base64');

        vi.resetModules();
        const reloaded = await import('./feedbackDraft');
        expect(reloaded.loadFeedbackDraft()).toEqual({ ...draft, images: [] });
    });

    it('scopes by account and drops an emptied or cleared draft', async () => {
        const module = await import('./feedbackDraft');
        module.saveFeedbackDraft(draft);
        mocks.account = 'acc-2';
        expect(module.hasFeedbackDraft()).toBe(false);
        mocks.account = 'acc-1';
        module.saveFeedbackDraft({ ...draft, title: ' ', description: '', images: [] });
        expect(module.hasFeedbackDraft()).toBe(false);
        expect(store.size).toBe(0);
    });
});
