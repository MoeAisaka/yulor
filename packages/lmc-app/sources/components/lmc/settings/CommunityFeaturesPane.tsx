import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiSettingsFont, uiSpace, uiStableGutter } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { usePaneMotion } from '@/hooks/usePaneMotion';
import {
    isCustomAvatarFrameId,
    isIllustratedShopBubbleId,
    isIllustratedShopFrameId,
    isCustomShopFrameId,
    isHonorFrameId,
    isPublicBannerId,
    isShopFrameId,
    resolveHonorBadgeMeta,
    seasonalPreferenceToPublicFrameId,
    type MyHonorBubbleItem,
    type MyHonorTitleItem,
    type MyHonorsResponse,
    type MyPointsShopItem,
    type PointsShopItemKind,
    type PublicBannerId,
    type UpdateMyCosmeticsInput,
} from '@/sync/apiHonors';
import { purchasePointsShopItem, refreshMyHonors, saveMyHonorCosmetics, useHonorDirectory } from '@/sync/useMemberHonors';
import { SEASONAL_SKIN_CATALOG, type SeasonalSkinPreference } from '@/utils/lmc/seasonalSkin';
import { playListSwap } from '@/utils/lmc/sessionListMotion';
import { HonorBadgePill, HonorBadgeTile } from '../honors/HonorBadgePill';
import { honorCopy, honorZh, type HonorCopy } from '../honors/honorCopy';
import { HonorTitleBadge } from '../honors/HonorTitleBadge';
import { ILLUSTRATED_BUBBLE_PALETTES } from '../honors/honorFramePalettes';
import { illustratedPendantBox } from '../honors/honorIllustratedAssets';
import { illustratedPreviewFit } from '../honors/ShopItemPreview';
import { MemberFramedAvatar } from '../honors/MemberFramedAvatar';
import { ProfileBannerArt } from '../honors/ProfileBannerArt';
import { PersonalCustomShop, type PersonalCustomKind } from '../honors/PersonalCustomShop';
import { takeRequestedCommunityTab } from '../honors/communityTabRequest';
import { openMemberMiniProfile } from '../honors/MemberIdentityChip';
import { MyWorkshopPanel } from '../honors/WorkshopPanels';
import { openPointsLedger, openPointsTransfer } from '../honors/PointsTransfer';
import { VersionChip } from '../honors/WorkshopVersions';
import { ShellSkinResetBar } from '../honors/ShellSkinResetBar';
import { ShopItemPreview } from '../honors/ShopItemPreview';
import { UserMessageBubbleShell } from '../honors/UserMessageBubbleShell';
import { AdminCustomShopSection } from './AdminCustomShopSection';
import { AdminSpecialMedalsSection } from './AdminSpecialMedalsSection';
import { usePaneInset } from './flatSettings';
import { useHolidayFrames, useOwnTierAvatar } from './holidayFrameState';
import { useAccountAvatarUpload } from './useAccountAvatarUpload';
import { SettingsBadge, SettingsBanner, SettingsButton, SettingsCard, SettingsSegmentedControl, useSettingsTokens } from './settingsPrimitives';

export type CommunityTab = 'wardrobe' | 'badges' | 'shop' | 'admin';

type Save = (input: UpdateMyCosmeticsInput) => Promise<void>;

/**
 * The community hub: frame wardrobe, badge showcase, points shop and, for admins,
 * the feature switches, points shop studio and special medals. Feature flags decide which parts show.
 */
