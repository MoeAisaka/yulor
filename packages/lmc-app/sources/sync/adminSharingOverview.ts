import * as React from 'react';
import {
    accountDirectory,
    accountMe,
    listManagedResources,
    type AccountDirectoryItem,
    type AccountRole,
    type EffectiveMemberPolicy,
} from './apiAccounts';
import { sync } from './sync';
import { setAccountPolicyContext } from './accountPolicyContext';
import { normalizeEffectiveMemberPolicy } from '@/utils/lmc/memberModelPolicy';
import type { SessionShareGrant } from '@/utils/lmc/accountSessionGroups';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';

export interface AdminSharingOverviewState {
    loaded: boolean;
    accountId: string | null;
    accountUsername: string | null;
    /** Name from the identity provider (SSO sign-in); null for password accounts. */
    accountDisplayName: string | null;
    accountRole: AccountRole | null;
    isAdmin: boolean;
    isCoAdmin: boolean;
    /** True when an admin granted this account Yulor Reading Room default landing. */
    executiveBriefing: boolean;
    /** True when this account may open `/briefings`: admins, granted executives and whoever runs the Reading Room. */
    canViewBriefings: boolean;
    /** Runs the Reading Room. Does not change where sign-in leads. */
    briefingsAdmin: boolean;
    /** Runs the resource center. */
    resourceHubAdmin: boolean;
    effectivePolicy: EffectiveMemberPolicy | null;
    /** True only while an admin has DingTalk sign-in switched on. */
    dingtalkLogin: boolean;
    /** True only while DingTalk sign-in and the company robot are active for reply forwarding. */
    dingtalkForward: boolean;
    /** True when the server offers colleague AI liaison and no admin switched it off for this account. */
    canUseTeamLiaison: boolean;
    /** True only on servers connected to a resource hub that replies can be published to. */
    resourceHub: boolean;
    /** The hub is this server's own, with its pages at /resources. */
    nativeResourceHub: boolean;
    /** True when the server configures an optional fast LLM endpoint for composer next-message prediction. */
    composerPredictionLlm: boolean;
    /** True only while an admin has OpenID Connect sign-in switched on. */
    oidcLogin: boolean;
    /** Signed in but waiting for an administrator to assign permissions (server refuses everything else). */
    approvalPending: boolean;
    hasOtherAccounts: boolean;
    memberNameById: Record<string, string>;
    memberAvatarById: Record<string, string>;
    outboundGrantsBySessionId: Record<string, SessionShareGrant[]>;
}

const EMPTY_STATE: AdminSharingOverviewState = {
    loaded: false,
    accountId: null,
    accountUsername: null,
    accountDisplayName: null,
    accountRole: null,
    isAdmin: false,
    isCoAdmin: false,
    executiveBriefing: false,
    canViewBriefings: false,
    briefingsAdmin: false,
    resourceHubAdmin: false,
    effectivePolicy: null,
    dingtalkLogin: false,
    dingtalkForward: false,
    canUseTeamLiaison: false,
    resourceHub: false,
    nativeResourceHub: false,
    composerPredictionLlm: false,
    oidcLogin: false,
    approvalPending: false,
    hasOtherAccounts: false,
    memberNameById: {},
    memberAvatarById: {},
    outboundGrantsBySessionId: {},
};

const DEFAULT_STALE_MS = 60_000;
const SESSION_COUNT_REFRESH_STALE_MS = 15_000;

let state: AdminSharingOverviewState = EMPTY_STATE;
let activeToken: string | null = null;
let loadedToken: string | null = null;
let resourcesLoaded = false;
let lastFetchedAt = 0;
let generation = 0;
let inFlight: Promise<void> | null = null;
let inFlightToken: string | null = null;
const listeners = new Set<() => void>();
let visibilityListenerTarget: Pick<Document, 'addEventListener' | 'removeEventListener'> | null = null;

