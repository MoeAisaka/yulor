import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import {
    refreshMarketplaceStore,
    updateMarketplaceSubscription,
    useMarketplaceStore,
    type MarketplaceItemView,
    type MarketplaceKind,
} from '@/sync/apiMarketplace';
import { canSubscribeCommunityItem } from '@/sync/marketplaceCommunity';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import type { MarketplaceRecommendRef } from './parseMarketplaceRecommend';

const KIND_ICON: Record<MarketplaceKind, React.ComponentProps<typeof Ionicons>['name']> = {
    mcp: 'extension-puzzle-outline',
    skill: 'sparkles-outline',
    workflow: 'git-branch-outline',
    context: 'bookmark-outline',
};

function recommendCopy(zh: boolean) {
    return zh
        ? {
            heading: '能力市场推荐',
            subheading: '点条目查看完整介绍，或直接一键启用',
            kind: { mcp: 'MCP', skill: 'Skill', workflow: '工作流', context: '上下文' } as Record<MarketplaceKind, string>,
            enable: '一键启用',
            enabled: '已启用',
            configure: '去配置',
            adminGrant: '需管理员授权',
            adminLocked: '管理员锁定',
            viewOnly: '查看详情',
            viewDetail: (name: string) => `查看「${name}」详情`,
            enableLabel: (name: string) => `一键启用「${name}」`,
            configureLabel: (name: string) => `打开能力市场配置「${name}」`,
            enableFailed: '启用失败，请稍后重试或前往能力市场查看。',
        }
        : {
            heading: 'Recommended from Marketplace',
            subheading: 'Inspect details or enable right here',
            kind: { mcp: 'MCP', skill: 'Skill', workflow: 'Workflow', context: 'Context' } as Record<MarketplaceKind, string>,
            enable: 'Enable',
            enabled: 'Enabled',
            configure: 'Configure',
            adminGrant: 'Admin grant',
            adminLocked: 'Admin locked',
            viewOnly: 'View details',
            viewDetail: (name: string) => `View details for ${name}`,
            enableLabel: (name: string) => `Enable ${name}`,
            configureLabel: (name: string) => `Configure ${name} in Marketplace`,
            enableFailed: 'Could not enable right now. Try again or open Marketplace.',
        };
}

/**
 * Matches an assistant-recommended id/slug against the signed-in member's visible Marketplace catalog.
 * Hidden, disabled, or out-of-audience items are excluded so cards never spoof unavailable capabilities.
 */
export function resolveRecommendedMarketplaceItems(
    refs: readonly MarketplaceRecommendRef[],
    catalogItems: readonly MarketplaceItemView[],
): Array<{ ref: MarketplaceRecommendRef; item: MarketplaceItemView }> {
    const visible = catalogItems.filter((item) => {
        if (item.policy === 'disabled' || item.audienceMatched === false) return false;
        if (item.scope === 'community' && item.community && item.community.status !== 'published') return false;
        return true;
    });
    const byId = new Map<string, MarketplaceItemView>();
    const byAlias = new Map<string, MarketplaceItemView>();
    for (const item of visible) {
        byId.set(item.id.toLowerCase(), item);
        const aliases = [item.skill?.slug, item.workflow?.slug, item.workflow?.slashCommand, item.context?.slug, item.mcp?.serverName];
        for (const alias of aliases) {
            const cleaned = alias?.trim().toLowerCase();
            if (cleaned && !byAlias.has(cleaned)) byAlias.set(cleaned, item);
        }
    }

    const out: Array<{ ref: MarketplaceRecommendRef; item: MarketplaceItemView }> = [];
    const seenIds = new Set<string>();
    for (const ref of refs) {
        const key = ref.id.trim().toLowerCase();
        const found = byId.get(key) ?? byAlias.get(key);
        if (!found || seenIds.has(found.id)) continue;
        seenIds.add(found.id);
        out.push({ ref, item: found });
    }
    return out;
}