export function CommunityFeaturesPane({ initialTab = 'wardrobe', showAdminTab = true }: {
    initialTab?: CommunityTab;
    /** Off where the pane is embedded for members only, such as inside the leaderboard. */
    showAdminTab?: boolean;
}) {
    const inset = usePaneInset();
    const tokens = useSettingsTokens();
    const zh = honorZh();
    const copy = honorCopy(zh);
    const { myHonors, directory, communityConfig, supported } = useHonorDirectory();
    const holiday = useHolidayFrames();
    const [requested, setTab] = React.useState<CommunityTab>(() => takeRequestedCommunityTab() ?? initialTab);
    const [failed, setFailed] = React.useState<string | null>(null);
    const [width, setWidth] = React.useState(0);
    React.useEffect(() => { setTab(initialTab); }, [initialTab]);

    React.useEffect(() => { void refreshMyHonors(); }, []);

    const canManage = Boolean(myHonors?.canManage ?? directory?.viewer.canManage);
    const tabs: Array<{ value: CommunityTab; label: string }> = [
        { value: 'wardrobe', label: copy.tabWardrobe },
        ...(communityConfig.honorsEnabled ? [{ value: 'badges' as const, label: copy.tabBadges }] : []),
        ...(communityConfig.honorsEnabled && communityConfig.pointsShopEnabled ? [{ value: 'shop' as const, label: copy.tabShop }] : []),
        ...(canManage && showAdminTab ? [{ value: 'admin' as const, label: copy.tabAdmin }] : []),
    ];
    const tab = tabs.some((item) => item.value === requested) ? requested : 'wardrobe';

    const paneMotion = usePaneMotion(tab, tabs.map((item) => item.value));

    const run = React.useCallback(async (action: () => Promise<unknown>) => {
        setFailed(null);
        try {
            await action();
        } catch (error) {
            setFailed(error instanceof Error && error.message ? error.message : honorCopy().failed);
        }
    }, []);
    const save: Save = React.useCallback((input) => run(() => saveMyHonorCosmetics(input)), [run]);

    return (
        <ScrollView
            testID="community-features-pane"
            style={[{ flex: 1 }, Platform.OS === 'web' ? uiStableGutter : null]}
            contentContainerStyle={{ paddingVertical: uiSpace.lg, paddingHorizontal: inset }}
        >
            <View
                style={{ gap: uiSpace.lg }}
                onLayout={(event) => {
                    const next = Math.round(event.nativeEvent.layout.width);
                    if (next > 0) setWidth(next);
                }}
            >
                <Hero myHonors={myHonors} preference={holiday.preference} copy={copy} zh={zh} />
                {!supported ? <SettingsBanner tone="warning" icon="cloud-offline-outline" message={copy.unsupported} testID="community-unsupported" /> : null}
                {!communityConfig.honorsEnabled ? <SettingsBanner icon="eye-off-outline" message={copy.honorsOff} testID="community-honors-off" /> : null}
                {failed ? <SettingsBanner tone="danger" icon="alert-circle-outline" message={failed} testID="community-error" /> : null}
                {tabs.length > 1 ? (
                    <SettingsSegmentedControl testID="community-tabs" testIDPrefix="community-tab" role="tab" scrollable value={tab} options={tabs} onChange={setTab} />
                ) : null}
                <View key={tab} testID={`community-pane-${tab}`} {...paneMotion} style={{ gap: uiSpace.lg }}>
                {tab === 'wardrobe' ? (
                    <Wardrobe myHonors={myHonors} holiday={holiday} save={save} copy={copy} zh={zh} width={width} />
                ) : null}
                {tab !== 'wardrobe' && tab !== 'admin' && !myHonors ? (
                    <SettingsBanner icon="time-outline" message={copy.loadingPane} action={<SettingsButton size="sm" label={copy.retry} onPress={() => { void refreshMyHonors(); }} />} />
                ) : null}
                {tab === 'badges' && myHonors ? <BadgeShowcase myHonors={myHonors} save={save} copy={copy} zh={zh} width={width} /> : null}
                {tab === 'shop' && myHonors ? <PointsShop myHonors={myHonors} run={run} save={save} copy={copy} zh={zh} width={width} /> : null}
                {tab === 'admin' ? <AdminSpecialMedalsSection><AdminCustomShopSection /></AdminSpecialMedalsSection> : null}
                </View>
                <View style={{ height: tokens.radius.card }} />
            </View>
        </ScrollView>
    );
}

