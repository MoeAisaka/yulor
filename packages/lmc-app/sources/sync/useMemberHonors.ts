import * as React from 'react';
import * as apiAccounts from './apiAccounts';
import {
    adminUpdateCommunityConfig,
    clearHonorAssetBlobCache,
    DEFAULT_COMMUNITY_FEATURES_CONFIG,
    fetchHonorDirectory,
    fetchMyHonors,
    isCustomAvatarFrameId,
    isHonorAssetUrl,
    isHonorsEndpointUnsupportedError,
    isPublicBubbleId,
    parseSeasonalFrameId,
    peekHonorAssetBlobUrl,
    redeemCustomBanner,
    redeemCustomBubble,
    redeemCustomTitle,
    redeemPointsShopItem,
    resolveHonorAssetBlobUrl,
    updateMyHonorsCosmetics,
    type BubbleAccentTint,
    type CommunityFeaturesConfig,
    type CustomAvatarFrameId,
    type HonorDirectoryResponse,
    type MyHonorsResponse,
    type PointsShopItemDef,
    type PublicBubbleId,
    type PublicMemberHonorView,
    type RedeemCustomBubbleInput,
    type RedeemCustomTitleInput,
    type ResolvedMemberCosmetics,
    type ShopAssetUploadInput,
    type UpdateMyCosmeticsInput,
} from './apiHonors';
import { isSeasonalSkin, setSeasonalSkinPreference } from '@/utils/lmc/seasonalSkin';
import type { ShellSkinConfig } from '@/utils/lmc/shellSkin';

/**
 * Shared client store for public member honors, own active custom avatar frame,
 * points shop redemption, and live admin-controlled community feature flags.
 * Scope-isolated per server + account so switching accounts or signing out never leaks state.
 */

export interface HonorStoreSnapshot {
    directory: HonorDirectoryResponse | null;
    myHonors: MyHonorsResponse | null;
    communityConfig: CommunityFeaturesConfig;
    loading: boolean;
    supported: boolean;
    lastFetchedAt: number;
    ownCustomFrameId: CustomAvatarFrameId | null;
}

const DIRECTORY_TTL_MS = 60_000;

let activeScope: string | null = null;
let snapshot: HonorStoreSnapshot = {
    directory: null,
    myHonors: null,
    communityConfig: { ...DEFAULT_COMMUNITY_FEATURES_CONFIG },
    loading: false,
    supported: true,
    lastFetchedAt: 0,
    ownCustomFrameId: null,
};
let inflightDirectory: Promise<HonorDirectoryResponse | null> | null = null;
let inflightMyHonors: Promise<MyHonorsResponse | null> | null = null;
/** Moves on with every saved change to one's own honors; an answer asked for before the move is out of date. */
let myHonorsRevision = 0;
let inflightMyHonorsRevision = 0;
let writesStarted = 0;
let lastWriteApplied = 0;
const listeners = new Set<() => void>();

function emit(): void {
    for (const listener of listeners) listener();
}

function resolveScope(): string | null {
    try {
        const fn = apiAccounts.getAccountRequestScopeKey;
        if (typeof fn !== 'function') return null;
        return fn() || null;
    } catch {
        return null;
    }
}

function resetSnapshot(): void {
    snapshot = {
        directory: null,
        myHonors: null,
        communityConfig: { ...DEFAULT_COMMUNITY_FEATURES_CONFIG },
        loading: false,
        supported: true,
        lastFetchedAt: 0,
        ownCustomFrameId: null,
    };
    inflightDirectory = null;
    inflightMyHonors = null;
    myHonorsRevision += 1;
    clearHonorAssetBlobCache();
}

function ensureScopeCurrent(silent = false): string | null {
    const scope = resolveScope();
    if (scope !== activeScope) {
        activeScope = scope;
        resetSnapshot();
        if (!silent) emit();
    }
    return scope;
}

function syncOwnFrameLocalStore(
    frameId: string | null | undefined,
    config: CommunityFeaturesConfig,
): CustomAvatarFrameId | null {
    if (!frameId) return null;
    if (isCustomAvatarFrameId(frameId)) {
        return config.honorsEnabled ? frameId : null;
    }
    if (config.holidayFramesEnabled) {
        if (frameId === 'auto' || frameId === 'off') {
            setSeasonalSkinPreference(frameId);
            return null;
        }
        const seasonal = parseSeasonalFrameId(frameId);
        if (seasonal && isSeasonalSkin(seasonal)) {
            setSeasonalSkinPreference(seasonal);
            return null;
        }
    }
    return null;
}

