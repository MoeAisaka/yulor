import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import { t } from '@/text';
import {
    deriveArchetype,
    entryCrystalPurity,
    entryMedals,
    formatLeaderboardNumber,
    LEADERBOARD_AXES,
    streakFlameDays,
    type LeaderboardAxesMap,
    type LeaderboardEntryView,
} from '@/sync/apiLeaderboard';
import { buildFlexCardSvg, copyFlexCardPng, type FlexCardCopyOutcome, type FlexCardInput } from '@/utils/lmc/flexCardExport';
import { leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';
import { AxisMedal } from './AxisMedal';
import { leaderboardTierName } from './ChaseBar';
import { RadarChart } from './RadarChart';
import { TierCrest } from './TierCrest';
import { formatPercent, leaderboardArchetypeLabel, leaderboardAxisLabel } from './leaderboardTheme';

/** Everything the exported SVG needs, localized. */
export function flexCardInputFor(entry: LeaderboardEntryView, axes: LeaderboardAxesMap | null, periodLabel: string): FlexCardInput {
    const streak = streakFlameDays(entry);
    return {
        name: entry.displayName,
        rankLabel: `#${entry.rank}`,
        totalPoints: formatLeaderboardNumber(entry.totalPoints),
        pointsUnit: t('lmc.leaderboard.pointsUnit'),
        tierLevel: entry.tier.level,
        tierLabel: `LV.${entry.tier.level} ${leaderboardTierName(entry.tier.key)}`,
        streakLabel: streak === null ? null : t('lmc.leaderboard.streakDays', { n: streak }),
        purity: entryCrystalPurity(entry),
        purityLabel: t('lmc.leaderboard.purityGaugeTitle'),
        axes: LEADERBOARD_AXES.map((axis) => ({ label: leaderboardAxisLabel(axis), score: axes?.[axis]?.score ?? 0 })),
        medals: entryMedals(entry).slice(0, 3).map((medal) => ({ label: leaderboardAxisLabel(medal.axis), place: medal.place })),
        archetype: leaderboardArchetypeLabel(deriveArchetype(axes)),
        footer: t('lmc.leaderboard.flexFooter', { period: periodLabel }),
    };
}

/**
 * The collectible vertical flex card for one member: crest, rank, points, streak, mini radar,
 * a crystal purity seal, the top three medals, the archetype and a period footer. On web
 * "Copy card image" rasterizes the same card to PNG and copies it, or downloads it as a file.
 */
export function FlexCardModal({ entry, axes, periodLabel, onClose }: {
    entry: LeaderboardEntryView;
    axes: LeaderboardAxesMap | null;
    periodLabel: string;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const [status, setStatus] = React.useState<FlexCardCopyOutcome | 'busy' | null>(null);
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const input = React.useMemo(() => flexCardInputFor(entry, axes, periodLabel), [entry, axes, periodLabel]);
    const medals = entryMedals(entry).slice(0, 3);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined' || !onClose) return;
        const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const copy = React.useCallback(async () => {
        if (Platform.OS !== 'web') return;
        setStatus('busy');
        const outcome = await copyFlexCardPng(buildFlexCardSvg(input), `leaderboard-${entry.rank}`);
        if (mountedRef.current) setStatus(outcome);
    }, [input, entry.rank]);

    const statusText = status === 'copied' ? t('lmc.leaderboard.flexCopied')
        : status === 'downloaded' ? t('lmc.leaderboard.flexDownloaded')
            : status === 'failed' ? t('lmc.leaderboard.flexFailed') : null;

    return (
        <UtilityDialog title={t('lmc.leaderboard.flexTitle')} onClose={onClose} maxWidth={420} fitContent testID="leaderboard-flex-dialog">
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={styles.body}>
                <View testID="leaderboard-flex-card" style={[styles.card, { backgroundColor: palette.champagneSoft, borderColor: palette.champagneBorder }]}>
                    <TierCrest level={entry.tier.level} size={64} />
                    <Text style={[styles.tier, { color: palette.champagneInk }]}>{input.tierLabel}</Text>
                    <Text numberOfLines={1} style={[styles.name, { color: theme.colors.text }]}>{entry.displayName}</Text>
                    <Text numberOfLines={1} style={[styles.archetype, { color: theme.colors.textSecondary }]}>{input.archetype}</Text>
                    <View style={styles.statsRow}>
                        <Text style={[styles.rank, { color: palette.champagneInk }]}>{input.rankLabel}</Text>
                        <View style={{ alignItems: 'flex-end' }}>
                            <Text style={[styles.points, { color: theme.colors.text }]}>{input.totalPoints}</Text>
                            <Text style={[styles.unit, { color: theme.colors.textSecondary }]}>{input.pointsUnit}</Text>
                        </View>
                    </View>
                    {input.streakLabel ? <Text style={[styles.streak, { color: palette.flame }]}>{input.streakLabel}</Text> : null}
                    <View style={styles.radarRow}>
                        <RadarChart axes={axes} size={168} showLabels={false} name={entry.displayName} />
                        <View testID="leaderboard-flex-seal" style={[styles.seal, { borderColor: palette.champagne }]}>
                            <Text style={[styles.sealValue, { color: theme.colors.text }]}>{formatPercent(input.purity)}</Text>
                            <Text style={[styles.sealLabel, { color: theme.colors.textSecondary }]}>CP</Text>
                        </View>
                    </View>
                    {medals.length > 0 ? (
                        <View style={styles.medals}>
                            {medals.map((medal) => <AxisMedal key={`${medal.axis}-${medal.place}`} medal={medal} size={36} />)}
                        </View>
                    ) : null}
                    <View style={[styles.footerLine, { backgroundColor: palette.champagneBorder }]} />
                    <Text style={[styles.footer, { color: theme.colors.textSecondary }]}>{input.footer}</Text>
                </View>
                <View style={styles.actions}>
                    <Pressable
                        testID="leaderboard-flex-copy"
                        accessibilityRole="button"
                        accessibilityLabel={Platform.OS === 'web' ? t('lmc.leaderboard.flexCopy') : t('lmc.leaderboard.flexWebOnly')}
                        accessibilityState={{ busy: status === 'busy', disabled: Platform.OS !== 'web' || status === 'busy' }}
                        disabled={Platform.OS !== 'web' || status === 'busy'}
                        onPress={() => void copy()}
                        style={({ pressed }) => [styles.primary, { backgroundColor: palette.champagne, opacity: Platform.OS !== 'web' ? 0.5 : pressed ? 0.85 : 1 }]}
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
                {statusText || Platform.OS !== 'web' ? (
                    <Text testID="leaderboard-flex-status" accessibilityLiveRegion="polite" style={[styles.status, { color: status === 'failed' ? palette.rankDown : theme.colors.textSecondary }]}>
                        {statusText ?? t('lmc.leaderboard.flexWebOnly')}
                    </Text>
                ) : null}
            </ScrollView>
        </UtilityDialog>
    );
}

const styles = StyleSheet.create(() => ({
    body: { padding: 20, gap: 16 },
    card: { borderWidth: 1, borderRadius: 20, paddingVertical: 24, paddingHorizontal: 20, alignItems: 'center', gap: 6 },
    tier: { fontSize: 12, lineHeight: 16, letterSpacing: 1, ...Typography.default('semiBold') },
    name: { fontSize: 20, lineHeight: 26, ...Typography.default('semiBold') },
    archetype: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    statsRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', alignSelf: 'stretch', marginTop: 8 },
    rank: { fontSize: 32, lineHeight: 38, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    points: { fontSize: 24, lineHeight: 30, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    unit: { fontSize: 11, lineHeight: 15, ...Typography.default() },
    streak: { alignSelf: 'flex-start', fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    radarRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    seal: { width: 64, height: 64, borderRadius: 32, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
    sealValue: { fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    sealLabel: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    medals: { flexDirection: 'row', gap: 16, marginTop: 4 },
    footerLine: { alignSelf: 'stretch', height: StyleSheet.hairlineWidth, marginTop: 12 },
    footer: { fontSize: 11, lineHeight: 15, ...Typography.default() },
    actions: { flexDirection: 'row', gap: 8 },
    primary: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 40, borderRadius: 12 },
    primaryText: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    secondary: { minHeight: 40, paddingHorizontal: 16, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    secondaryText: { fontSize: 13, lineHeight: 18, ...Typography.default() },
    status: { fontSize: 12, lineHeight: 16, textAlign: 'center', ...Typography.default() },
}));