function Heading({ title, hint }: { title: string; hint?: string }) {
    const { theme } = useSettingsTokens();
    return (
        <View style={{ gap: 2 }}>
            <Text accessibilityRole="header" style={{ ...uiSettingsFont.item, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
            {hint ? <Text style={{ ...uiSettingsFont.meta, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
        </View>
    );
}

/** The signed-in member as others see them right now. */
function Hero({ myHonors, preference, copy, zh }: { myHonors: MyHonorsResponse | null; preference: SeasonalSkinPreference; copy: HonorCopy; zh: boolean }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const own = useOwnTierAvatar();
    const { directory, communityConfig } = useHonorDirectory();
    const upload = useAccountAvatarUpload();
    const cosmetics = myHonors?.cosmetics;
    const frameId = cosmetics && isCustomAvatarFrameId(cosmetics.frameId) ? cosmetics.frameId : seasonalPreferenceToPublicFrameId(preference);
    const badge = communityConfig.honorsEnabled && cosmetics?.featuredBadgeId ? resolveHonorBadgeMeta(cosmetics.featuredBadgeId, directory) : null;
    const name = (myHonors && directory?.members[myHonors.accountId]?.displayName) || own.fallbackInitial;
    // A tall illustrated pendant reaches well past the avatar; the extra room keeps it inside the card.
    const pendant = communityConfig.honorsEnabled && isIllustratedShopFrameId(frameId) ? illustratedPendantBox(frameId, 56) : null;
    const pendantRoom = pendant
        ? { paddingTop: Math.max(8, Math.ceil(-pendant.top) - 12), paddingBottom: Math.max(8, Math.ceil(pendant.top + pendant.size - 56) - 12), paddingHorizontal: Math.max(8, Math.ceil(-pendant.left) - 12) }
        : null;
    return (
        <SettingsCard padded={false} testID="community-hero">
            {cosmetics?.bannerId && isPublicBannerId(cosmetics.bannerId) && communityConfig.honorsEnabled
                ? <ProfileBannerArt bannerId={cosmetics.bannerId} assetUrl={cosmetics.bannerAssetUrl ?? myHonors?.customSlots?.customBanner?.assetUrl} responsive={{ aspectRatio: 15 / 4 }} testID="community-hero-banner" />
                : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16, padding: 16 }}>
                <View style={[{ padding: 8 }, pendantRoom]}>
                    <Pressable
                        testID="community-hero-avatar-change"
                        interaction="none"
                        accessibilityRole="button"
                        accessibilityLabel={copy.changeAvatar}
                        accessibilityState={{ busy: upload.busy }}
                        disabled={upload.busy}
                        onPress={() => { void upload.pickAvatar(); }}
                        style={{ width: 56, height: 56, borderRadius: 999, overflow: 'visible', opacity: upload.busy ? 0.6 : 1 }}
                    >
                    <MemberFramedAvatar
                        name={name}
                        avatarUrl={own.avatarUrl}
                        level={myHonors?.highestTierLevel ?? 1}
                        size={56}
                        frameId={frameId}
                        honorsEnabled={communityConfig.honorsEnabled}
                        holidayFramesEnabled={communityConfig.holidayFramesEnabled}
                        testID="community-hero-avatar"
                    />
                        {/* Above the frame art, which leaves this corner clear. */}
                        <View pointerEvents="none" style={{ position: 'absolute', right: -4, bottom: -4, width: 24, height: 24, borderRadius: 12, zIndex: 3, alignItems: 'center', justifyContent: 'center', backgroundColor: tokens.accent, borderWidth: 2, borderColor: colors.surface }}>
                            <Ionicons name="camera" size={12} color={tokens.onAccent} />
                        </View>
                    </Pressable>
                </View>
                <View style={{ flex: 1, minWidth: 160, gap: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Text numberOfLines={1} style={{ ...uiSettingsFont.page, color: colors.text, ...Typography.default('semiBold') }}>{name}</Text>
                        {badge ? <HonorBadgePill look={badge} label={zh ? badge.nameZh : badge.nameEn} /> : null}
                    </View>
                    {communityConfig.honorsEnabled && cosmetics?.title ? (
                        <HonorTitleBadge testID="community-hero-title" titleId={cosmetics.title.id} label={zh ? cosmetics.title.zh : cosmetics.title.en} titleStyle={cosmetics.title} />
                    ) : (
                        <Text style={{ ...uiSettingsFont.body, color: colors.textSecondary, ...Typography.default() }}>{copy.heroPreview}</Text>
                    )}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 4 }}>
                        <SettingsButton testID="community-hero-change-avatar" size="sm" icon="camera-outline" label={copy.changeAvatar} loading={upload.busy} disabled={upload.busy} onPress={() => { void upload.pickAvatar(); }} />
                        {myHonors && communityConfig.pointsShopEnabled && communityConfig.honorsEnabled ? (
                            <SettingsBadge tone="accent" icon="wallet-outline" label={copy.wallet(myHonors.wallet.availablePoints)} testID="community-hero-wallet" />
                        ) : null}
                    </View>
                </View>
            </View>
        </SettingsCard>
    );
}

function columnsFor(width: number, min: number, max: number, least: number) {
    return Math.max(least, Math.min(max, Math.floor((width || min * 2) / min)));
}

function Grid({ width, min, max, least = 2, children, testID }: { width: number; min: number; max: number; least?: number; children: React.ReactNode; testID?: string }) {
    const columns = columnsFor(width, min, max, least);
    const item = width > 0 ? Math.floor((width - (columns - 1) * 10) / columns) : undefined;
    return (
        <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {React.Children.map(children, (child) => <View style={{ width: item ?? (least > 1 ? '47%' : '100%') }}>{child}</View>)}
        </View>
    );
}

function Tile({ testID, label, hint, selected, locked, onPress, children }: {
    testID: string;
    label: string;
    hint?: string;
    selected: boolean;
    locked?: boolean;
    onPress: () => void;
    children: React.ReactNode;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected, disabled: locked }}
            accessibilityLabel={[label, hint].filter(Boolean).join(', ')}
            disabled={locked}
            onPress={onPress}
            style={{
                flex: 1,
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 12,
                borderRadius: tokens.radius.card,
                borderWidth: 1,
                borderColor: selected ? tokens.accent : tokens.border,
                backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
                opacity: locked ? 0.55 : 1,
            }}
        >
            <View style={{ height: 84, alignItems: 'center', justifyContent: 'center' }}>{children}</View>
            <Text numberOfLines={2} style={{ ...uiSettingsFont.body, color: colors.text, textAlign: 'center', ...Typography.default('semiBold') }}>{label}</Text>
            {hint ? <Text numberOfLines={3} style={{ ...uiSettingsFont.meta, color: colors.textSecondary, textAlign: 'center', ...Typography.default() }}>{hint}</Text> : null}
        </Pressable>
    );
}

function Wardrobe({ myHonors, holiday, save, copy, zh, width }: {
    myHonors: MyHonorsResponse | null;
    holiday: ReturnType<typeof useHolidayFrames>;
    save: Save;
    copy: HonorCopy;
    zh: boolean;
    width: number;
}) {
    const own = useOwnTierAvatar();
    const { communityConfig } = useHonorDirectory();
    const serverFrame = myHonors?.cosmetics.frameId;
    const current = isCustomAvatarFrameId(serverFrame) && communityConfig.honorsEnabled ? serverFrame : seasonalPreferenceToPublicFrameId(holiday.preference);
    const level = myHonors?.highestTierLevel ?? 1;

    const select = (frameId: string) => {
        // The local holiday preference answers in the same frame; the server copy follows.
        if (frameId === 'auto' || frameId === 'off') holiday.select(frameId);
        else if (frameId.startsWith('seasonal:')) holiday.select(frameId.slice('seasonal:'.length) as SeasonalSkinPreference);
        if (myHonors) void save({ frameId });
    };
    const preview = (frameId: string, testID: string) => {
        // An illustrated pendant is drawn whole: the avatar shrinks until the drawing fits the tile.
        const fit = isIllustratedShopFrameId(frameId) ? illustratedPreviewFit(frameId, 72, 48) : null;
        const avatar = (
            <MemberFramedAvatar
                name={own.fallbackInitial}
                avatarUrl={own.avatarUrl}
                level={level}
                size={fit ? fit.size : 48}
                frameId={frameId}
                testID={testID}
            />
        );
        return fit ? (
            <View style={{ height: 72, alignItems: 'center', justifyContent: 'center' }}>
                <View style={{ transform: [{ translateY: fit.shift }] }}>{avatar}</View>
            </View>
        ) : avatar;
    };
    const frameTile = (frameId: string, label: string, hint: string | undefined, locked: boolean) => (
        <Tile
            key={frameId}
            testID={`community-frame-${frameId}`}
            label={label}
            hint={current === frameId ? copy.equipped : hint}
            selected={current === frameId}
            locked={locked}
            onPress={() => select(frameId)}
        >
            {preview(frameId, `community-frame-preview-${frameId}`)}
        </Tile>
    );

    const honorFrames = communityConfig.honorsEnabled ? (myHonors?.honorFrames ?? []).filter((frame) => isHonorFrameId(frame.id)) : [];
    const shopFrames = communityConfig.honorsEnabled
        ? (myHonors?.shopItems ?? []).filter((item) => item.kind === 'frame' && item.owned && (isShopFrameId(item.cosmeticId) || isCustomShopFrameId(item.cosmeticId)))
        : [];

    return (
        <View style={{ gap: uiSpace.lg }}>
            <View style={{ gap: uiSpace.sm }}>
                <Heading title={copy.modeTitle} />
                <Grid width={width} min={200} max={2}>
                    <Tile testID="community-frame-auto" label={copy.modeAuto} hint={copy.modeAutoHint} selected={current === 'auto'} onPress={() => select('auto')}>
                        {preview('auto', 'community-frame-preview-auto')}
                    </Tile>
                    <Tile testID="community-frame-off" label={copy.modeOff} hint={copy.modeOffHint} selected={current === 'off'} onPress={() => select('off')}>
                        {preview('off', 'community-frame-preview-off')}
                    </Tile>
                </Grid>
            </View>
            {honorFrames.length > 0 ? (
                <View style={{ gap: uiSpace.sm }}>
                    <Heading title={copy.honorFrames} />
                    <Grid width={width} min={150} max={5} testID="community-honor-frames">
                        {honorFrames.map((frame) => frameTile(
                            frame.id,
                            zh ? frame.nameZh : frame.nameEn,
                            frame.unlocked ? undefined : `${copy.locked} · ${zh ? frame.unlockHintZh : frame.unlockHintEn}`,
                            !frame.unlocked,
                        ))}
                    </Grid>
                </View>
            ) : null}
            {communityConfig.honorsEnabled && myHonors ? (
                <View style={{ gap: uiSpace.sm }}>
                    <Heading title={copy.shopFrames} hint={shopFrames.length === 0 ? copy.shopFramesEmpty : undefined} />
                    {shopFrames.length > 0 ? (
                        <Grid width={width} min={150} max={5} testID="community-shop-frames">
                            {shopFrames.map((item) => frameTile(item.cosmeticId, zh ? item.nameZh : item.nameEn, undefined, false))}
                        </Grid>
                    ) : null}
                </View>
            ) : null}
            <View style={{ gap: uiSpace.sm }}>
                <Heading title={copy.holidayFrames} hint={communityConfig.holidayFramesEnabled ? undefined : copy.holidayOff} />
                {communityConfig.holidayFramesEnabled ? (
                    <Grid width={width} min={130} max={6} testID="community-holiday-frames">
                        {SEASONAL_SKIN_CATALOG.map((meta) => frameTile(`seasonal:${meta.id}`, zh ? meta.nameZh : meta.nameEn, undefined, false))}
                    </Grid>
                ) : null}
            </View>
        </View>
    );
}

function Chip({ testID, label, selected, order, onPress }: { testID: string; label: string; selected: boolean; order?: number; onPress: () => void }) {
    const tokens = useSettingsTokens();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={order ? `${order}. ${label}` : label}
            onPress={onPress}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                minHeight: 32,
                paddingHorizontal: 12,
                borderRadius: tokens.radius.pill,
                borderWidth: 1,
                borderColor: selected ? tokens.accent : tokens.border,
                backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
                maxWidth: '100%',
            }}
        >
            {selected ? <Ionicons name="checkmark" size={13} color={tokens.tones.accent.fg} /> : null}
            <Text numberOfLines={1} style={{ ...uiSettingsFont.body, color: tokens.theme.colors.text, flexShrink: 1, ...Typography.default() }}>
                {order ? `${order}. ${label}` : label}
            </Text>
        </Pressable>
    );
}

