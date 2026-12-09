import * as React from 'react';
import { getServerUrl } from './serverConfig';
import { sync } from './sync';

export interface ExternalQuotaTabSummary {
    id: string;
    label: string;
}

export interface ExternalQuotaMetric {
    id: string;
    label: string;
    remainingText: string;
    totalText?: string | null;
    percent: number | null;
    tone: 'normal' | 'warning' | 'muted';
    metaLeft?: string | null;
    metaRight?: string | null;
}

export interface ExternalQuotaCard {
    id: string;
    title: string;
    icon: string;
    stale: boolean;
    staleLabel?: string | null;
    emptyText?: string | null;
    footerText?: string | null;
    metrics: ExternalQuotaMetric[];
}

export interface ExternalQuotaWidgetPayload {
    title?: string | null;
    footnote?: string | null;
    updatedAt?: number | null;
    stale: boolean;
    cards: ExternalQuotaCard[];
}

export interface ExternalQuotaTabDataState {
    data: ExternalQuotaWidgetPayload | null;
    loading: boolean;
    failed: boolean;
    forbidden: boolean;
}

// Lightweight per-session memory cache so reopening the Account Menu renders immediately.
let cachedToken: string | null = null;
let cachedTabs: ExternalQuotaTabSummary[] | null = null;
let cachedDataByTab = new Map<string, ExternalQuotaWidgetPayload>();

function resetCacheIfTokenChanged(token: string | null) {
    if (token !== cachedToken) {
        cachedToken = token;
        cachedTabs = null;
        cachedDataByTab = new Map();
    }
}

export function useExternalQuotaTabs(enabled: boolean) {
    const token = sync.getCredentials()?.token ?? null;
    resetCacheIfTokenChanged(token);

    const [tabs, setTabs] = React.useState<ExternalQuotaTabSummary[]>(() => (enabled && cachedTabs ? cachedTabs : []));
    const [tabStates, setTabStates] = React.useState<Record<string, ExternalQuotaTabDataState>>(() => {
        const init: Record<string, ExternalQuotaTabDataState> = {};
        for (const [id, data] of cachedDataByTab.entries()) {
            init[id] = { data, loading: false, failed: false, forbidden: false };
        }
        return init;
    });

    const loadTabData = React.useCallback(async (tabId: string) => {
        const creds = sync.getCredentials();
        if (!creds?.token) return;
        const base = getServerUrl().replace(/\/+$/, '');
        setTabStates((prev) => ({
            ...prev,
            [tabId]: {
                data: prev[tabId]?.data ?? cachedDataByTab.get(tabId) ?? null,
                loading: true,
                failed: false,
                forbidden: false,
            },
        }));
        try {
            const res = await fetch(`${base}/v1/lmc/quota/external-tabs/${encodeURIComponent(tabId)}`, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${creds.token}`,
                    Accept: 'application/json',
                },
                cache: 'no-store',
            });
            if (res.status === 403 || res.status === 404) {
                cachedDataByTab.delete(tabId);
                setTabs((prev) => {
                    const next = prev.filter((item) => item.id !== tabId);
                    cachedTabs = next;
                    return next;
                });
                setTabStates((prev) => ({
                    ...prev,
                    [tabId]: { data: null, loading: false, failed: false, forbidden: true },
                }));
                return;
            }
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const json = await res.json();
            const payload = json?.data as ExternalQuotaWidgetPayload | undefined;
            if (!payload || !Array.isArray(payload.cards)) {
                throw new Error('Malformed external quota payload');
            }
            cachedDataByTab.set(tabId, payload);
            setTabStates((prev) => ({
                ...prev,
                [tabId]: { data: payload, loading: false, failed: false, forbidden: false },
            }));
        } catch {
            setTabStates((prev) => ({
                ...prev,
                [tabId]: {
                    data: prev[tabId]?.data ?? cachedDataByTab.get(tabId) ?? null,
                    loading: false,
                    failed: true,
                    forbidden: false,
                },
            }));
        }
    }, []);

    React.useEffect(() => {
        if (!enabled || !token) return;
        let active = true;
        const base = getServerUrl().replace(/\/+$/, '');
        void fetch(`${base}/v1/lmc/quota/external-tabs`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
            },
            cache: 'no-store',
        })
            .then(async (res) => {
                if (!res.ok) return [];
                const json = await res.json().catch(() => null);
                return Array.isArray(json?.tabs)
                    ? json.tabs.filter((item: any) => item && typeof item.id === 'string' && typeof item.label === 'string')
                    : [];
            })
            .then((nextTabs: ExternalQuotaTabSummary[]) => {
                if (!active) return;
                cachedTabs = nextTabs;
                setTabs(nextTabs);
                for (const tab of nextTabs) {
                    void loadTabData(tab.id);
                }
            })
            .catch(() => {
                // Keep cached tabs if any; fail silently so AI quota cards stay unaffected.
            });
        return () => {
            active = false;
        };
    }, [enabled, token, loadTabData]);

    return {
        tabs,
        tabStates,
        refreshTab: loadTabData,
    };
}
