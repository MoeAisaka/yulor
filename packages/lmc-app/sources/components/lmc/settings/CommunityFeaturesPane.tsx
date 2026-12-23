import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiSettingsFont, uiSpace, uiStableGutter } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import {
    isCustomAvatarFrameId,
    isHonorFrameId,
    isShopBannerId,
    isShopFrameId,
    resolveHonorBadgeMeta,
    seasonalPreferenceToPublicFrameId,
    type MyHonorsResponse,
    type PointsShopItemKind,
    type UpdateMyCosmeticsInput,
} from '@/sync/apiHonors';
import { purchasePointsShopItem, refreshMyHonors, saveMyHonorCosmetics, useHonorDirectory } from '@/sync/useMemberHonors';
import { SEASONAL_SKIN_CATALOG, type SeasonalSkinPreference } from '@/utils/lmc/seasonalSkin';
import { HonorBadgePill, HonorBadgeTile } from '../honors/HonorBadgePill';
import { honorCopy, honorZh, type HonorCopy } from '../honors/honorCopy';
import { MemberFramedAvatar } from '../honors/MemberFramedAvatar';
import { ProfileBannerArt } from '../honors/ProfileBannerArt';
import { AdminSpecialMedalsSection } from './AdminSpecialMedalsSection';
import { usePaneInset } from './flatSettings';
import { useHolidayFrames, useOwnTierAvatar } from './holidayFrameState';
import { SettingsBadge, SettingsBanner, SettingsButton, SettingsCard, SettingsSegmentedControl, useSettingsTokens } from './settingsPrimitives';

export type CommunityTab = 'wardrobe' | 'badges' | 'shop' | 'admin';

type Save = (input: UpdateMyCosmeticsInput) => Promise<void>;