/** A banner is picked by its picture, so an uploaded one is recognisable at a glance. */
function BannerChoice({ bannerId, assetUrl, label, selected, onPress }: { bannerId: PublicBannerId; assetUrl?: string | null; label: string; selected: boolean; onPress: () => void }) {
    const tokens = useSettingsTokens();
    return (
        <Pressable
            testID={`community-banner-${bannerId}`}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={label}
            onPress={onPress}
            style={{ width: 152, maxWidth: '100%', borderRadius: tokens.radius.control, borderWidth: 1, borderColor: selected ? tokens.accent : tokens.border, backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg, overflow: 'hidden' }}
        >
            <ProfileBannerArt bannerId={bannerId} assetUrl={assetUrl} height={40} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 6 }}>
                {selected ? <Ionicons name="checkmark" size={13} color={tokens.tones.accent.fg} /> : null}
                <Text numberOfLines={1} style={{ ...uiSettingsFont.meta, color: tokens.theme.colors.text, flexShrink: 1, ...Typography.default() }}>{label}</Text>
            </View>
        </Pressable>
    );
}

/** A bubble is picked by a sample of itself. */
function BubbleChoice({ bubble, label, sample, selected, onPress }: { bubble: MyHonorBubbleItem; label: string; sample: string; selected: boolean; onPress: () => void }) {
    const tokens = useSettingsTokens();
    return (
        <Pressable
            testID={`community-bubble-${bubble.id}`}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={label}
            onPress={onPress}
            style={{ width: 176, maxWidth: '100%', gap: 6, padding: 8, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: selected ? tokens.accent : tokens.border, backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg }}
        >
            <View pointerEvents="none" style={{ alignItems: 'flex-end' }}>
                <UserMessageBubbleShell compact bubble={{ bubbleId: bubble.id, assetUrl: bubble.assetUrl, stickerAssetUrl: bubble.stickerAssetUrl, tint: bubble.bubbleTint, scrim: bubble.bubbleScrim }} style={{ maxWidth: '100%', borderRadius: 12, borderWidth: 1, overflow: 'hidden' }}>
                    <Text numberOfLines={1} style={{ ...uiSettingsFont.meta, color: isIllustratedShopBubbleId(bubble.id) ? ILLUSTRATED_BUBBLE_PALETTES[bubble.id][tokens.theme.dark ? 'dark' : 'light'].proseText : tokens.theme.colors.text, ...Typography.default() }}>{sample}</Text>
                </UserMessageBubbleShell>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                {selected ? <Ionicons name="checkmark" size={13} color={tokens.tones.accent.fg} /> : null}
                <Text numberOfLines={1} style={{ ...uiSettingsFont.meta, color: tokens.theme.colors.text, flexShrink: 1, ...Typography.default() }}>{label}</Text>
            </View>
        </Pressable>
    );
}

