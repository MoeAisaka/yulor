import { describe, it, expect, beforeEach, vi } from 'vitest';

// react-native-mmkv needs a native/web backend; back it with a plain in-memory map.
const store = new Map<string, string>();
vi.mock('react-native-mmkv', () => ({
    MMKV: class {
        getString(key: string) { return store.get(key); }
        set(key: string, value: string) { store.set(key, value); }
        delete(key: string) { store.delete(key); }
        getNumber(key: string) { const v = store.get(key); return v === undefined ? undefined : Number(v); }
        clearAll() { store.clear(); }
    },
}));

const { loadPendingSettings, savePendingSettings } = await import('./persistence');

describe('loadPendingSettings', () => {
    beforeEach(() => store.clear());

    it('returns nothing pending for an empty queue', () => {
        // Regression: `SettingsSchema.partial().parse({})` re-injects the fields that
        // carry a zod `.default()`, so an empty queue used to come back as
        // "reset schemaVersion / agentDefaultOverrides / dismissedCLIWarnings".
        // That delta then overwrote real settings locally and on the server, which
        // reset the agent model default on every refresh.
        savePendingSettings({});
        expect(loadPendingSettings()).toEqual({});
    });

    it('keeps only the keys that were actually queued', () => {
        savePendingSettings({ viewInline: true });
        expect(loadPendingSettings()).toEqual({ viewInline: true });
    });

    it('preserves a genuinely queued agentDefaultOverrides value', () => {
        savePendingSettings({ agentDefaultOverrides: { claude: { modelMode: 'claude-opus-5' } } });
        expect(loadPendingSettings()).toEqual({
            agentDefaultOverrides: { claude: { modelMode: 'claude-opus-5' } },
        });
    });

    it('keeps a deliberate reset to empty overrides', () => {
        savePendingSettings({ agentDefaultOverrides: {} });
        expect(loadPendingSettings()).toEqual({ agentDefaultOverrides: {} });
    });

    it('falls back to an empty queue on malformed json', () => {
        store.set('pending-settings', '{not json');
        expect(loadPendingSettings()).toEqual({});
    });
});

it('keeps pagehide backups separate from subsequent typing, discarding only resumed sends', async () => {
    const { saveSessionDrafts, loadSessionDrafts, holdPendingDraft } = await import('./persistence');
    store.clear();
    saveSessionDrafts({ s: 'new draft' });
    const release = holdPendingDraft('s', 'one', 'resumed');
    holdPendingDraft('s', 'two', 'held');
    expect(loadSessionDrafts()).toEqual({ s: 'new draft' });
    release();
    expect(loadSessionDrafts(true)).toEqual({ s: 'held\n\nnew draft' });
    expect(loadSessionDrafts(true)).toEqual({ s: 'held\n\nnew draft' });
});
