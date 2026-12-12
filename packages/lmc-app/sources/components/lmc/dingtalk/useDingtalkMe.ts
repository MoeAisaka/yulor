import * as React from 'react';
import { dingtalkMe, type DingtalkMe } from '@/sync/apiDingtalk';
import { sync } from '@/sync/sync';

/**
 * One shared copy of "my DingTalk binding" for the sidebar prompt and the
 * account settings group. Fetches only when the account capability says the
 * feature is on, so a center with DingTalk off sees no extra request.
 */
let cache: { token: string; value: DingtalkMe | null } | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

async function load(): Promise<void> {
    const token = sync.getCredentials()?.token ?? '';
    try {
        const value = await dingtalkMe();
        cache = { token, value };
    } catch {
        cache = { token, value: null };
    }
    emit();
}

export function refreshDingtalkMe(): Promise<void> {
    inflight = load().finally(() => { inflight = null; });
    return inflight;
}

export function useDingtalkMe(enabled: boolean): DingtalkMe | null {
    const [, force] = React.useReducer((n: number) => n + 1, 0);
    React.useEffect(() => {
        listeners.add(force);
        return () => { listeners.delete(force); };
    }, []);
    const token = sync.getCredentials()?.token ?? '';
    React.useEffect(() => {
        if (!enabled) return;
        if (cache?.token === token || inflight) return;
        void refreshDingtalkMe();
    }, [enabled, token]);
    if (!enabled || cache?.token !== token) return null;
    return cache.value;
}

const SNOOZE_MS = 3 * 86400_000;
const snoozeKey = (accountId: string) => `lmc.dingtalkPrompt.snoozedUntil.${accountId}`;

export function isDingtalkPromptSnoozed(accountId: string | null, now = Date.now()): boolean {
    if (!accountId || typeof localStorage === 'undefined') return false;
    try {
        const until = Number(localStorage.getItem(snoozeKey(accountId)));
        return Number.isFinite(until) && until > now;
    } catch {
        return false;
    }
}

export function snoozeDingtalkPrompt(accountId: string | null, now = Date.now()): void {
    if (!accountId || typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(snoozeKey(accountId), String(now + SNOOZE_MS));
    } catch {
        // Private mode or quota: the prompt simply shows again next time.
    }
}