export function getHonorStoreSnapshot(): HonorStoreSnapshot {
    ensureScopeCurrent(true);
    return snapshot;
}

export function resetMemberHonorsStoreForTests(): void {
    activeScope = null;
    resetSnapshot();
    emit();
}

export function subscribeHonorStore(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export async function refreshHonorDirectory(force = false): Promise<HonorDirectoryResponse | null> {
    const scope = ensureScopeCurrent();
    if (!scope) return null;
    if (!force && !snapshot.supported) return null;
    if (!force && snapshot.directory && Date.now() - snapshot.lastFetchedAt < DIRECTORY_TTL_MS) {
        return snapshot.directory;
    }
    if (inflightDirectory) return inflightDirectory;

    snapshot = { ...snapshot, loading: true };
    emit();

    const run = fetchHonorDirectory()
        .then((data) => {
            if (resolveScope() !== scope) return null;
            const cfg: CommunityFeaturesConfig = {
                ...DEFAULT_COMMUNITY_FEATURES_CONFIG,
                ...(data.communityConfig ?? {}),
            };
            const viewerEntry = data.members[data.viewer.accountId];
            const ownCustomFrameId = viewerEntry
                ? syncOwnFrameLocalStore(viewerEntry.equippedFrameId, cfg)
                : (cfg.honorsEnabled ? snapshot.ownCustomFrameId : null);
            snapshot = {
                ...snapshot,
                directory: data,
                communityConfig: cfg,
                loading: false,
                supported: true,
                lastFetchedAt: Date.now(),
                ownCustomFrameId,
            };
            emit();
            return data;
        })
        .catch((error) => {
            if (resolveScope() !== scope) return null;
            snapshot = {
                ...snapshot,
                loading: false,
                supported: isHonorsEndpointUnsupportedError(error) ? false : snapshot.supported,
            };
            emit();
            return null;
        })
        .finally(() => {
            if (inflightDirectory === run) inflightDirectory = null;
        });
    inflightDirectory = run;
    return run;
}

export async function refreshMyHonors(): Promise<MyHonorsResponse | null> {
    const scope = ensureScopeCurrent();
    if (!scope) return null;
    if (inflightMyHonors && inflightMyHonorsRevision === myHonorsRevision) return inflightMyHonors;

    const revision = myHonorsRevision;
    const run: Promise<MyHonorsResponse | null> = fetchMyHonors()
        .then((data) => {
            if (resolveScope() !== scope) return null;
            // Something was saved while this was on its way. The save asked again; that answer is the one to wait for.
            if (revision !== myHonorsRevision) return inflightMyHonors && inflightMyHonors !== run ? inflightMyHonors : snapshot.myHonors;
            const cfg: CommunityFeaturesConfig = {
                ...DEFAULT_COMMUNITY_FEATURES_CONFIG,
                ...(data.communityConfig ?? {}),
            };
            const ownCustomFrameId = syncOwnFrameLocalStore(data.cosmetics.frameId, cfg);
            snapshot = {
                ...snapshot,
                myHonors: data,
                communityConfig: cfg,
                supported: true,
                ownCustomFrameId,
            };
            emit();
            return data;
        })
        .catch((error) => {
            if (resolveScope() !== scope) return null;
            if (isHonorsEndpointUnsupportedError(error)) {
                snapshot = { ...snapshot, supported: false };
                emit();
            }
            return null;
        })
        .finally(() => {
            if (inflightMyHonors === run) inflightMyHonors = null;
        });
    inflightMyHonors = run;
    inflightMyHonorsRevision = revision;
    return run;
}

/**
 * Shows a change to one's own honors once the server has saved it, then asks for the whole picture again.
 * Requests already on their way are dropped on arrival, and so is the answer to a save older than the last one shown.
 */
async function writeMyHonors<T>(request: () => Promise<T>, apply: (result: T) => void): Promise<T> {
    const scope = ensureScopeCurrent();
    const order = ++writesStarted;
    const result = await request();
    if (resolveScope() === scope) {
        myHonorsRevision += 1;
        if (order > lastWriteApplied) {
            lastWriteApplied = order;
            apply(result);
            emit();
        }
        void Promise.all([refreshMyHonors(), refreshHonorDirectory(true)]);
    }
    return result;
}

export async function saveMyHonorCosmetics(input: UpdateMyCosmeticsInput): Promise<ResolvedMemberCosmetics> {
    return writeMyHonors(() => updateMyHonorsCosmetics(input), (res) => {
        const ownCustomFrameId = syncOwnFrameLocalStore(res.cosmetics.frameId, snapshot.communityConfig);
        snapshot = {
            ...snapshot,
            ownCustomFrameId,
            myHonors: snapshot.myHonors ? {
                ...snapshot.myHonors,
                cosmetics: res.cosmetics,
                ...(input.shellSkinId === undefined ? {} : {
                    equippedShellSkinId: input.shellSkinId,
                    equippedShellSkin: snapshot.myHonors.shopItems.find((item) => item.kind === 'shell_skin' && item.cosmeticId === input.shellSkinId)?.shellSkinConfig ?? null,
                }),
            } : snapshot.myHonors,
        };
    }).then((res) => res.cosmetics);
}

export async function purchasePointsShopItem(itemId: string, autoEquip = true) {
    return writeMyHonors(() => redeemPointsShopItem(itemId, autoEquip), (res) => {
        const ownCustomFrameId = syncOwnFrameLocalStore(res.cosmetics.frameId, snapshot.communityConfig);
        snapshot = {
            ...snapshot,
            ownCustomFrameId,
            myHonors: snapshot.myHonors
                ? {
                    ...snapshot.myHonors,
                    wallet: res.wallet,
                    cosmetics: res.cosmetics,
                    shopItems: snapshot.myHonors.shopItems.map((it) =>
                        it.id === itemId ? { ...it, owned: true, redeemedAt: Date.now() } : it,
                    ),
                }
                : snapshot.myHonors,
        };
    });
}

export async function purchaseCustomTitle(input: RedeemCustomTitleInput) {
    return writeMyHonors(() => redeemCustomTitle(input), (res) => {
        snapshot = {
            ...snapshot,
            myHonors: snapshot.myHonors
                ? {
                    ...snapshot.myHonors,
                    wallet: res.wallet,
                    cosmetics: res.cosmetics,
                    customSlots: snapshot.myHonors.customSlots
                        ? { ...snapshot.myHonors.customSlots, customTitle: res.customTitle }
                        : snapshot.myHonors.customSlots,
                }
                : snapshot.myHonors,
        };
    });
}

export async function purchaseCustomBanner(image: ShopAssetUploadInput, autoEquip = true) {
    return writeMyHonors(() => redeemCustomBanner(image, autoEquip), (res) => {
        snapshot = {
            ...snapshot,
            myHonors: snapshot.myHonors
                ? {
                    ...snapshot.myHonors,
                    wallet: res.wallet,
                    cosmetics: res.cosmetics,
                    customSlots: snapshot.myHonors.customSlots
                        ? { ...snapshot.myHonors.customSlots, customBanner: res.customBanner }
                        : snapshot.myHonors.customSlots,
                }
                : snapshot.myHonors,
        };
    });
}

export async function purchaseCustomBubble(input: RedeemCustomBubbleInput) {
    return writeMyHonors(() => redeemCustomBubble(input), (res) => {
        snapshot = {
            ...snapshot,
            myHonors: snapshot.myHonors
                ? {
                    ...snapshot.myHonors,
                    wallet: res.wallet,
                    cosmetics: res.cosmetics,
                    customSlots: snapshot.myHonors.customSlots
                        ? { ...snapshot.myHonors.customSlots, customBubble: res.customBubble }
                        : snapshot.myHonors.customSlots,
                }
                : snapshot.myHonors,
        };
    });
}

export async function saveAdminCommunityConfig(patch: Partial<CommunityFeaturesConfig>): Promise<CommunityFeaturesConfig> {
    const scope = ensureScopeCurrent();
    const res = await adminUpdateCommunityConfig(patch);
    if (resolveScope() === scope) {
        const cfg: CommunityFeaturesConfig = {
            ...DEFAULT_COMMUNITY_FEATURES_CONFIG,
            ...(res.communityConfig ?? {}),
        };
        const frameId = snapshot.myHonors?.cosmetics.frameId
            ?? (snapshot.directory ? snapshot.directory.members[snapshot.directory.viewer.accountId]?.equippedFrameId : null);
        const ownCustomFrameId = syncOwnFrameLocalStore(frameId, cfg);
        snapshot = {
            ...snapshot,
            communityConfig: cfg,
            ownCustomFrameId,
            myHonors: snapshot.myHonors ? { ...snapshot.myHonors, communityConfig: cfg } : snapshot.myHonors,
            directory: snapshot.directory ? { ...snapshot.directory, communityConfig: cfg } : snapshot.directory,
        };
        emit();
        void refreshHonorDirectory(true);
    }
    return res.communityConfig;
}

export function patchHonorDirectoryCheer(targetAccountId: string, cheeredByMe: boolean, cheerCount: number): void {
    const dir = snapshot.directory;
    if (!dir) return;
    const target = dir.members[targetAccountId];
    if (!target) return;
    snapshot = {
        ...snapshot,
        directory: {
            ...dir,
            members: {
                ...dir.members,
                [targetAccountId]: {
                    ...target,
                    cheeredByMe,
                    cheerCount,
                },
            },
        },
    };
    emit();
}

export function useHonorDirectory(enabled = true): HonorStoreSnapshot {
    const state = React.useSyncExternalStore(subscribeHonorStore, getHonorStoreSnapshot, getHonorStoreSnapshot);
    React.useEffect(() => {
        if (!enabled) return;
        void refreshHonorDirectory(false);
    }, [enabled]);
    return state;
}

export function useCommunityFeatures(enabled = true): CommunityFeaturesConfig {
    return useHonorDirectory(enabled).communityConfig;
}

export function useMemberHonor(accountId: string | null | undefined, enabled = true): {
    member: PublicMemberHonorView | null;
    directory: HonorDirectoryResponse | null;
    communityConfig: CommunityFeaturesConfig;
} {
    const state = useHonorDirectory(enabled && Boolean(accountId));
    const member = accountId && state.communityConfig.honorsEnabled && state.directory
        ? (state.directory.members[accountId] ?? null)
        : null;
    return { member, directory: state.directory, communityConfig: state.communityConfig };
}

export interface ResolvedPublicBubble {
    bubbleId: PublicBubbleId;
    assetUrl: string | null;
    stickerAssetUrl: string | null;
    tint: BubbleAccentTint | null;
    scrim: number | null;
}

export function resolveBubbleFromHonorSnapshot(
    state: Pick<HonorStoreSnapshot, 'communityConfig' | 'directory' | 'myHonors'>,
    accountId: string | null | undefined,
    isSelf: boolean,
): ResolvedPublicBubble | null {
    if (!state.communityConfig.honorsEnabled) return null;
    const viewerId = state.myHonors?.accountId ?? state.directory?.viewer.accountId ?? null;
    const targetIsSelf = isSelf || (Boolean(accountId) && Boolean(viewerId) && accountId === viewerId);

    if (targetIsSelf && state.myHonors?.cosmetics) {
        const c = state.myHonors.cosmetics;
        if (isPublicBubbleId(c.bubbleId)) {
            return {
                bubbleId: c.bubbleId,
                assetUrl: c.bubbleAssetUrl ?? null,
                stickerAssetUrl: c.bubbleStickerUrl ?? null,
                tint: c.bubbleTint ?? null,
                scrim: c.bubbleScrim ?? null,
            };
        }
        return null;
    }

    const lookupId = targetIsSelf ? viewerId : accountId;
    const member = lookupId && state.directory ? state.directory.members[lookupId] : null;
    if (member && isPublicBubbleId(member.equippedBubbleId)) {
        return {
            bubbleId: member.equippedBubbleId,
            assetUrl: member.equippedBubbleAssetUrl ?? null,
            stickerAssetUrl: member.equippedBubbleStickerUrl ?? null,
            tint: member.equippedBubbleTint ?? null,
            scrim: member.equippedBubbleScrim ?? null,
        };
    }
    return null;
}

export function useOwnHonorBubble(enabled = true): ResolvedPublicBubble | null {
    const state = useHonorDirectory(enabled);
    return resolveBubbleFromHonorSnapshot(state, null, true);
}

/**
 * Resolves a message sender's equipped community bubble theme for both self and shared sessions.
 * For self messages, reads optimistic `myHonors.cosmetics` first so equip/unequip applies instantaneously.
 */
export function useMemberHonorBubble(
    accountId: string | null | undefined,
    isSelf: boolean,
    enabled = true,
): { bubble: ResolvedPublicBubble | null; isSelfSender: boolean; honorsEnabled: boolean } {
    const state = useHonorDirectory(enabled);
    const viewerId = state.myHonors?.accountId ?? state.directory?.viewer.accountId ?? null;
    const isSelfSender = isSelf || (Boolean(accountId) && Boolean(viewerId) && accountId === viewerId);
    const bubble = resolveBubbleFromHonorSnapshot(state, accountId, isSelfSender);
    return {
        bubble,
        isSelfSender,
        honorsEnabled: state.communityConfig.honorsEnabled,
    };
}

export function useOwnHonorFrame(enabled = true): CustomAvatarFrameId | null {
    const state = useHonorDirectory(enabled);
    return state.communityConfig.honorsEnabled ? state.ownCustomFrameId : null;
}

/** Looks up custom shop cosmetic metadata (uploaded asset URL, frame scale/offset) by cosmeticId. */
export function useCustomShopCosmetic(cosmeticId: string | null | undefined): PointsShopItemDef | null {
    const state = useHonorDirectory(Boolean(cosmeticId));
    if (!cosmeticId) return null;
    const fromDir = state.directory?.shopItems?.find((item) => item.cosmeticId === cosmeticId);
    if (fromDir) return fromDir;
    return state.myHonors?.shopItems?.find((item) => item.cosmeticId === cosmeticId) ?? null;
}

/** The skin the main chat shell wears, whichever way the server wraps it. Not checked here: the shell falls back on its own. */
export function equippedShellSkinOf(honors: MyHonorsResponse | null | undefined): ShellSkinConfig | null {
    const equipped = honors?.equippedShellSkin;
    if (equipped && typeof equipped === 'object') {
        if ('light' in equipped) return equipped;
        if ('shellSkinConfig' in equipped) return equipped.shellSkinConfig ?? null;
        if ('config' in equipped) return equipped.config ?? null;
    }
    const id = honors?.equippedShellSkinId;
    if (!id) return null;
    return honors?.shopItems?.find((item) => item.kind === 'shell_skin' && (item.cosmeticId === id || item.id === id))?.shellSkinConfig ?? null;
}

export const resetMainShellSkin = () => saveMyHonorCosmetics({ shellSkinId: null });

/** Asks for the person's honors once per account; a server without them leaves the stock shell. */
export function useEquippedShellSkin(): ShellSkinConfig | null {
    const state = React.useSyncExternalStore(subscribeHonorStore, getHonorStoreSnapshot, getHonorStoreSnapshot);
    const scopeKey = React.useSyncExternalStore(subscribeHonorStore, () => resolveScope() ?? '', () => '');
    React.useEffect(() => {
        if (scopeKey && !getHonorStoreSnapshot().myHonors) void refreshMyHonors();
    }, [scopeKey]);
    return state.communityConfig.honorsEnabled ? equippedShellSkinOf(state.myHonors) : null;
}

/** Resolves an authenticated custom shop asset URL to a cached blob URL with zero duplicate fetches. */
export function useHonorAssetUrl(relativeUrl: string | null | undefined): string | null {
    const valid = relativeUrl && isHonorAssetUrl(relativeUrl) ? relativeUrl : null;
    const scopeKey = React.useSyncExternalStore(
        subscribeHonorStore,
        () => resolveScope() ?? '',
        () => '',
    );
    const [resolved, setResolved] = React.useState<string | null>(() => (valid ? peekHonorAssetBlobUrl(valid) : null));
    React.useEffect(() => {
        if (!valid || !scopeKey) {
            setResolved(null);
            return;
        }
        const immediate = peekHonorAssetBlobUrl(valid);
        if (immediate) {
            setResolved(immediate);
            return;
        }
        let cancelled = false;
        void resolveHonorAssetBlobUrl(valid).then((url) => {
            if (!cancelled) setResolved(url);
        });
        return () => { cancelled = true; };
    }, [valid, scopeKey]);
    return resolved;
}
