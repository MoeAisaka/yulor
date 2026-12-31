import * as React from 'react';
import { Image, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { openImagePreview } from '@/components/ImagePreviewModal';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import {
    adminReviewWorkshopItem,
    isPublicBannerId,
    shopTitleStyle,
    withdrawMyWorkshopItem,
    type MyHonorsResponse,
    type PointsShopItemDef,
    type WorkshopReviewStatus,
    type WorkshopRulesSummary,
} from '@/sync/apiHonors';
import { refreshMyHonors, useHonorAssetUrl } from '@/sync/useMemberHonors';
import { t } from '@/text';
import { lowestShellSkinContrast, shellSkinIssues } from '@/utils/lmc/shellSkin';
import { SettingsBadge, SettingsButton, SettingsCard, useSettingsTokens, type SettingsTone } from '../settings/settingsPrimitives';
import { CUSTOM_FRAME_OFFSET, CUSTOM_FRAME_SCALE } from './CustomCosmeticImage';
import type { HonorCopy } from './honorCopy';
import { BUBBLE_PREVIEW_CANVAS, BUBBLE_TINT_PALETTES } from './honorFramePalettes';
import { MemberFramedAvatar } from './MemberFramedAvatar';
import { MiniShellPreview } from './MiniShellPreview';
import { ProfileBannerArt } from './ProfileBannerArt';
import { openShellSkinCreator } from './ShellSkinCreatorDialog';
import { ShopItemPreview } from './ShopItemPreview';
import { TitleDualPreview } from './TitleStyleFields';
import { UserMessageBubbleShell, clampBubbleScrim } from './UserMessageBubbleShell';
import { openWorkshopVersions, revisionInReview, VersionBadge, withWorkshopSnapshot, workshopVersionOf } from './WorkshopVersions';

/** Used until the server sends its own rules: 20% of a 300 or 500 point item. */
const FALLBACK_RULES = { percent: 20, royalties: [60, 100] as number[] };

const STATUS_TONE: Record<WorkshopReviewStatus, SettingsTone> = { pending: 'warning', published: 'success', rejected: 'danger' };

/** The royalty share as a whole percent, and each distinct royalty a sale can pay, smallest first. */
export function workshopRoyaltyTerms(rules: WorkshopRulesSummary | null | undefined): { percent: number; royalties: number[] } {
    if (!rules) return FALLBACK_RULES;
    const royalties = [...new Set(Object.values(rules.pricing).map((price) => price.royaltyPerSale))].filter((value) => value > 0).sort((a, b) => a - b);
    return { percent: Math.round(rules.royaltyRate * 100), royalties: royalties.length > 0 ? royalties : FALLBACK_RULES.royalties };
}

/** What a member's submissions have sold and earned in total. */
export function workshopTotals(items: readonly PointsShopItemDef[]): { sales: number; royalty: number } {
    return items.reduce((sum, item) => ({ sales: sum.sales + (item.salesCount ?? 0), royalty: sum.royalty + (item.totalRoyaltyPaid ?? 0) }), { sales: 0, royalty: 0 });
}

interface Avatar { name: string; avatarUrl?: string | null }

function useText() {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    return {
        tokens,
        title: { fontSize: 14, lineHeight: 20, color: colors.text, ...Typography.default('semiBold') },
        body: { fontSize: 13, lineHeight: 18, color: colors.text, ...Typography.default() },
        meta: { fontSize: 12, lineHeight: 16, color: colors.textSecondary, ...Typography.default() },
        figure: { fontSize: 16, lineHeight: 24, color: colors.text, fontVariant: ['tabular-nums' as const], ...Typography.default('semiBold') },
    };
}

function Thumb({ item, zh, avatar, level }: { item: PointsShopItemDef; zh: boolean; avatar: Avatar; level?: number }) {
    const { tokens } = useText();
    const isBanner = item.kind === 'banner';
    return (
        <View style={{ width: isBanner ? 150 : 92, flexShrink: 0, borderRadius: tokens.radius.control, overflow: 'hidden' }}>
            <ShopItemPreview compact item={item} zh={zh} name={avatar.name} avatarUrl={avatar.avatarUrl} level={level} />
        </View>
    );
}

/** Clickable raw-asset inspection tile so admins see un-scrimmed, uncropped uploaded artwork at full resolution. */
function RawAssetTile({ assetUrl, label, zoomHint, aspectRatio = 1, testID }: {
    assetUrl: string | null | undefined;
    label: string;
    zoomHint: string;
    aspectRatio?: number;
    testID: string;
}) {
    const text = useText();
    const { tokens } = text;
    const blobUrl = useHonorAssetUrl(assetUrl);
    if (!assetUrl) return null;
    const boxHeight = aspectRatio > 2 ? 72 : 96;
    const boxWidth = Math.min(260, Math.round(boxHeight * aspectRatio));
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={`${label} · ${zoomHint}`}
            disabled={!blobUrl}
            onPress={() => { if (blobUrl) openImagePreview(blobUrl, label); }}
            style={({ pressed }) => ({
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor: tokens.border,
                backgroundColor: tokens.inputBg,
                padding: 6,
                gap: 4,
                opacity: pressed ? 0.78 : 1,
            })}
        >
            <View style={{ width: boxWidth, height: boxHeight, maxWidth: '100%', borderRadius: 6, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: BUBBLE_PREVIEW_CANVAS.dark }}>
                {blobUrl ? (
                    <Image
                        source={{ uri: blobUrl }}
                        resizeMode="contain"
                        accessibilityIgnoresInvertColors
                        style={{ width: '100%', height: '100%' }}
                    />
                ) : null}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <Text numberOfLines={1} style={text.meta}>{label}</Text>
                <Ionicons name="expand-outline" size={12} color={tokens.theme.colors.textSecondary} />
            </View>
        </Pressable>
    );
}