function handleVisibilityChange(): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        refreshAdminSharingOverviewIfStale(DEFAULT_STALE_MS);
    }
}

function attachVisibilityListenerIfNeeded(): void {
    if (visibilityListenerTarget) return;
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    document.addEventListener('visibilitychange', handleVisibilityChange);
    visibilityListenerTarget = document;
}

function detachVisibilityListenerIfUnused(): void {
    if (!visibilityListenerTarget || listeners.size > 0) return;
    if (typeof visibilityListenerTarget.removeEventListener === 'function') {
        visibilityListenerTarget.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    visibilityListenerTarget = null;
}

function emit() {
    setAccountPolicyContext({ memberPolicy: state.effectivePolicy, accountRole: state.accountRole });
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    attachVisibilityListenerIfNeeded();
    return () => {
        listeners.delete(listener);
        detachVisibilityListenerIfUnused();
    };
}

function getSnapshot(): AdminSharingOverviewState {
    return state;
}

function errorStatus(error: unknown): number | null {
    if (!error || typeof error !== 'object') return null;
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? status : null;
}

async function fetchOverview(token: string, expectedGen: number): Promise<void> {
    try {
        const meRes = await accountMe();
        // A pending account may only read itself: skip the directory instead of drawing a 403.
        const dirRes = meRes.account.role !== 'admin' && meRes.account.approvalPending === true
            ? { accounts: [] as AccountDirectoryItem[] }
            : await accountDirectory().catch(() => ({ accounts: [] as AccountDirectoryItem[] }));
        if (expectedGen !== generation || sync.getCredentials()?.token !== token) return;

        const me = meRes.account;
        const memberNameById: Record<string, string> = {};
        const memberAvatarById: Record<string, string> = {};
        let hasOtherAccounts = false;
        for (const acct of dirRes.accounts) {
            const baseName = acct.displayName?.trim() || acct.username?.trim();
            const displayName = formatMemberUsernameWithNote(baseName, acct.adminNote);
            if (displayName) {
                memberNameById[acct.id] = displayName;
            }
            const avatarUrl = acct.avatarUrl?.trim();
            if (avatarUrl) {
                memberAvatarById[acct.id] = avatarUrl;
            }
            if (acct.id !== me.id) hasOtherAccounts = true;
        }
        if (!memberNameById[me.id] && me.username?.trim()) {
            memberNameById[me.id] = me.username.trim();
        }

        let outboundGrantsBySessionId: Record<string, SessionShareGrant[]> = {};
        let fetchedResources = me.role !== 'admin';
        if (me.role === 'admin') {
            try {
                const res = await listManagedResources(me.id);
                if (expectedGen !== generation || sync.getCredentials()?.token !== token) return;
                for (const item of res.resources) {
                    if (item.kind !== 'session' || !item.grants?.length) continue;
                    outboundGrantsBySessionId[item.id] = item.grants;
                }
                fetchedResources = true;
            } catch {
                // Preserve any previously known grants for the same admin account and allow retry on next focus/drawer open.
                if (state.accountId === me.id) {
                    outboundGrantsBySessionId = state.outboundGrantsBySessionId;
                }
                fetchedResources = false;
            }
        }

        if (expectedGen !== generation || sync.getCredentials()?.token !== token) return;
        resourcesLoaded = fetchedResources;
        loadedToken = fetchedResources ? token : null;
        if (fetchedResources) lastFetchedAt = Date.now();
        const normalizedPolicy = normalizeEffectiveMemberPolicy(me.effectivePolicy ?? null);
        const executiveBriefing = me.role === 'executive' || normalizedPolicy?.executiveBriefing === true;
        const briefingsAdmin = me.role === 'admin' || normalizedPolicy?.briefingsAdmin === true;
        const resourceHubAdmin = me.role === 'admin' || normalizedPolicy?.resourceHubAdmin === true;
        const canViewBriefings = me.role === 'admin' || executiveBriefing || briefingsAdmin;
        state = {
            loaded: true,
            accountId: me.id,
            accountUsername: me.username?.trim() || null,
            accountDisplayName: me.displayName?.trim() || null,
            accountRole: me.role,
            isAdmin: me.role === 'admin',
            isCoAdmin: me.role === 'co_admin',
            executiveBriefing,
            canViewBriefings,
            briefingsAdmin,
            resourceHubAdmin,
            effectivePolicy: normalizedPolicy,
            dingtalkLogin: meRes.capabilities?.dingtalkLogin === true,
            dingtalkForward: meRes.capabilities?.dingtalkForward === true,
            canUseTeamLiaison: meRes.capabilities?.teamLiaison === true && normalizedPolicy?.teamLiaisonEnabled !== false,
            resourceHub: meRes.capabilities?.resourceHub === true,
            nativeResourceHub: meRes.capabilities?.nativeResourceHub === true,
            composerPredictionLlm: meRes.capabilities?.composerPredictionLlm === true,
            oidcLogin: meRes.capabilities?.oidcLogin === true,
            approvalPending: me.role !== 'admin' && me.approvalPending === true,
            hasOtherAccounts,
            memberNameById,
            memberAvatarById,
            outboundGrantsBySessionId,
        };
        emit();
    } catch (error) {
        if (expectedGen !== generation || sync.getCredentials()?.token !== token) return;
        // Only treat 404 as a single-account server where multi-account endpoints do not exist.
        // Transient network / background-wake / 5xx errors MUST NOT poison `loadedToken` so
        // mobile drawers, reconnects, and foreground resumes recover cleanly.
        if (errorStatus(error) === 404) {
            loadedToken = token;
            resourcesLoaded = true;
            lastFetchedAt = Date.now();
            state = { ...EMPTY_STATE, loaded: true };
            emit();
            return;
        }
        loadedToken = null;
        resourcesLoaded = false;
    }
}

export function refreshAdminSharingOverview(force = false): void {
    const token = sync.getCredentials()?.token ?? null;
    if (!token) {
        if (state !== EMPTY_STATE || activeToken !== null || loadedToken !== null || inFlight !== null) {
            generation += 1;
            activeToken = null;
            loadedToken = null;
            resourcesLoaded = false;
            lastFetchedAt = 0;
            inFlight = null;
            inFlightToken = null;
            state = EMPTY_STATE;
            emit();
        }
        return;
    }
    // Switching credentials must immediately clear any previous account's snapshot & policy context
    // so stale admin/member privileges can never linger if the new fetch is slow or fails.
    const tokenChanged = activeToken !== null && activeToken !== token;
    if (tokenChanged) {
        activeToken = token;
        loadedToken = null;
        resourcesLoaded = false;
        lastFetchedAt = 0;
        if (state !== EMPTY_STATE) {
            state = EMPTY_STATE;
            emit();
        }
    } else if (activeToken === null) {
        activeToken = token;
    }
    if (!force && !tokenChanged && loadedToken === token && resourcesLoaded) return;
    if (!force && !tokenChanged && inFlight && inFlightToken === token) return;

    generation += 1;
    const expectedGen = generation;
    inFlightToken = token;
    const task = fetchOverview(token, expectedGen).finally(() => {
        if (inFlight === task) {
            inFlight = null;
            inFlightToken = null;
        }
    });
    inFlight = task;
}

export function refreshAdminSharingOverviewIfStale(maxAgeMs = DEFAULT_STALE_MS): void {
    const token = sync.getCredentials()?.token ?? null;
    if (!token) {
        refreshAdminSharingOverview(false);
        return;
    }
    if (activeToken !== null && activeToken !== token) {
        refreshAdminSharingOverview(true);
        return;
    }
    // Coalesce concurrent mount / focus callers onto the active request for the same token
    // instead of cancelling in-flight fetches and triggering a thundering herd.
    if (inFlight && inFlightToken === token) return;
    const stale = loadedToken !== token || !resourcesLoaded || (Date.now() - lastFetchedAt >= maxAgeMs);
    if (stale) {
        refreshAdminSharingOverview(true);
    }
}

export function invalidateAdminSharingOverview(): void {
    loadedToken = null;
    resourcesLoaded = false;
    lastFetchedAt = 0;
    refreshAdminSharingOverview(true);
}

export function getAdminSharingOverviewSnapshot(): AdminSharingOverviewState {
    return state;
}

export function __resetAdminSharingOverviewForTest(): void {
    generation += 1;
    activeToken = null;
    loadedToken = null;
    resourcesLoaded = false;
    lastFetchedAt = 0;
    inFlight = null;
    inFlightToken = null;
    state = EMPTY_STATE;
    if (visibilityListenerTarget && typeof visibilityListenerTarget.removeEventListener === 'function') {
        visibilityListenerTarget.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    visibilityListenerTarget = null;
    setAccountPolicyContext({ memberPolicy: null, accountRole: null });
}

export function useAdminSharingOverview(sessionCountKey: number): AdminSharingOverviewState {
    const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const prevSessionCountRef = React.useRef(sessionCountKey);
    React.useEffect(() => {
        refreshAdminSharingOverviewIfStale(DEFAULT_STALE_MS);
    }, []);
    React.useEffect(() => {
        if (prevSessionCountRef.current === sessionCountKey) return;
        prevSessionCountRef.current = sessionCountKey;
        if (sessionCountKey > 0 && snapshot.loaded && snapshot.isAdmin) {
            refreshAdminSharingOverviewIfStale(SESSION_COUNT_REFRESH_STALE_MS);
        }
    }, [sessionCountKey]);
    return snapshot;
}

export function useCurrentLmcAccount() {
    const overview = useAdminSharingOverview(0);
    // Single-account centers (no /v1/lmc/accounts/me -> accountId === null) retain owner views.
    // Multi-account centers expose:
    // - full host/device/account management strictly to full administrators ('admin'),
    // - team Marketplace governance, team usage analytics, and read-only quota cards to both 'admin' and 'co_admin'.
    const isSingleAccount = overview.loaded && overview.accountId === null;
    const isExecutive = overview.accountRole === 'executive';
    const isCoAdmin = overview.accountRole === 'co_admin';
    const canManageDevices = overview.loaded ? (isSingleAccount || overview.isAdmin) : false;
    const canManageMarketplace = overview.loaded ? (isSingleAccount || overview.isAdmin || isCoAdmin) : false;
    const canViewTeamUsage = overview.loaded ? (overview.isAdmin || isExecutive || isCoAdmin) : false;
    const showQuota = overview.loaded ? (isSingleAccount || overview.isAdmin || isCoAdmin) : false;
    return {
        loaded: overview.loaded,
        accountId: overview.accountId,
        username: overview.accountUsername,
        displayName: overview.accountDisplayName,
        role: overview.accountRole,
        isAdmin: overview.isAdmin,
        isExecutive,
        isCoAdmin,
        canManageDevices,
        canManageMarketplace,
        canViewTeamUsage,
        effectivePolicy: overview.effectivePolicy,
        executiveBriefing: overview.executiveBriefing,
        canViewBriefings: overview.canViewBriefings,
        briefingsAdmin: overview.briefingsAdmin,
        resourceHubAdmin: overview.resourceHubAdmin,
        dingtalkLogin: overview.dingtalkLogin,
        dingtalkForward: overview.dingtalkForward,
        canUseTeamLiaison: overview.canUseTeamLiaison,
        resourceHub: overview.resourceHub,
        nativeResourceHub: overview.nativeResourceHub,
        composerPredictionLlm: overview.composerPredictionLlm,
        oidcLogin: overview.oidcLogin,
        approvalPending: overview.approvalPending,
        showQuota,
    };
}