/** A title is picked by the plaque it will be worn as. */
function TitleChoice({ title, label, selected, onPress }: { title: MyHonorTitleItem; label: string; selected: boolean; onPress: () => void }) {
    const tokens = useSettingsTokens();
    return (
        <Pressable
            testID={`community-title-${title.id}`}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={label}
            onPress={onPress}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, maxWidth: '100%', paddingHorizontal: 5, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: selected ? tokens.accent : tokens.border, backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg }}
        >
            {selected ? <Ionicons name="checkmark" size={13} color={tokens.tones.accent.fg} /> : null}
            <View pointerEvents="none" style={{ flexShrink: 1, minWidth: 0 }}>
                <HonorTitleBadge titleId={title.id} label={label} titleStyle={title} />
            </View>
        </Pressable>
    );
}

function Picker({ title, hint, empty, children, testID }: { title: string; hint: string; empty?: string; children: React.ReactNode; testID: string }) {
    const { theme } = useSettingsTokens();
    return (
        <SettingsCard testID={testID}>
            <Heading title={title} hint={hint} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>{children}</View>
            {empty ? <Text style={{ ...uiSettingsFont.meta, color: theme.colors.textSecondary, ...Typography.default() }}>{empty}</Text> : null}
        </SettingsCard>
    );
}

/** Four display cases across on a desktop pane, two on a phone. */
const BADGE_CELL = 170;