/**
 * Full-clarity admin moderation preview tailored to each cosmetic kind:
 * - banner: full-width 15:4 live preview (zero side crop) + click-to-zoom full raw image
 * - frame: 3 real worn sizes (88 / 44 / 28 px) in an unclipped stage + raw transparent cutout tile
 * - bubble: Light + Dark side-by-side live bubble preview with unclipped 42px corner sticker + raw background & sticker tiles
 * - title: Light + Dark md & sm title plaque preview + raw mini icon tile
 */
function WorkshopReviewInspector({ item, copy, zh, avatar }: {
    item: PointsShopItemDef;
    copy: HonorCopy;
    zh: boolean;
    avatar: Avatar;
}) {
    const text = useText();
    const { tokens } = text;
    const itemName = zh ? item.nameZh : item.nameEn;
    const bannerBlob = useHonorAssetUrl(item.kind === 'banner' ? item.assetUrl : null);

    if (item.kind === 'banner' && isPublicBannerId(item.cosmeticId)) {
        return (
            <View testID={`workshop-review-preview-${item.id}`} style={{ gap: 8 }}>
                <Pressable
                    testID={`workshop-review-zoom-banner-${item.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`${copy.workshopRawBanner} · ${copy.workshopZoomRaw}`}
                    disabled={!bannerBlob}
                    onPress={() => { if (bannerBlob) openImagePreview(bannerBlob, itemName); }}
                    style={({ pressed }) => ({
                        width: '100%',
                        borderRadius: tokens.radius.control,
                        borderWidth: 1,
                        borderColor: tokens.border,
                        overflow: 'hidden',
                        opacity: pressed ? 0.85 : 1,
                    })}
                >
                    <ProfileBannerArt
                        bannerId={item.cosmeticId}
                        assetUrl={item.assetUrl}
                        responsive={{ aspectRatio: 15 / 4 }}
                        testID={`workshop-review-banner-${item.id}`}
                    />
                </Pressable>
                {item.assetUrl ? (
                    <Text style={text.meta}>{copy.workshopZoomRaw}</Text>
                ) : null}
            </View>
        );
    }

    if (item.kind === 'frame') {
        const frameScale = typeof item.frameScale === 'number' && Number.isFinite(item.frameScale) ? item.frameScale : CUSTOM_FRAME_SCALE.fallback;
        const frameOffsetY = typeof item.frameOffsetY === 'number' && Number.isFinite(item.frameOffsetY) ? item.frameOffsetY : CUSTOM_FRAME_OFFSET.fallback;
        const previewOverride = item.assetUrl ? { assetUrl: item.assetUrl, frameScale, frameOffsetY } : undefined;
        return (
            <View testID={`workshop-review-preview-${item.id}`} style={{ gap: 8 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                    <View
                        style={{
                            flexGrow: 1,
                            flexBasis: 240,
                            minHeight: 164,
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-evenly',
                            paddingVertical: 18,
                            paddingHorizontal: 12,
                            borderRadius: tokens.radius.control,
                            borderWidth: 1,
                            borderColor: tokens.border,
                            backgroundColor: tokens.inputBg,
                            overflow: 'visible',
                        }}
                    >
                        {[84, 44, 28].map((size) => (
                            <View key={size} style={{ alignItems: 'center', gap: 6, overflow: 'visible' }}>
                                <MemberFramedAvatar
                                    name={avatar.name}
                                    avatarUrl={avatar.avatarUrl}
                                    size={size}
                                    frameId={item.cosmeticId}
                                    previewOverride={previewOverride}
                                    testID={`workshop-review-frame-${item.id}-${size}`}
                                />
                                <Text style={text.meta}>{`${size}px`}</Text>
                            </View>
                        ))}
                    </View>
                    <RawAssetTile
                        testID={`workshop-review-raw-frame-${item.id}`}
                        assetUrl={item.assetUrl}
                        label={copy.workshopRawFrame}
                        zoomHint={copy.workshopZoomRaw}
                        aspectRatio={1}
                    />
                </View>
                <Text testID={`workshop-review-params-${item.id}`} style={text.meta}>
                    {copy.workshopFrameParams(frameScale, frameOffsetY)}
                </Text>
            </View>
        );
    }

    if (item.kind === 'bubble') {
        const tintKey = item.bubbleTint ?? 'auto';
        const scrim = clampBubbleScrim(item.bubbleScrim);
        const scrimPct = Math.round(scrim * 100);
        return (
            <View testID={`workshop-review-preview-${item.id}`} style={{ gap: 8 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {(['light', 'dark'] as const).map((scheme) => (
                        <View
                            key={scheme}
                            style={{
                                flexGrow: 1,
                                flexBasis: 220,
                                minWidth: 0,
                                gap: 6,
                                padding: 12,
                                borderRadius: tokens.radius.control,
                                borderWidth: 1,
                                borderColor: tokens.border,
                                backgroundColor: BUBBLE_PREVIEW_CANVAS[scheme],
                            }}
                        >
                            <Text style={[text.meta, { color: BUBBLE_TINT_PALETTES[tintKey][scheme].proseText, opacity: 0.7 }]}>
                                {scheme === 'light' ? copy.workshopPreviewLight : copy.workshopPreviewDark}
                            </Text>
                            <View style={{ alignItems: 'flex-end', overflow: 'visible' }}>
                                <UserMessageBubbleShell
                                    testID={scheme === 'light' ? 'shop-bubble-preview' : `workshop-review-bubble-dark-${item.id}`}
                                    forceScheme={scheme}
                                    bubble={{
                                        bubbleId: item.cosmeticId,
                                        assetUrl: item.assetUrl,
                                        stickerAssetUrl: item.stickerAssetUrl,
                                        tint: tintKey,
                                        scrim,
                                    }}
                                    style={{ maxWidth: '100%', borderRadius: 16, borderWidth: 1, overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 10 }}
                                >
                                    <Text style={{ fontSize: 13, lineHeight: 19, color: BUBBLE_TINT_PALETTES[tintKey][scheme].proseText, ...Typography.default() }}>
                                        {copy.workshopBubbleSample}
                                    </Text>
                                </UserMessageBubbleShell>
                            </View>
                        </View>
                    ))}
                </View>
                {(item.assetUrl || item.stickerAssetUrl) ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                        <RawAssetTile
                            testID={`workshop-review-raw-bg-${item.id}`}
                            assetUrl={item.assetUrl}
                            label={copy.workshopRawBg}
                            zoomHint={copy.workshopZoomRaw}
                            aspectRatio={2.5}
                        />
                        <RawAssetTile
                            testID={`workshop-review-raw-sticker-${item.id}`}
                            assetUrl={item.stickerAssetUrl}
                            label={copy.workshopRawSticker}
                            zoomHint={copy.workshopZoomRaw}
                            aspectRatio={1}
                        />
                    </View>
                ) : null}
                <Text testID={`workshop-review-params-${item.id}`} style={text.meta}>
                    {copy.workshopBubbleParams(tintKey, scrimPct)}
                </Text>
            </View>
        );
    }

    if (item.kind === 'shell_skin') {
        const config = item.shellSkinConfig;
        const broken = shellSkinIssues(config).length > 0;
        const ratio = config && !broken ? Math.min(lowestShellSkinContrast(config.light), lowestShellSkinContrast(config.dark)) : 0;
        const file = (name: string | null | undefined) => (name ? `/v1/lmc/honors/assets/${name}` : null);
        return (
            <View testID={`workshop-review-preview-${item.id}`} style={{ gap: 8 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {(['light', 'dark'] as const).map((scheme) => (
                        <View key={scheme} style={{ flexGrow: 1, flexBasis: 280, minWidth: 0, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border, overflow: 'hidden' }}>
                            <MiniShellPreview testID={`workshop-review-shell-${scheme}-${item.id}`} config={config} scheme={scheme} />
                        </View>
                    ))}
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                    <RawAssetTile testID={`workshop-review-raw-bg-${item.id}`} assetUrl={file(config?.backgroundImageFile)} label={t('lmc.shellSkin.picture')} zoomHint={copy.workshopZoomRaw} aspectRatio={1.6} />
                    <RawAssetTile testID={`workshop-review-raw-sticker-${item.id}`} assetUrl={file(config?.cornerStickerFile)} label={t('lmc.shellSkin.sticker')} zoomHint={copy.workshopZoomRaw} aspectRatio={1} />
                </View>
                <Text testID={`workshop-review-params-${item.id}`} style={[text.meta, broken && { color: tokens.tones.danger.fg }]}>
                    {broken ? t('lmc.shellSkin.fallback') : t('lmc.shellSkin.lowestContrast', { ratio: (Math.floor(ratio * 10) / 10).toFixed(1) })}
                </Text>
            </View>
        );
    }

    const titleZh = item.titleZh || item.nameZh;
    const titleEn = item.titleEn || item.nameEn;
    const titleLabel = zh ? titleZh : titleEn;
    return (
        <View testID={`workshop-review-preview-${item.id}`} style={{ gap: 8 }}>
            <TitleDualPreview testID={`workshop-review-title-${item.id}`} titleId={item.cosmeticId} label={titleLabel} titleStyle={shopTitleStyle(item)} />
            {item.stickerAssetUrl ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <RawAssetTile
                        testID={`workshop-review-raw-sticker-${item.id}`}
                        assetUrl={item.stickerAssetUrl}
                        label={copy.workshopRawIcon}
                        zoomHint={copy.workshopZoomRaw}
                        aspectRatio={1}
                    />
                </View>
            ) : null}
            <Text testID={`workshop-review-params-${item.id}`} style={text.meta}>
                {copy.workshopTitlePreview(titleZh, titleEn)}
            </Text>
            <Text testID={`workshop-review-style-${item.id}`} style={text.meta}>
                {copy.workshopTitleStyle(
                    copy.titlePalettes[item.titlePalette ?? 'auto'] ?? copy.titlePalettes.auto,
                    copy.titleEffects[item.titleEffect ?? 'none'] ?? copy.titleEffects.none,
                    item.stickerAssetUrl ? copy.titleIconSides[item.titleIconPosition ?? 'left'] : null,
                )}
            </Text>
        </View>
    );
}

/**
 * A member's own Creative Workshop: what their submissions earned, how to submit one, and each
 * submission with its review state. Withdrawing asks twice, because a published item leaves the shelf.
 */
export function MyWorkshopPanel({ myHonors, copy, zh, run, avatar }: {
    myHonors: MyHonorsResponse;
    copy: HonorCopy;
    zh: boolean;
    run: (action: () => Promise<unknown>) => Promise<unknown>;
    avatar: Avatar;
}) {
    const text = useText();
    const [confirming, setConfirming] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState<string | null>(null);
    const items = myHonors.myWorkshopItems ?? [];
    const totals = workshopTotals(items);
    const terms = workshopRoyaltyTerms(myHonors.workshopRules);
    // The wallet is the ledger; the per-item sum covers a server that does not send it yet.
    const royalty = myHonors.wallet.royaltyPoints ?? totals.royalty;

    const withdraw = async (id: string) => {
        if (busy) return;
        if (confirming !== id) { setConfirming(id); return; }
        setConfirming(null);
        setBusy(id);
        await run(async () => {
            await withdrawMyWorkshopItem(id);
            await refreshMyHonors();
        });
        setBusy(null);
    };

    return (
        <SettingsCard testID="community-my-workshop">
            <View style={{ gap: 2 }}>
                <Text accessibilityRole="header" style={text.title}>{copy.myWorkshop}</Text>
                <Text testID="community-my-workshop-guide" style={text.meta}>{copy.myWorkshopGuide(terms.percent, terms.royalties.join(' / '))}</Text>
            </View>
            <View style={{ flexDirection: 'row' }}>
                <SettingsButton testID="community-my-workshop-new-skin" size="sm" icon="color-palette-outline" label={t('lmc.shellSkin.create')} onPress={openShellSkinCreator} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24 }}>
                {([['royalty', copy.workshopTotalRoyalty, royalty], ['sales', copy.workshopTotalSales, totals.sales]] as const).map(([key, label, value]) => (
                    <View key={key} style={{ gap: 2 }}>
                        <Text style={text.meta}>{label}</Text>
                        <Text testID={`community-my-workshop-${key}`} style={text.figure}>{value}</Text>
                    </View>
                ))}
            </View>
            {items.length === 0 ? <Text testID="community-my-workshop-empty" style={text.meta}>{copy.myWorkshopEmpty}</Text> : null}
            {items.map((item) => {
                const status = item.reviewStatus ?? 'pending';
                const published = status === 'published';
                const asking = confirming === item.id;
                const revision = published ? item.pendingRevision ?? null : null;
                return (
                    <View key={item.id} testID={`community-my-workshop-${item.id}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                        <Thumb item={item} zh={zh} avatar={avatar} level={myHonors.highestTierLevel} />
                        <View style={{ flex: 1, minWidth: 140, gap: 4 }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                <Text numberOfLines={1} style={[text.body, { flexShrink: 1, ...Typography.default('semiBold') }]}>{zh ? item.nameZh : item.nameEn}</Text>
                                <SettingsBadge testID={`community-my-workshop-status-${item.id}`} tone={STATUS_TONE[status]} label={copy.workshopStatus[status]} />
                                <VersionBadge item={item} copy={copy} testID={`community-my-workshop-version-${item.id}`} />
                                {revision ? (
                                    <SettingsBadge
                                        testID={`community-my-workshop-revision-${item.id}`}
                                        tone={STATUS_TONE[revision.reviewStatus]}
                                        label={revision.reviewStatus === 'pending' ? copy.revisionPending(revision.targetVersion) : copy.revisionRejected(revision.targetVersion)}
                                    />
                                ) : null}
                            </View>
                            <Text numberOfLines={2} style={text.meta}>
                                {[copy.kinds[item.kind], copy.cost(item.cost), ...(published ? [copy.workshopItemStats(item.salesCount ?? 0, item.totalRoyaltyPaid ?? 0)] : [])].join(' · ')}
                            </Text>
                            {status === 'rejected' && item.rejectionNote ? (
                                <Text testID={`community-my-workshop-note-${item.id}`} style={[text.meta, { color: text.tokens.tones.danger.fg }]}>{copy.workshopRejectedNote(item.rejectionNote)}</Text>
                            ) : null}
                            {revision?.reviewStatus === 'rejected' && revision.rejectionNote ? (
                                <Text testID={`community-my-workshop-revision-note-${item.id}`} style={[text.meta, { color: text.tokens.tones.danger.fg }]}>{copy.workshopRejectedNote(revision.rejectionNote)}</Text>
                            ) : null}
                        </View>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            {workshopVersionOf(item) !== null ? (
                                <SettingsButton testID={`community-my-workshop-versions-${item.id}`} size="sm" label={copy.versions} disabled={Boolean(busy)} onPress={() => openWorkshopVersions(item)} />
                            ) : null}
                            <SettingsButton
                                testID={`community-my-workshop-withdraw-${item.id}`}
                                size="sm"
                                variant={asking ? 'danger' : 'secondary'}
                                label={asking ? (published ? copy.confirmWorkshopUnlist : copy.confirmWorkshopWithdraw) : (published ? copy.workshopUnlist : copy.workshopWithdraw)}
                                loading={busy === item.id}
                                disabled={Boolean(busy)}
                                onPress={() => { void withdraw(item.id); }}
                            />
                            {asking ? <SettingsButton testID={`community-my-workshop-keep-${item.id}`} size="sm" variant="ghost" label={copy.cancel} onPress={() => setConfirming(null)} /> : null}
                        </View>
                    </View>
                );
            })}
        </SettingsCard>
    );
}