export const MarketplaceRecommendCard = React.memo(function MarketplaceRecommendCard({
    items: refs,
    imageExport = false,
}: {
    items: readonly MarketplaceRecommendRef[];
    imageExport?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const zh = React.useMemo(() => {
        try { return isChineseLanguage(getCurrentLanguage()); } catch { return true; }
    }, []);
    const copy = React.useMemo(() => recommendCopy(zh), [zh]);
    const store = useMarketplaceStore(!imageExport);
    const [busyId, setBusyId] = React.useState<string | null>(null);
    const busyIdRef = React.useRef<string | null>(null);
    const [errorById, setErrorById] = React.useState<Record<string, string>>({});
    const [optimisticEnabled, setOptimisticEnabled] = React.useState<Record<string, boolean>>({});
    const lastStoreItemsRef = React.useRef(store.data?.items);

    // Clear optimistic flags once the live Marketplace store delivers a fresh items snapshot,
    // so disabling an item later in MarketplaceDialog immediately reflects here too.
    React.useEffect(() => {
        const nextItems = store.data?.items;
        if (nextItems !== lastStoreItemsRef.current) {
            lastStoreItemsRef.current = nextItems;
            setOptimisticEnabled((prev) => (Object.keys(prev).length === 0 ? prev : {}));
        }
    }, [store.data?.items]);

    const resolved = React.useMemo(
        () => resolveRecommendedMarketplaceItems(refs, store.data?.items ?? []),
        [refs, store.data?.items],
    );

    if (imageExport) {
        const names = resolved.length > 0
            ? resolved.map(({ item }) => (zh ? (item.name || item.nameEn) : (item.nameEn || item.name)))
            : refs.map((r) => r.id);
        return (
            <View testID="marketplace-recommend-export" style={[styles.card, { borderColor: colors.border, backgroundColor: colors.subtle }]}>
                <Text style={[styles.title, { color: theme.colors.text }]}>{`${copy.heading}: ${names.join(' / ')}`}</Text>
            </View>
        );
    }

    if (resolved.length === 0) return null;

    const handleEnable = async (item: MarketplaceItemView) => {
        if (busyIdRef.current) return;
        if (item.locked || item.lockReason === 'admin_grant_required') return;
        if (item.scope === 'community' && !canSubscribeCommunityItem(item)) return;
        busyIdRef.current = item.id;
        setBusyId(item.id);
        setErrorById((prev) => {
            if (!prev[item.id]) return prev;
            const next = { ...prev };
            delete next[item.id];
            return next;
        });
        try {
            const result = await updateMarketplaceSubscription(item.id, { enabled: true });
            if (result?.item?.enabled === true) {
                setOptimisticEnabled((prev) => ({ ...prev, [item.id]: true }));
            } else {
                setErrorById((prev) => ({ ...prev, [item.id]: copy.enableFailed }));
            }
            void refreshMarketplaceStore(true);
        } catch (err) {
            const msg = err instanceof Error && err.message ? err.message : copy.enableFailed;
            setErrorById((prev) => ({ ...prev, [item.id]: msg }));
        } finally {
            busyIdRef.current = null;
            setBusyId(null);
        }
    };

    const handleOpenDetail = (item: MarketplaceItemView) => {
        void import('@/components/lmc/MarketplaceDialog')
            .then(({ openMarketplace }) => {
                openMarketplace({ initialTab: item.kind, initialItemId: item.id });
            })
            .catch(() => {});
    };

    return (
        <View
            testID="marketplace-recommend-card"
            style={[
                styles.card,
                {
                    borderColor: colors.border,
                    backgroundColor: theme.colors.surface,
                },
            ]}
        >
            <View style={[styles.header, { borderBottomColor: colors.border }]}>
                <View style={[styles.headerIcon, { backgroundColor: colors.brandSoft }]}>
                    <Ionicons name="sparkles-outline" size={14} color={colors.brandInk} />
                </View>
                <View style={styles.headerTextWrap}>
                    <Text numberOfLines={1} style={[styles.headerTitle, { color: theme.colors.text }]}>
                        {copy.heading}
                    </Text>
                    <Text numberOfLines={1} style={[styles.headerSub, { color: theme.colors.textSecondary }]}>
                        {copy.subheading}
                    </Text>
                </View>
                <View style={[styles.countPill, { backgroundColor: colors.subtle, borderColor: colors.border }]}>
                    <Text style={[styles.countText, { color: theme.colors.textSecondary }]}>{resolved.length}</Text>
                </View>
            </View>

            <View style={styles.list}>
                {resolved.map(({ ref, item }, index) => {
                    const name = zh ? (item.name || item.nameEn) : (item.nameEn || item.name);
                    const fallbackDesc = zh ? (item.description || item.descriptionEn) : (item.descriptionEn || item.description);
                    const reason = ref.reason || fallbackDesc;
                    const isEnabled = Boolean(item.enabled || optimisticEnabled[item.id]);
                    const requiresGrant = !isEnabled && (item.lockReason === 'admin_grant_required' || Boolean(item.requiresAdminGrant && item.locked));
                    const isCommunityBlocked = !isEnabled && item.scope === 'community' && !canSubscribeCommunityItem(item);
                    const isLocked = !isEnabled && (requiresGrant || Boolean(item.locked) || isCommunityBlocked);
                    const lockedLabel = requiresGrant ? copy.adminGrant : isCommunityBlocked ? copy.viewOnly : copy.adminLocked;
                    const needsConfig = !isEnabled && !isLocked && item.missingRequiredFields.length > 0;
                    const isBusy = busyId === item.id;
                    const errText = errorById[item.id];

                    return (
                        <View
                            key={item.id}
                            testID={`marketplace-recommend-item-${item.id}`}
                            style={[
                                styles.rowWrap,
                                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                            ]}
                        >
                            <View style={styles.row}>
                                {/* Info press target is a sibling of the action button (never nested interactive elements). */}
                                <Pressable
                                    testID={`marketplace-recommend-detail-${item.id}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={copy.viewDetail(name)}
                                    onPress={() => handleOpenDetail(item)}
                                    style={({ pressed }) => [
                                        styles.infoPress,
                                        pressed && { opacity: 0.72 },
                                    ]}
                                >
                                    <View style={[styles.kindIconBox, { backgroundColor: colors.subtle, borderColor: colors.border }]}>
                                        <Ionicons name={KIND_ICON[item.kind]} size={15} color={theme.colors.textSecondary} />
                                    </View>
                                    <View style={styles.infoBody}>
                                        <View style={styles.nameLine}>
                                            <Text numberOfLines={1} style={[styles.itemName, { color: theme.colors.text }]}>{name}</Text>
                                            <View style={[styles.kindBadge, { backgroundColor: colors.subtle, borderColor: colors.border }]}>
                                                <Text numberOfLines={1} style={[styles.kindBadgeText, { color: theme.colors.textSecondary }]}>{copy.kind[item.kind]}</Text>
                                            </View>
                                            <Ionicons name="chevron-forward" size={13} color={theme.colors.textSecondary} />
                                        </View>
                                        {reason ? (
                                            <Text numberOfLines={2} style={[styles.itemReason, { color: theme.colors.textSecondary }]}>
                                                {reason}
                                            </Text>
                                        ) : null}
                                    </View>
                                </Pressable>

                                <View style={styles.actionWrap}>
                                    {isEnabled ? (
                                        <View
                                            testID={`marketplace-recommend-enabled-${item.id}`}
                                            style={[styles.statusPill, { backgroundColor: tones.success.bg, borderColor: tones.success.border }]}
                                        >
                                            <Ionicons name="checkmark" size={12} color={tones.success.fg} />
                                            <Text numberOfLines={1} style={[styles.statusPillText, { color: tones.success.fg }]}>{copy.enabled}</Text>
                                        </View>
                                    ) : isLocked ? (
                                        <Pressable
                                            testID={`marketplace-recommend-grant-${item.id}`}
                                            accessibilityRole="button"
                                            accessibilityLabel={copy.viewDetail(name)}
                                            onPress={() => handleOpenDetail(item)}
                                            style={({ pressed }) => [
                                                styles.statusPill,
                                                { backgroundColor: tones.neutral.bg, borderColor: tones.neutral.border, opacity: pressed ? 0.78 : 1 },
                                            ]}
                                        >
                                            <Ionicons name={isCommunityBlocked && !item.locked && !requiresGrant ? 'eye-outline' : 'lock-closed-outline'} size={11} color={tones.neutral.fg} />
                                            <Text numberOfLines={1} style={[styles.statusPillText, { color: tones.neutral.fg }]}>{lockedLabel}</Text>
                                        </Pressable>
                                    ) : needsConfig ? (
                                        <Pressable
                                            testID={`marketplace-recommend-config-${item.id}`}
                                            accessibilityRole="button"
                                            accessibilityLabel={copy.configureLabel(name)}
                                            onPress={() => handleOpenDetail(item)}
                                            style={({ pressed }) => [
                                                styles.actionBtn,
                                                {
                                                    backgroundColor: colors.subtle,
                                                    borderWidth: 1,
                                                    borderColor: colors.border,
                                                    opacity: pressed ? 0.8 : 1,
                                                },
                                            ]}
                                        >
                                            <Ionicons name="key-outline" size={12} color={theme.colors.text} />
                                            <Text numberOfLines={1} style={[styles.actionBtnText, { color: theme.colors.text }]}>{copy.configure}</Text>
                                        </Pressable>
                                    ) : (
                                        <Pressable
                                            testID={`marketplace-recommend-enable-${item.id}`}
                                            accessibilityRole="button"
                                            accessibilityLabel={copy.enableLabel(name)}
                                            disabled={busyId !== null}
                                            onPress={() => { void handleEnable(item); }}
                                            {...(Platform.OS === 'web' ? { dataSet: { lmcAccentAction: 'true' } } : {})}
                                            style={({ pressed }) => [
                                                styles.actionBtn,
                                                {
                                                    backgroundColor: colors.brand,
                                                    opacity: busyId !== null && !isBusy ? 0.5 : pressed ? 0.84 : 1,
                                                },
                                            ]}
                                        >
                                            <BusySlot busy={isBusy} color={colors.onBrand}>
                                                <Text numberOfLines={1} style={[styles.actionBtnText, { color: colors.onBrand }]}>{copy.enable}</Text>
                                            </BusySlot>
                                        </Pressable>
                                    )}
                                </View>
                            </View>
                            {errText ? (
                                <Text testID={`marketplace-recommend-error-${item.id}`} accessibilityRole="alert" style={[styles.errorText, { color: theme.colors.textDestructive }]}>
                                    {errText}
                                </Text>
                            ) : null}
                        </View>
                    );
                })}
            </View>
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    card: {
        width: '100%',
        maxWidth: '100%',
        borderRadius: 12,
        borderWidth: 1,
        overflow: 'hidden',
        marginVertical: 8,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headerIcon: {
        width: 24,
        height: 24,
        borderRadius: 7,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    headerTextWrap: {
        flex: 1,
        minWidth: 0,
    },
    headerTitle: {
        fontSize: 13,
        lineHeight: 18,
        ...Typography.default('semiBold'),
    },
    headerSub: {
        fontSize: 11,
        lineHeight: 15,
        ...Typography.default(),
    },
    countPill: {
        minWidth: 20,
        height: 20,
        paddingHorizontal: 6,
        borderRadius: 999,
        borderWidth: StyleSheet.hairlineWidth,
        alignItems: 'center',
        justifyContent: 'center',
    },
    countText: {
        fontSize: 11,
        lineHeight: 14,
        fontVariant: ['tabular-nums'],
        ...Typography.default('semiBold'),
    },
    list: {
        width: '100%',
    },
    rowWrap: {
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 6,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    infoPress: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 9,
        borderRadius: 8,
    },
    kindIconBox: {
        width: 30,
        height: 30,
        borderRadius: 8,
        borderWidth: StyleSheet.hairlineWidth,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 1,
        flexShrink: 0,
    },
    infoBody: {
        flex: 1,
        minWidth: 0,
        gap: 2,
    },
    nameLine: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minWidth: 0,
    },
    itemName: {
        fontSize: 14,
        lineHeight: 19,
        flexShrink: 1,
        ...Typography.default('semiBold'),
    },
    kindBadge: {
        height: 18,
        paddingHorizontal: 6,
        borderRadius: 5,
        borderWidth: StyleSheet.hairlineWidth,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    kindBadgeText: {
        fontSize: 11,
        lineHeight: 14,
        ...Typography.default('semiBold'),
    },
    itemReason: {
        fontSize: 12,
        lineHeight: 17,
        ...Typography.default(),
    },
    actionWrap: {
        flexShrink: 0,
        alignItems: 'flex-end',
        justifyContent: 'center',
    },
    actionBtn: {
        minHeight: 30,
        minWidth: 68,
        paddingHorizontal: 11,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
    },
    actionBtnText: {
        fontSize: 12,
        lineHeight: 16,
        ...Typography.default('semiBold'),
    },
    statusPill: {
        minHeight: 26,
        paddingHorizontal: 9,
        borderRadius: 999,
        borderWidth: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
    },
    statusPillText: {
        fontSize: 12,
        lineHeight: 16,
        ...Typography.default('semiBold'),
    },
    title: {
        fontSize: 13,
        lineHeight: 18,
        paddingHorizontal: 12,
        paddingVertical: 10,
        ...Typography.default('semiBold'),
    },
    errorText: {
        fontSize: 12,
        lineHeight: 16,
        ...Typography.default(),
    },
}));