function BadgeShowcase({ myHonors, save, copy, zh, width }: { myHonors: MyHonorsResponse; save: Save; copy: HonorCopy; zh: boolean; width: number }) {
    const { cosmetics } = myHonors;
    const all = [...myHonors.specialMedals, ...myHonors.achievements];
    const unlocked = all.filter((badge) => badge.unlocked);
    const name = (badge: { nameZh: string; nameEn: string }) => (zh ? badge.nameZh : badge.nameEn);
    const showcase = cosmetics.showcaseBadgeIds;
    const toggleShowcase = (id: string) => {
        if (showcase.includes(id)) void save({ showcaseBadgeIds: showcase.filter((item) => item !== id) });
        else if (showcase.length < 3) void save({ showcaseBadgeIds: [...showcase, id] });
    };
    const titles = myHonors.titles.filter((title) => title.unlocked);
    const banners = myHonors.banners.filter((banner) => banner.unlocked);
    const empty = unlocked.length === 0 ? copy.noUnlocked : undefined;

    return (
        <View style={{ gap: uiSpace.lg }}>
            <Picker testID="community-featured-picker" title={copy.featured} hint={copy.featuredHint} empty={empty}>
                <Chip testID="community-featured-none" label={copy.none} selected={!cosmetics.featuredBadgeId} onPress={() => { void save({ featuredBadgeId: null }); }} />
                {unlocked.map((badge) => (
                    <Chip key={badge.id} testID={`community-featured-${badge.id}`} label={name(badge)} selected={cosmetics.featuredBadgeId === badge.id} onPress={() => { void save({ featuredBadgeId: badge.id }); }} />
                ))}
            </Picker>
            <Picker testID="community-showcase-picker" title={copy.showcase} hint={`${copy.showcaseHint} · ${showcase.length}/3`} empty={empty}>
                {unlocked.map((badge) => {
                    const index = showcase.indexOf(badge.id);
                    return (
                        <Chip key={badge.id} testID={`community-showcase-${badge.id}`} label={name(badge)} selected={index >= 0} order={index >= 0 ? index + 1 : undefined} onPress={() => toggleShowcase(badge.id)} />
                    );
                })}
            </Picker>
            <Picker testID="community-title-picker" title={copy.title} hint={copy.titleHint}>
                <Chip testID="community-title-none" label={copy.none} selected={!cosmetics.titleId} onPress={() => { void save({ titleId: null }); }} />
                {titles.map((title) => (
                    <TitleChoice key={title.id} title={title} label={zh ? title.zh : title.en} selected={cosmetics.titleId === title.id} onPress={() => { void save({ titleId: title.id }); }} />
                ))}
            </Picker>
            <Picker testID="community-banner-picker" title={copy.banner} hint={copy.bannerHint}>
                <Chip testID="community-banner-none" label={copy.none} selected={!cosmetics.bannerId} onPress={() => { void save({ bannerId: null }); }} />
                {banners.map((banner) => (
                    <BannerChoice key={banner.id} bannerId={banner.id} assetUrl={banner.assetUrl ?? myHonors.customSlots?.customBanner?.assetUrl} label={zh ? banner.nameZh : banner.nameEn} selected={cosmetics.bannerId === banner.id} onPress={() => { void save({ bannerId: banner.id }); }} />
                ))}
            </Picker>
            <Picker testID="community-bubble-picker" title={copy.bubble} hint={copy.bubbleHint}>
                <Chip testID="community-bubble-none" label={copy.bubbleDefault} selected={!cosmetics.bubbleId} onPress={() => { void save({ bubbleId: null }); }} />
                {(myHonors.bubbles ?? []).filter((bubble) => bubble.unlocked).map((bubble) => (
                    <BubbleChoice key={bubble.id} bubble={bubble} label={zh ? bubble.nameZh : bubble.nameEn} sample={copy.bubbleSample} selected={cosmetics.bubbleId === bubble.id} onPress={() => { void save({ bubbleId: bubble.id }); }} />
                ))}
            </Picker>
            <View testID="community-medal-hall" style={{ gap: uiSpace.sm }}>
                <Heading title={copy.hall} />
                <Heading title={copy.special} />
                <Grid testID="community-special-wall" width={width} min={BADGE_CELL} max={4}>
                {myHonors.specialMedals.map((medal) => (
                    <HonorBadgeTile
                        key={medal.id}
                        testID={`community-medal-${medal.id}`}
                        look={medal}
                        name={name(medal)}
                        description={zh ? medal.descriptionZh : medal.descriptionEn}
                        rarityPercent={medal.rarityPercent}
                        isRare={medal.unlocked && medal.isRare}
                        note={medal.note}
                        locked={!medal.unlocked}
                    />
                ))}
                </Grid>
                <Heading title={copy.permanent} />
                <Grid testID="community-achievement-wall" width={width} min={BADGE_CELL} max={4}>
                {myHonors.achievements.map((achievement) => (
                    <HonorBadgeTile
                        key={achievement.id}
                        testID={`community-medal-${achievement.id}`}
                        look={achievement}
                        name={name(achievement)}
                        description={zh ? achievement.descriptionZh : achievement.descriptionEn}
                        rarityPercent={achievement.rarityPercent}
                        isRare={achievement.unlocked && achievement.isRare}
                        locked={!achievement.unlocked}
                    />
                ))}
                </Grid>
            </View>
        </View>
    );
}

const SHELVES: ReadonlyArray<{ kind: PointsShopItemKind; min: number; max: number; least: number }> = [
    { kind: 'frame', min: 168, max: 4, least: 2 },
    { kind: 'banner', min: 280, max: 2, least: 1 },
    { kind: 'bubble', min: 200, max: 3, least: 1 },
    { kind: 'title', min: 168, max: 4, least: 2 },
    { kind: 'shell_skin', min: 280, max: 2, least: 1 },
];

const PERSONAL_KINDS: readonly PersonalCustomKind[] = ['title', 'banner', 'bubble'];

const EQUIP: Record<PointsShopItemKind, (cosmeticId: string) => UpdateMyCosmeticsInput> = {
    frame: (frameId) => ({ frameId }),
    banner: (bannerId) => ({ bannerId }),
    title: (titleId) => ({ titleId }),
    bubble: (bubbleId) => ({ bubbleId }),
    shell_skin: (shellSkinId) => ({ shellSkinId }),
};