/**
 * Admin only: member submissions waiting for a decision. Renders full-width, uncropped previews
 * plus raw asset click-to-zoom inspection so moderators see every detail before approving.
 */
export function WorkshopReviewQueue({ items, busy, run, copy, zh, avatar }: {
    items: readonly PointsShopItemDef[];
    /** Another admin action is running. */
    busy: boolean;
    run: (action: () => Promise<unknown>) => Promise<unknown>;
    copy: HonorCopy;
    zh: boolean;
    avatar: Avatar;
}) {
    const text = useText();
    const { tokens } = text;
    const [rejecting, setRejecting] = React.useState<string | null>(null);
    const [note, setNote] = React.useState('');
    const stopRejecting = () => { setRejecting(null); setNote(''); };

    return (
        <SettingsCard testID="workshop-review-queue">
            <Text accessibilityRole="header" style={text.title}>{copy.workshopQueue(items.length)}</Text>
            {items.length === 0 ? <Text testID="workshop-review-empty" style={text.meta}>{copy.workshopQueueEmpty}</Text> : null}
            {items.map((live) => {
                // A new version of a live item is judged by its own artwork and words, never the live ones.
                const revision = revisionInReview(live);
                const item = revision ? withWorkshopSnapshot(live, revision) : live;
                // Names what was looked at, so a change made meanwhile is refused instead of waved through.
                const seen = revision ? revision.updatedAt : live.updatedAt;
                const expected = typeof seen === 'number' ? { expectedUpdatedAt: seen } : {};
                const asking = rejecting === item.id;
                const royalty = item.royaltyPerSale ?? Math.round(item.cost * (item.royaltyRate ?? FALLBACK_RULES.percent / 100));
                const primaryName = zh ? item.nameZh : item.nameEn;
                const secondaryName = zh ? (item.nameEn && item.nameEn !== item.nameZh ? item.nameEn : '') : (item.nameZh && item.nameZh !== item.nameEn ? item.nameZh : '');
                const desc = (zh ? item.descriptionZh : item.descriptionEn) || item.descriptionZh || item.descriptionEn || '';
                const badgeText = zh ? item.badgeTextZh : item.badgeTextEn;
                return (
                    <View key={item.id} testID={`workshop-review-${item.id}`} style={{ gap: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: tokens.border }}>
                        <View style={{ gap: 4 }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                <Text numberOfLines={2} style={[text.body, { ...Typography.default('semiBold') }]}>
                                    {secondaryName ? `${primaryName} · ${secondaryName}` : primaryName}
                                </Text>
                                {revision ? (
                                    <SettingsBadge testID={`workshop-review-update-${item.id}`} tone="accent" icon="git-compare-outline" label={copy.revisionUpdate(live.version ?? 1, revision.targetVersion)} />
                                ) : null}
                                {badgeText ? <SettingsBadge label={badgeText} /> : null}
                            </View>
                            {revision ? <Text testID={`workshop-review-live-hint-${item.id}`} style={text.meta}>{copy.revisionLiveHint}</Text> : null}
                            {revision?.changeNote ? <Text testID={`workshop-review-change-${item.id}`} style={[text.meta, { color: tokens.theme.colors.text }]}>{copy.revisionNote(revision.changeNote)}</Text> : null}
                            <Text testID={`workshop-review-author-${item.id}`} numberOfLines={1} style={text.meta}>
                                {[item.creatorName || copy.workshopAuthorUnknown, item.creatorDepartment].filter(Boolean).join(' · ')}
                            </Text>
                            <Text testID={`workshop-review-pricing-${item.id}`} style={text.meta}>{[copy.kinds[item.kind], copy.workshopPricing(item.cost, royalty)].join(' · ')}</Text>
                            {desc ? (
                                <Text testID={`workshop-review-desc-${item.id}`} style={text.meta}>{desc}</Text>
                            ) : null}
                        </View>
                        <WorkshopReviewInspector item={item} copy={copy} zh={zh} avatar={avatar} />
                        {asking ? (
                            <TextInput
                                testID={`workshop-review-note-${item.id}`}
                                accessibilityLabel={copy.workshopRejectReason}
                                placeholder={copy.workshopRejectReason}
                                placeholderTextColor={tokens.theme.colors.textSecondary}
                                value={note}
                                onChangeText={setNote}
                                maxLength={200}
                                editable={!busy}
                                style={{ minHeight: 36, paddingHorizontal: 10, paddingVertical: 8, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.inputBg, fontSize: 13, lineHeight: 18, color: tokens.theme.colors.text, ...Typography.default() }}
                            />
                        ) : null}
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            {asking ? null : (
                                <SettingsButton
                                    testID={`workshop-approve-${item.id}`}
                                    size="sm"
                                    variant="primary"
                                    icon="checkmark"
                                    label={copy.workshopApprove}
                                    disabled={busy}
                                    onPress={() => {
                                        void run(() => adminReviewWorkshopItem(item.id, {
                                            decision: 'approve',
                                            ...expected,
                                        }));
                                    }}
                                />
                            )}
                            <SettingsButton
                                testID={`workshop-reject-${item.id}`}
                                size="sm"
                                variant={asking ? 'danger' : 'secondary'}
                                label={asking ? copy.confirmWorkshopReject : copy.workshopReject}
                                disabled={busy}
                                onPress={() => {
                                    if (!asking) { setRejecting(item.id); setNote(''); return; }
                                    const reason = note.trim();
                                    stopRejecting();
                                    void run(() => adminReviewWorkshopItem(item.id, {
                                        decision: 'reject',
                                        ...(reason ? { note: reason } : {}),
                                        ...expected,
                                    }));
                                }}
                            />
                            {asking ? <SettingsButton testID={`workshop-reject-cancel-${item.id}`} size="sm" variant="ghost" label={copy.cancel} onPress={stopRejecting} /> : null}
                        </View>
                    </View>
                );
            })}
        </SettingsCard>
    );
}
