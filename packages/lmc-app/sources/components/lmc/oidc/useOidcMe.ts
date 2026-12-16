import * as React from 'react';
import { oidcMe, type OidcMe } from '@/sync/apiOidc';
import { sync } from '@/sync/sync';

/**
 * One shared copy of "my single sign-on binding" for the account settings group.
 * Fetches only when the account capability says the feature is on, so a center
 * with OIDC off sees no extra request.
 *
 * Staleness: every load takes a monotonic sequence number and only the newest
 * one may write the cache; the cache is also keyed by the bearer token, so a
 * response that lands after an account switch is never shown to the new account.
 */
let cache: { token: string; value: OidcMe | null } | null = null;
let inflight: { token: string; run: Promise<void> } | null = null;
let loadSeq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

const currentToken = () => sync.getCredentials()?.token ?? '';

async function load(): Promise<void> {
    const seq = ++loadSeq;
    const token = currentToken();
    try {
        const value = await oidcMe();
        if (seq !== loadSeq) return;
        cache = { token, value };
    } catch {
        if (seq !== loadSeq) return;
        cache = { token, value: null };
    }
    emit();
}

export function refreshOidcMe(): Promise<void> {
    const token = currentToken();
    const run: Promise<void> = load().finally(() => {
        if (inflight?.run === run) inflight = null;
    });
    inflight = { token, run };
    return run;
}

/** Drops the cached binding (sign-out / account switch) and invalidates any request in flight. */
export function resetOidcMe(): void {
    loadSeq += 1;
    cache = null;
    inflight = null;
    emit();
}

export function useOidcMe(enabled: boolean): OidcMe | null {
    const [, force] = React.useReducer((n: number) => n + 1, 0);
    React.useEffect(() => {
        listeners.add(force);
        return () => { listeners.delete(force); };
    }, []);
    const token = currentToken();
    React.useEffect(() => {
        if (!enabled) return;
        if (cache?.token === token || inflight?.token === token) return;
        void refreshOidcMe();
    }, [enabled, token]);
    if (!enabled || cache?.token !== token) return null;
    return cache.value;
}