function PointsShop({ myHonors, run, save, copy, zh, width }: {
    myHonors: MyHonorsResponse;
    run: (action: () => Promise<unknown>) => Promise<void>;
    save: Save;
    copy: HonorCopy;
    zh: boolean;
    width: number;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const [filter, setFilter] = React.useState<'all' | 'workshop' | PointsShopItemKind>('all');
    const [busy, setBusy] = React.useState<string | null>(null);
    const own = useOwnTierAvatar();
    const { wallet, cosmetics } = myHonors;
    // Replayed in place: a remount would drop a personal card that is being filled in.
    const goods = React.useRef<View>(null);
    const lastFilter = React.useRef(filter);
    React.useLayoutEffect(() => {
        if (lastFilter.current === filter) return;
        lastFilter.current = filter;
        if (Platform.OS === 'web') playListSwap(goods.current as unknown as HTMLElement | null);
    }, [filter]);
    // The workshop shelf is what members made: every kind, and none of the personal one-off cards.
    const workshop = filter === 'workshop';
    const personal = PERSONAL_KINDS.filter((kind) => filter === 'all' || filter === kind);
    const sources = ([
        ['royalty', 'accent', 'sparkles-outline', wallet.royaltyPoints ?? 0, copy.royaltyPill],
        ['bonus', 'neutral', 'ribbon-outline', wallet.bonusPoints ?? 0, copy.bonusPill],
        ['received', 'neutral', 'gift-outline', wallet.transferInPoints ?? 0, copy.receivedPill],
        ['sent', 'neutral', 'arrow-up-outline', wallet.transferOutPoints ?? 0, copy.sentPill],
    ] as const).filter(([, , , points]) => points > 0);
    const shelfLabel: Record<PointsShopItemKind, string> = { frame: copy.shopFrame, banner: copy.shopBanner, title: copy.shopTitle, bubble: copy.shopBubble, shell_skin: copy.shopShellSkin };
    const shelves = SHELVES
        .filter(({ kind }) => filter === 'all' || workshop || filter === kind)
        .map((shelf) => ({ ...shelf, items: myHonors.shopItems.filter((item) => item.kind === shelf.kind && (!item.hidden || item.owned) && (!workshop || item.source === 'workshop')) }))
        .filter((shelf) => shelf.items.length > 0);

    const act = async (id: string, action: () => Promise<unknown>) => {
        if (busy) return;
        setBusy(id);
        await action();
        setBusy(null);
    };

    return (
        <View style={{ gap: uiSpace.md }}>
            <SettingsCard testID="community-wallet">
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24 }}>
                    {([[copy.availablePoints, wallet.availablePoints], [copy.earnedPoints, wallet.earnedPoints], [copy.spentPoints, wallet.spentPoints]] as const).map(([label, value]) => (
                        <View key={label} style={{ gap: 2 }}>
                            <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{label}</Text>
                            <Text style={{ ...uiSettingsFont.pageLarge, color: colors.text, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{value}</Text>
                        </View>
                    ))}
                </View>
                {sources.length > 0 ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {sources.map(([key, tone, icon, points, label]) => <SettingsBadge key={key} testID={`community-wallet-${key}`} tone={tone} icon={icon} label={label(points)} />)}
                    </View>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <SettingsButton testID="community-wallet-ledger" size="sm" icon="receipt-outline" label={copy.ledgerButton} onPress={() => openPointsLedger()} />
                    {myHonors.transferRules ? (
                        <SettingsButton testID="community-wallet-gift" size="sm" icon="gift-outline" label={copy.giftPoints} onPress={() => openPointsTransfer()} />
                    ) : null}
                </View>
                <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{copy.walletNote}</Text>
            </SettingsCard>
            <SettingsSegmentedControl
                testID="community-shop-filter"
                testIDPrefix="community-shop-filter"
                size="sm"
                scrollable
                value={filter}
                onChange={setFilter}
                options={[
                    { value: 'all', label: copy.shopAll },
                    { value: 'frame', label: copy.shopFrame },
                    { value: 'banner', label: copy.shopBanner },
                    { value: 'bubble', label: copy.shopBubble },
                    { value: 'title', label: copy.shopTitle },
                    { value: 'shell_skin', label: copy.shopShellSkin },
                    { value: 'workshop', label: copy.shopWorkshop },
                ]}
            />
            <View ref={goods} testID="community-shop-goods" style={{ gap: uiSpace.md }}>
            {workshop || filter === 'shell_skin' ? <ShellSkinResetBar testID="community-shell-skin-worn" /> : null}
            {workshop ? <MyWorkshopPanel myHonors={myHonors} copy={copy} zh={zh} run={run} avatar={{ name: own.fallbackInitial, avatarUrl: own.avatarUrl }} /> : null}
            <PersonalCustomShop kinds={personal} width={width} myHonors={myHonors} zh={zh} run={run} save={save} avatar={{ name: own.fallbackInitial, avatarUrl: own.avatarUrl }} />
            <View testID="community-shop-items" style={{ gap: uiSpace.lg }}>
                {shelves.length === 0 ? <Text style={{ ...uiSettingsFont.body, color: colors.textSecondary, ...Typography.default() }}>{copy.shopEmpty}</Text> : null}
                {shelves.map(({ kind, min, max, least, items }) => (
                    <View key={kind} testID={`community-shelf-${kind}`} style={{ gap: uiSpace.sm }}>
                        {filter === 'all' || workshop ? <Heading title={shelfLabel[kind]} /> : null}
                        <Grid width={width} min={min} max={max} least={least}>
                            {items.map((item) => (
                                <ShopCard
                                    key={item.id}
                                    item={item}
                                    myHonors={myHonors}
                                    equipped={item.owned && (kind === 'shell_skin' ? (myHonors.equippedShellSkinId === item.id ? item.cosmeticId : myHonors.equippedShellSkinId) : kind === 'frame' ? cosmetics.frameId : kind === 'banner' ? cosmetics.bannerId : kind === 'bubble' ? cosmetics.bubbleId : cosmetics.titleId) === item.cosmeticId}
                                    busy={busy === item.id}
                                    locked={Boolean(busy)}
                                    copy={copy}
                                    zh={zh}
                                    onRedeem={() => { void act(item.id, () => run(() => purchasePointsShopItem(item.id))); }}
                                    onEquip={() => { void act(item.id, () => save(EQUIP[kind](item.cosmeticId))); }}
                                />
                            ))}
                        </Grid>
                    </View>
                ))}
            </View>
            </View>
        </View>
    );
}

function ShopCard({ item, myHonors, equipped, busy, locked, copy, zh, onRedeem, onEquip }: {
    item: MyPointsShopItem;
    myHonors: MyHonorsResponse;
    equipped: boolean;
    busy: boolean;
    /** Another card is being saved. */
    locked: boolean;
    copy: HonorCopy;
    zh: boolean;
    onRedeem: () => void;
    onEquip: () => void;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const own = useOwnTierAvatar();
    const short = item.cost - myHonors.wallet.availablePoints;
    return (
        <View
            testID={`community-shop-${item.id}`}
            style={{ flex: 1, borderRadius: tokens.radius.card, borderWidth: 1, borderColor: equipped ? tokens.accent : tokens.border, backgroundColor: tokens.cardElevatedBg, overflow: 'hidden' }}
        >
            <ShopItemPreview item={item} zh={zh} name={own.fallbackInitial} avatarUrl={own.avatarUrl} level={myHonors.highestTierLevel} />
            <View style={{ flex: 1, gap: 8, padding: 12 }}>
                <Text numberOfLines={2} style={{ ...uiSettingsFont.item, color: colors.text, ...Typography.default('semiBold') }}>{zh ? item.nameZh : item.nameEn}</Text>
                {item.source === 'workshop' ? <WorkshopByline item={item} copy={copy} zh={zh} /> : null}
                <View style={{ flex: 1 }} />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', justifyContent: 'space-between', gap: 8, minHeight: 32 }}>
                    {item.owned ? (
                        <SettingsBadge testID={`community-shop-state-${item.id}`} tone={equipped ? 'accent' : 'neutral'} icon={equipped ? 'checkmark-circle' : 'checkmark'} label={equipped ? copy.equipped : copy.owned} />
                    ) : (
                        <Text style={{ ...uiSettingsFont.item, color: colors.text, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{copy.cost(item.cost)}</Text>
                    )}
                    {item.owned ? (equipped ? null : (
                        <SettingsButton testID={`community-equip-${item.id}`} size="sm" label={copy.equip} loading={busy} disabled={locked} onPress={onEquip} />
                    )) : (
                        <SettingsButton
                            testID={`community-redeem-${item.id}`}
                            size="sm"
                            variant={short > 0 ? 'secondary' : 'primary'}
                            label={busy ? copy.redeeming : short > 0 ? copy.pointsShort(short) : copy.redeem}
                            disabled={locked || short > 0}
                            onPress={onRedeem}
                        />
                    )}
                </View>
            </View>
        </View>
    );
}

/** Who made a workshop item and how it is selling: one quiet line under the name. */
function WorkshopByline({ item, copy, zh }: { item: MyPointsShopItem; copy: HonorCopy; zh: boolean }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const name = item.creatorName || copy.workshopAuthorUnknown;
    const sales = item.salesCount ?? 0;
    const author = (
        <>
            <MemberFramedAvatar name={name} avatarUrl={item.creatorAvatarUrl} size={18} />
            <Text numberOfLines={1} style={{ ...uiSettingsFont.meta, color: colors.textSecondary, flexShrink: 1, ...Typography.default() }}>{name}</Text>
        </>
    );
    const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 6, minWidth: 0, flexShrink: 1 };
    return (
        <View testID={`community-shop-workshop-${item.id}`} style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }}>
                {item.creatorAccountId ? (
                    <Pressable
                        testID={`community-shop-author-${item.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={copy.workshopAuthorA11y(name)}
                        onPress={() => openMemberMiniProfile(item.creatorAccountId!)}
                        style={{ ...row, paddingVertical: 2, paddingRight: 6, borderRadius: tokens.radius.pill }}
                    >
                        {author}
                    </Pressable>
                ) : <View testID={`community-shop-author-${item.id}`} style={row}>{author}</View>}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <SettingsBadge testID={`community-shop-workshop-pill-${item.id}`} icon="color-palette-outline" label={copy.shopWorkshop} />
                <VersionChip item={item} copy={copy} zh={zh} testID={`community-shop-version-${item.id}`} />
                {sales > 0 ? (
                    <Text testID={`community-shop-sold-${item.id}`} style={{ ...uiSettingsFont.meta, color: colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() }}>{copy.workshopSold(sales)}</Text>
                ) : null}
            </View>
        </View>
    );
}