/**
 * The community hub: frame wardrobe, badge showcase, points shop and, for admins,
 * the feature switches and special medals. Feature flags decide which parts show.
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
    const [requested, setTab] = React.useState<CommunityTab>(initialTab);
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
                {tab === 'wardrobe' ? (
                    <Wardrobe myHonors={myHonors} holiday={holiday} save={save} copy={copy} zh={zh} width={width} />
                ) : null}
                {tab !== 'wardrobe' && tab !== 'admin' && !myHonors ? (
                    <SettingsBanner icon="time-outline" message={copy.loadingPane} action={<SettingsButton size="sm" label={copy.retry} onPress={() => { void refreshMyHonors(); }} />} />
                ) : null}
                {tab === 'badges' && myHonors ? <BadgeShowcase myHonors={myHonors} save={save} copy={copy} zh={zh} /> : null}
                {tab === 'shop' && myHonors ? <PointsShop myHonors={myHonors} run={run} copy={copy} zh={zh} width={width} /> : null}
                {tab === 'admin' ? <AdminSpecialMedalsSection /> : null}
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
    const cosmetics = myHonors?.cosmetics;
    const frameId = cosmetics && isCustomAvatarFrameId(cosmetics.frameId) ? cosmetics.frameId : seasonalPreferenceToPublicFrameId(preference);
    const badge = communityConfig.honorsEnabled && cosmetics?.featuredBadgeId ? resolveHonorBadgeMeta(cosmetics.featuredBadgeId, directory) : null;
    const name = (myHonors && directory?.members[myHonors.accountId]?.displayName) || own.fallbackInitial;
    return (
        <SettingsCard padded={false} testID="community-hero">
            {cosmetics?.bannerId && isShopBannerId(cosmetics.bannerId) && communityConfig.honorsEnabled
                ? <ProfileBannerArt bannerId={cosmetics.bannerId} height={72} testID="community-hero-banner" />
                : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16, padding: 16 }}>
                <View style={{ padding: 8 }}>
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
                </View>
                <View style={{ flex: 1, minWidth: 160, gap: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Text numberOfLines={1} style={{ ...uiSettingsFont.page, color: colors.text, ...Typography.default('semiBold') }}>{name}</Text>
                        {badge ? <HonorBadgePill look={badge} label={zh ? badge.nameZh : badge.nameEn} /> : null}
                    </View>
                    <Text style={{ ...uiSettingsFont.body, color: colors.textSecondary, ...Typography.default() }}>
                        {(communityConfig.honorsEnabled && cosmetics?.title ? (zh ? cosmetics.title.zh : cosmetics.title.en) : copy.heroPreview)}
                    </Text>
                    {myHonors && communityConfig.pointsShopEnabled && communityConfig.honorsEnabled ? (
                        <View style={{ flexDirection: 'row' }}>
                            <SettingsBadge tone="accent" icon="wallet-outline" label={copy.wallet(myHonors.wallet.availablePoints)} testID="community-hero-wallet" />
                        </View>
                    ) : null}
                </View>
            </View>
        </SettingsCard>
    );
}

function columnsFor(width: number, min: number, max: number) {
    return Math.max(2, Math.min(max, Math.floor((width || min * 2) / min)));
}

function Grid({ width, min, max, children, testID }: { width: number; min: number; max: number; children: React.ReactNode; testID?: string }) {
    const columns = columnsFor(width, min, max);
    const item = width > 0 ? Math.floor((width - (columns - 1) * 10) / columns) : undefined;
    return (
        <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {React.Children.map(children, (child) => <View style={{ width: item ?? '47%' }}>{child}</View>)}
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
            <View style={{ height: 60, alignItems: 'center', justifyContent: 'center' }}>{children}</View>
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
    const preview = (frameId: string, testID: string) => (
        <MemberFramedAvatar
            name={own.fallbackInitial}
            avatarUrl={own.avatarUrl}
            level={level}
            size={40}
            frameId={frameId}
            testID={testID}
        />
    );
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
        ? (myHonors?.shopItems ?? []).filter((item) => item.kind === 'frame' && item.owned && isShopFrameId(item.cosmeticId))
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

function Picker({ title, hint, empty, children, testID }: { title: string; hint: string; empty?: string; children: React.ReactNode; testID: string }) {
    const { theme } = useSettingsTokens();
    return (
        <SettingsCard testID={testID}>
            <Heading title={title} hint={hint} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</View>
            {empty ? <Text style={{ ...uiSettingsFont.meta, color: theme.colors.textSecondary, ...Typography.default() }}>{empty}</Text> : null}
        </SettingsCard>
    );
}

function BadgeShowcase({ myHonors, save, copy, zh }: { myHonors: MyHonorsResponse; save: Save; copy: HonorCopy; zh: boolean }) {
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
                    <Chip key={title.id} testID={`community-title-${title.id}`} label={zh ? title.zh : title.en} selected={cosmetics.titleId === title.id} onPress={() => { void save({ titleId: title.id }); }} />
                ))}
            </Picker>
            <Picker testID="community-banner-picker" title={copy.banner} hint={copy.bannerHint}>
                <Chip testID="community-banner-none" label={copy.none} selected={!cosmetics.bannerId} onPress={() => { void save({ bannerId: null }); }} />
                {banners.map((banner) => (
                    <Chip key={banner.id} testID={`community-banner-${banner.id}`} label={zh ? banner.nameZh : banner.nameEn} selected={cosmetics.bannerId === banner.id} onPress={() => { void save({ bannerId: banner.id }); }} />
                ))}
            </Picker>
            <View testID="community-medal-hall" style={{ gap: uiSpace.sm }}>
                <Heading title={copy.hall} />
                <Heading title={copy.special} />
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
                <Heading title={copy.permanent} />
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
            </View>
        </View>
    );
}

function PointsShop({ myHonors, run, copy, zh, width }: {
    myHonors: MyHonorsResponse;
    run: (action: () => Promise<unknown>) => Promise<void>;
    copy: HonorCopy;
    zh: boolean;
    width: number;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const own = useOwnTierAvatar();
    const [filter, setFilter] = React.useState<'all' | PointsShopItemKind>('all');
    const [busy, setBusy] = React.useState<string | null>(null);
    const { wallet } = myHonors;
    const items = myHonors.shopItems.filter((item) => filter === 'all' || item.kind === filter);

    const redeem = async (id: string) => {
        if (busy) return;
        setBusy(id);
        await run(() => purchasePointsShopItem(id));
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
                    { value: 'title', label: copy.shopTitle },
                    { value: 'banner', label: copy.shopBanner },
                ]}
            />
            <Grid width={width} min={160} max={4} testID="community-shop-items">
                {items.map((item) => (
                    <View
                        key={item.id}
                        testID={`community-shop-${item.id}`}
                        style={{ flex: 1, gap: 6, padding: 10, borderRadius: tokens.radius.card, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.cardElevatedBg }}
                    >
                        <View style={{ height: 64, alignItems: 'center', justifyContent: 'center' }}>
                            {item.kind === 'frame' && isShopFrameId(item.cosmeticId) ? (
                                <MemberFramedAvatar name={own.fallbackInitial} avatarUrl={own.avatarUrl} level={myHonors.highestTierLevel} size={40} frameId={item.cosmeticId} />
                            ) : item.kind === 'banner' && isShopBannerId(item.cosmeticId) ? (
                                <View style={{ width: '100%', borderRadius: 8, overflow: 'hidden' }}>
                                    <ProfileBannerArt bannerId={item.cosmeticId} height={48} />
                                </View>
                            ) : (
                                <Text numberOfLines={2} style={{ ...uiSettingsFont.page, color: tokens.accentInk, textAlign: 'center', ...Typography.default('semiBold') }}>
                                    {zh ? item.titleZh ?? item.nameZh : item.titleEn ?? item.nameEn}
                                </Text>
                            )}
                        </View>
                        <Text numberOfLines={1} style={{ ...uiSettingsFont.body, color: colors.text, ...Typography.default('semiBold') }}>{zh ? item.nameZh : item.nameEn}</Text>
                        <Text numberOfLines={2} style={{ ...uiSettingsFont.meta, color: colors.textSecondary, minHeight: 32, ...Typography.default() }}>{zh ? item.descriptionZh : item.descriptionEn}</Text>
                        <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{copy.cost(item.cost)}</Text>
                        <SettingsButton
                            testID={`community-redeem-${item.id}`}
                            size="sm"
                            variant={item.owned || wallet.availablePoints < item.cost ? 'secondary' : 'primary'}
                            label={item.owned ? copy.owned : busy === item.id ? copy.redeeming : wallet.availablePoints < item.cost ? copy.notEnough : copy.redeem}
                            disabled={item.owned || Boolean(busy) || wallet.availablePoints < item.cost}
                            onPress={() => { void redeem(item.id); }}
                        />
                    </View>
                ))}
            </Grid>
        </View>
    );
}
