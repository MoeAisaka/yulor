import * as React from 'react';
import { Image, Platform, ScrollView, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import { AvatarFrameOverlay, hasAvatarFrame } from '@/components/lmc/honors/AvatarFrameOverlay';
import { honorZh } from '@/components/lmc/honors/honorCopy';
import { resolveAxisBadgeAsset, resolveBundledAssetUri } from '@/components/lmc/honors/honorIllustratedAssets';
import { ProfileBannerArt } from '@/components/lmc/honors/ProfileBannerArt';
import { t } from '@/text';
import {
    deriveArchetype,
    entryCrystalPurity,
    entryMedals,
    formatLeaderboardNumber,
    LEADERBOARD_AXES,
    type LeaderboardAxesMap,
    type LeaderboardEntryView,
} from '@/sync/apiLeaderboard';
import { isCustomAvatarFrameId, resolveHonorAssetBlobUrl, type PublicMemberHonorView } from '@/sync/apiHonors';
import { useMemberHonor } from '@/sync/useMemberHonors';
import {
    buildFlexCardSvg,
    copyFlexCardPng,
    FLEX_BANNER_SIZE,
    FLEX_CARD_HEIGHT,
    FLEX_CARD_WIDTH,
    flexCardDataUri,
    inlineFlexBanner,
    inlineFlexFrame,
    inlineFlexIcon,
    inlineFlexPhoto,
    type FlexCardCopyOutcome,
    type FlexCardInput,
} from '@/utils/lmc/flexCardExport';
import { customTitleInk } from '@/utils/lmc/honorFramePalettes';
import { leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';
import { leaderboardTierName } from './ChaseBar';
import { MemberAvatar, monogramOf, safeAvatarUrl } from './MemberAvatar';
import { pointsSplit, streakMetric } from './combatStats';
import { leaderboardArchetypeLabel, leaderboardAxisLabel, leaderboardBoardLabel } from './leaderboardTheme';

type Pictures = Pick<FlexCardInput, 'avatarImage' | 'frameImage' | 'bannerImage' | 'titleIcon'> & { medalImages?: Array<string | null> };

/** The card's words with whatever pictures have arrived. */
function withPictures(input: FlexCardInput, { medalImages, ...pictures }: Pictures, tierRing: boolean): FlexCardInput {
    return { ...input, ...pictures, tierRing, medals: input.medals.map((medal, index) => ({ ...medal, image: medalImages?.[index] ?? null })) };
}

/** Everything the card says, localized. Pictures are added once they are inlined. */
export function flexCardInputFor(entry: LeaderboardEntryView, axes: LeaderboardAxesMap | null, periodLabel: string, member?: PublicMemberHonorView | null): FlexCardInput {
    const streak = streakMetric(entry);
    const title = member?.equippedTitle;
    return {
        name: entry.displayName,
        monogram: monogramOf(entry.displayName),
        department: (entry.department ?? member?.department)?.topDeptName ?? null,
        title: title ? (honorZh() ? title.zh : title.en) : null,
        // The card is dark in either theme.
        titleInk: customTitleInk(title?.palette, 'dark'),
        titleIconPosition: title?.iconPosition ?? 'left',
        rankLabel: `#${entry.rank}`,
        totalPoints: formatLeaderboardNumber(entry.totalPoints),
        pointsUnit: t('lmc.leaderboard.pointsUnit'),
        pointsCaption: t('lmc.leaderboard.totalPoints'),
        tierLevel: entry.tier.level,
        tierLabel: `LV.${entry.tier.level} ${leaderboardTierName(entry.tier.key)}`,
        rankCaption: leaderboardBoardLabel('total'),
        streakValue: streak.value,
        streakCaption: streak.label,
        streakActive: streak.active,
        split: pointsSplit(entry).map((part) => ({ ...part, value: formatLeaderboardNumber(part.points) })),
        purity: entryCrystalPurity(entry),
        purityLabel: t('lmc.leaderboard.purityGaugeTitle'),
        axes: LEADERBOARD_AXES.map((axis) => ({ label: leaderboardAxisLabel(axis), score: axes?.[axis]?.score ?? 0 })),
        medals: entryMedals(entry).slice(0, 3).map((medal) => ({ label: leaderboardAxisLabel(medal.axis), place: medal.place })),
        archetype: leaderboardArchetypeLabel(deriveArchetype(axes)),
        footer: t('lmc.leaderboard.flexFooter', { period: periodLabel }),
    };
}

/** The card is one picture, so a screen reader gets its words as one label. */
export function flexCardSummary(input: FlexCardInput): string {
    return [
        input.name, input.tierLabel, input.department, input.archetype, input.title, input.rankLabel, `${input.streakCaption} ${input.streakValue}`,
        `${input.totalPoints} ${input.pointsUnit}`, `${input.purityLabel} ${Math.round(input.purity * 100)}%`,
        ...input.split.map((part) => `${part.label} ${part.value}`),
        ...input.axes.map((axis) => `${axis.label} ${Math.round(axis.score)}`),
        ...input.medals.map((medal) => `${medal.label} #${medal.place}`),
        input.footer,
    ].filter(Boolean).join(', ');
}

/**
 * The collectible flex card for one member. The dialog shows the very SVG that "Copy card image"
 * rasterizes, so the picture on screen is the picture that lands in the chat. On web the photo
 * and the worn frame are inlined into it first; native draws them over the card instead.
 */
export function FlexCardModal({ entry, axes, periodLabel, onClose }: {
    entry: LeaderboardEntryView;
    axes: LeaderboardAxesMap | null;
    periodLabel: string;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const web = Platform.OS === 'web';
    const { member, communityConfig } = useMemberHonor(entry.accountId);
    const [status, setStatus] = React.useState<FlexCardCopyOutcome | 'busy' | null>(null);
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const photoUrl = safeAvatarUrl(entry.avatarUrl ?? member?.avatarUrl);
    const frameId = member?.equippedFrameId ?? null;
    const gates = { honorsEnabled: communityConfig.honorsEnabled, holidayFramesEnabled: communityConfig.holidayFramesEnabled };
    const framed = hasAvatarFrame(frameId, gates);
    const tierRing = !isCustomAvatarFrameId(frameId);
    const bannerId = communityConfig.honorsEnabled ? member?.equippedBannerId ?? null : null;
    const bannerUrl = member?.equippedBannerAssetUrl ?? null;
    const titleIconUrl = member?.equippedTitle?.iconUrl ?? null;
    // One string, so a refetched entry with the same medals does not load them again.
    const medalAxes = entryMedals(entry).slice(0, 3).map((medal) => medal.axis).join(' ');
    const frameHostRef = React.useRef<View>(null);
    const bannerHostRef = React.useRef<View>(null);
    const [pictures, setPictures] = React.useState<Pictures>({});
    const pendingRef = React.useRef<Promise<Pictures>>(Promise.resolve({}));
    const copyGenRef = React.useRef(0);
    React.useEffect(() => {
        copyGenRef.current += 1;
        setStatus(null);
    }, [entry.accountId]);
    React.useEffect(() => {
        if (!web) return;
        let active = true;
        copyGenRef.current += 1;
        setStatus(null);
        setPictures({});
        const show = (next: Pictures) => { if (active) setPictures((prev) => ({ ...prev, ...next })); };
        const photo = inlineFlexPhoto(photoUrl).then((avatarImage) => { show({ avatarImage }); return avatarImage; });
        const frame = (framed ? inlineFlexFrame(frameHostRef.current as unknown as HTMLElement | null) : Promise.resolve(null))
            .then((frameImage) => { show({ frameImage }); return frameImage; });
        const banner = (bannerId ? inlineFlexBanner(bannerHostRef.current as unknown as HTMLElement | null) : Promise.resolve(null))
            .then((bannerImage) => { show({ bannerImage }); return bannerImage; });
        const medals = Promise.all(medalAxes.split(' ').filter(Boolean).map((axis) => inlineFlexPhoto(resolveBundledAssetUri(resolveAxisBadgeAsset(axis)))))
            .then((medalImages) => { show({ medalImages }); return medalImages; });
        const icon = (titleIconUrl ? resolveHonorAssetBlobUrl(titleIconUrl).then((url) => inlineFlexIcon(url)) : Promise.resolve(null))
            .then((titleIcon) => { show({ titleIcon }); return titleIcon; });
        pendingRef.current = Promise.all([photo, frame, banner, medals, icon]).then(([avatarImage, frameImage, bannerImage, medalImages, titleIcon]) => ({ avatarImage, frameImage, bannerImage, medalImages, titleIcon }));
        return () => { active = false; };
    }, [web, photoUrl, framed, frameId, bannerId, bannerUrl, medalAxes, titleIconUrl]);

    const input = React.useMemo(() => flexCardInputFor(entry, axes, periodLabel, member), [entry, axes, periodLabel, member]);
    const svg = React.useMemo(() => buildFlexCardSvg(withPictures(input, pictures, tierRing)), [input, pictures, tierRing]);
    const [cardWidth, setCardWidth] = React.useState(0);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined' || !onClose) return;
        const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const copy = React.useCallback(async () => {
        if (Platform.OS !== 'web') return;
        const gen = ++copyGenRef.current;
        setStatus('busy');
        // A quick click still gets the photo and frame, not the card from a moment before they arrived.
        const ready = await pendingRef.current;
        if (!mountedRef.current || copyGenRef.current !== gen) return;
        const outcome = await copyFlexCardPng(buildFlexCardSvg(withPictures(input, ready, tierRing)), `leaderboard-${entry.rank}`);
        if (mountedRef.current && copyGenRef.current === gen) setStatus(outcome);
    }, [input, entry.rank, tierRing]);

    const statusText = status === 'copied' ? t('lmc.leaderboard.flexCopied')
        : status === 'downloaded' ? t('lmc.leaderboard.flexDownloaded')
            : status === 'failed' ? t('lmc.leaderboard.flexFailed') : null;
    const scale = cardWidth / FLEX_CARD_WIDTH;

    return (
        <UtilityDialog title={t('lmc.leaderboard.flexTitle')} onClose={onClose} maxWidth={460} fitContent testID="leaderboard-flex-dialog">
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={styles.body}>
                <View
                    testID="leaderboard-flex-card"
                    accessible
                    accessibilityRole="image"
                    accessibilityLabel={flexCardSummary(input)}
                    onLayout={web ? undefined : (event) => setCardWidth(event.nativeEvent.layout.width)}
                    style={styles.card}
                >
                    {web ? (
                        <Image testID="leaderboard-flex-art" source={{ uri: flexCardDataUri(svg) }} resizeMode="contain" accessibilityIgnoresInvertColors style={styles.art} />
                    ) : (
                        <>
                            <SvgXml xml={svg} width="100%" height="100%" />
                            {cardWidth > 0 ? (
                                <View pointerEvents="none" style={{ position: 'absolute', left: (FLEX_CARD_WIDTH / 2 - 64) * scale, top: (176 - 64) * scale }}>
                                    <MemberAvatar name={entry.displayName} avatarUrl={photoUrl} level={entry.tier.level} size={128 * scale} frameId={frameId} {...gates} />
                                </View>
                            ) : null}
                        </>
                    )}
                </View>
                {web && framed ? (
                    // Drawn out of sight at the card's own size, only to be flattened into the picture.
                    // Keyed by frameId so switching custom frames remounts cleanly without capturing a stale <img>.
                    <View key={frameId ?? 'none'} ref={frameHostRef} testID="leaderboard-flex-frame-source" pointerEvents="none" accessibilityElementsHidden {...({ 'aria-hidden': true } as object)} style={styles.frameSource}>
                        <AvatarFrameOverlay frameId={frameId} outerSize={128} {...gates} />
                    </View>
                ) : null}
                {web && bannerId ? (
                    <View key={`banner-${bannerId}-${bannerUrl ?? ''}`} ref={bannerHostRef} testID="leaderboard-flex-banner-source" pointerEvents="none" accessibilityElementsHidden {...({ 'aria-hidden': true } as object)} style={styles.bannerSource}>
                        <ProfileBannerArt bannerId={bannerId} assetUrl={bannerUrl} height={FLEX_BANNER_SIZE.height} testID="leaderboard-flex-banner" />
                    </View>
                ) : null}
            </ScrollView>
            <View style={[styles.foot, { borderTopColor: theme.colors.divider }]}>
                <View style={styles.actions}>
                    <Pressable
                        testID="leaderboard-flex-copy"
                        accessibilityRole="button"
                        accessibilityLabel={web ? t('lmc.leaderboard.flexCopy') : t('lmc.leaderboard.flexWebOnly')}
                        accessibilityState={{ busy: status === 'busy', disabled: !web || status === 'busy' }}
                        disabled={!web || status === 'busy'}
                        onPress={() => void copy()}
                        style={({ pressed }) => [styles.primary, { backgroundColor: palette.champagne, opacity: !web ? 0.5 : pressed ? 0.85 : 1 }]}
                    >
                        <Ionicons name="copy-outline" size={15} color={palette.onChampagne} />
                        <Text style={[styles.primaryText, { color: palette.onChampagne }]}>{t('lmc.leaderboard.flexCopy')}</Text>
                    </Pressable>
                    <Pressable
                        testID="leaderboard-flex-close"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.leaderboard.flexClose')}
                        onPress={onClose}
                        style={({ pressed }) => [styles.secondary, { borderColor: theme.colors.divider, backgroundColor: pressed ? palette.champagneSoft : 'transparent' }]}
                    >
                        <Text style={[styles.secondaryText, { color: theme.colors.text }]}>{t('lmc.leaderboard.flexClose')}</Text>
                    </Pressable>
                </View>
                {statusText || !web ? (
                    <Text testID="leaderboard-flex-status" accessibilityLiveRegion="polite" style={[styles.status, { color: status === 'failed' ? palette.rankDown : theme.colors.textSecondary }]}>
                        {statusText ?? t('lmc.leaderboard.flexWebOnly')}
                    </Text>
                ) : null}
            </View>
        </UtilityDialog>
    );
}

const styles = StyleSheet.create(() => ({
    body: { padding: 16 },
    card: { width: '100%', aspectRatio: FLEX_CARD_WIDTH / FLEX_CARD_HEIGHT },
    art: { width: '100%', height: '100%' },
    frameSource: { position: 'absolute', left: -4000, top: 0, width: 128, height: 128, opacity: 0 },
    bannerSource: { position: 'absolute', left: -4000, top: 0, ...FLEX_BANNER_SIZE, opacity: 0 },
    foot: { paddingHorizontal: 16, paddingVertical: 12, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
    actions: { flexDirection: 'row', gap: 8 },
    primary: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 40, borderRadius: 12 },
    primaryText: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    secondary: { minHeight: 40, paddingHorizontal: 16, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    secondaryText: { fontSize: 13, lineHeight: 18, ...Typography.default() },
    status: { fontSize: 12, lineHeight: 16, textAlign: 'center', ...Typography.default() },
}));
