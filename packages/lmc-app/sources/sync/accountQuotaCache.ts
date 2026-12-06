import { type AccountQuotaSnapshot } from 'lmc-wire';

export interface AccountQuotaCacheStorage {
    load(id: string): AccountQuotaSnapshot | null;
    save(id: string, snapshot: AccountQuotaSnapshot): void;
}

/** Source-scoped cache shared by rings, menu and usage view, with optional session hydration. */
export function createAccountQuotaCache(
    request: (id: string, force: boolean) => Promise<AccountQuotaSnapshot>,
    now = Date.now,
    storage?: AccountQuotaCacheStorage,
) {
    const entries = new Map<string, { snapshot?: AccountQuotaSnapshot; at: number; pending?: Promise<AccountQuotaSnapshot> }>();
    return {
        peek(id: string) {
            const existing = entries.get(id);
            if (existing?.snapshot) return existing.snapshot;
            if (storage) {
                const hydrated = storage.load(id);
                if (hydrated) {
                    // Seed with at = -Infinity so Frame 1 renders immediately while
                    // the next read() still refreshes live data in the background.
                    entries.set(id, { snapshot: hydrated, at: -Infinity });
                    return hydrated;
                }
            }
            return null;
        },
        read(id: string, force = false) {
            let entry = entries.get(id);
            if (!entry) { entry = { at: -Infinity }; entries.set(id, entry); }
            if (entry.pending) return entry.pending;
            if (!force && entry.snapshot && now() - entry.at < (entry.snapshot.refreshing ? 1_000 : 15_000)) {
                return Promise.resolve(entry.snapshot);
            }
            const current = entry;
            current.pending = Promise.resolve().then(() => request(id, force)).then(snapshot => {
                current.snapshot = snapshot; current.at = now();
                storage?.save(id, snapshot);
                return snapshot;
            }).finally(() => { current.pending = undefined; });
            return current.pending;
        },
    };
}
