import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors, withAlpha } from '@/components/lmc/lmcColors';
import { HorizontalScrollRail } from '@/components/lmc/HorizontalScrollRail';
import { t } from '@/text';
import {
    LEADERBOARD_BOARDS,
    type LeaderboardBoardKey,
    type RankedLeaderboardEntry,
    type LeaderboardResponse,
} from '@/sync/apiLeaderboard';
import { formatBoardValue, LEADERBOARD_AXIS_ICONS, leaderboardBoardColor, leaderboardBoardLabel } from './leaderboardTheme';

const CARD_WIDTH = 132;

interface CardInfo {
    board: LeaderboardBoardKey;
    leader: string | null;
    value: string | null;
    count: number;
}

/** Leader and member count per board, from the server's summaries or worked out from the ranked lists. */
export function dimensionCardInfo(data: LeaderboardResponse, rankedByBoard: (board: LeaderboardBoardKey) => RankedLeaderboardEntry[]): CardInfo[] {
    return LEADERBOARD_BOARDS.map((board) => {
        const ranked = rankedByBoard(board);
        const top = ranked[0];
        if (board === 'total') {
            const leader = top && top.points > 0 ? top : null;
            return { board, leader: leader?.entry.displayName ?? null, value: leader ? formatBoardValue(board, leader.points) : null, count: ranked.filter((row) => row.points > 0).length };
        }
        const useTeamSummary = !data.topDeptId;
        const serverLeader = useTeamSummary ? data.axisLeaders?.[board] : undefined;
        const serverCount = useTeamSummary ? data.axisCounts?.[board] : undefined;
        const localLeader = top && top.qualified ? top : null;
        return {
            board,
            leader: serverLeader?.displayName ?? localLeader?.entry.displayName ?? null,
            value: serverLeader ? formatBoardValue(board, serverLeader.raw) : localLeader ? formatBoardValue(board, localLeader.points) : null,
            count: typeof serverCount === 'number' && Number.isFinite(serverCount) ? serverCount : ranked.filter((row) => row.points > 0).length,
        };
    });
}

/** Seven board cards (overall + six axes). Equal columns when wide, a clean 4+3 wrap grid on split desktop, or horizontal scroll on mobile. */
export const DimensionCards = React.memo(function DimensionCards({ cards, value, onChange, wide, layoutMode }: {
    cards: CardInfo[];
    value: LeaderboardBoardKey;
    onChange: (board: LeaderboardBoardKey) => void;
    wide?: boolean;
    layoutMode?: 'row' | 'wrap' | 'scroll';
}) {
    const mode = layoutMode ?? (wide ? 'row' : 'scroll');
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const content = cards.map((card) => {
        const active = card.board === value;
        const accent = leaderboardBoardColor(theme, card.board, colors.brandInk);
        return (
            <Pressable
                key={card.board}
                testID={`leaderboard-board-${card.board}`}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={leaderboardBoardLabel(card.board)}
                onPress={() => onChange(card.board)}
                style={[
                    styles.card,
                    mode === 'row' ? styles.cardWide : mode === 'wrap' ? styles.cardWrap : { width: CARD_WIDTH },
                    { borderColor: active ? withAlpha(accent, 0.45) : theme.colors.divider, backgroundColor: active ? withAlpha(accent, theme.dark ? 0.14 : 0.08) : theme.colors.surface },
                ]}
            >
                <View style={[styles.accent, { backgroundColor: active ? accent : 'transparent' }]} />
                <View style={styles.head}>
                    <Ionicons name={LEADERBOARD_AXIS_ICONS[card.board]} size={14} color={accent} />
                    <Text numberOfLines={1} style={[styles.label, { color: active ? accent : theme.colors.text }]}>{leaderboardBoardLabel(card.board)}</Text>
                </View>
                <Text numberOfLines={1} style={[styles.leader, { color: theme.colors.text }]}>{card.leader ?? t('lmc.leaderboard.axisNoLeader')}</Text>
                <View style={styles.foot}>
                    <Text numberOfLines={1} style={[styles.value, { color: theme.colors.text }]}>{card.value ?? '—'}</Text>
                    <Text numberOfLines={1} style={[styles.count, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.axisCount', { count: card.count })}</Text>
                </View>
            </Pressable>
        );
    });
    if (mode === 'row') {
        return <View testID="leaderboard-board" accessibilityRole="tablist" style={styles.grid}>{content}</View>;
    }
    if (mode === 'wrap') {
        return <View testID="leaderboard-board" accessibilityRole="tablist" style={styles.wrapGrid}>{content}</View>;
    }
    return (
        <HorizontalScrollRail testID="leaderboard-board" accessibilityRole="tablist" containerStyle={styles.stripScroll} style={styles.stripScroll} contentContainerStyle={styles.strip}>
            {content}
        </HorizontalScrollRail>
    );
});

const styles = StyleSheet.create(() => ({
    grid: { flexDirection: 'row', gap: 8, width: '100%', flexShrink: 0 },
    wrapGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, width: '100%', flexShrink: 0 },
    stripScroll: { flexGrow: 0, flexShrink: 0, width: '100%' },
    strip: { gap: 8, paddingRight: 4 },
    card: { borderWidth: 1, borderRadius: 12, paddingTop: 10, paddingBottom: 10, paddingHorizontal: 10, gap: 4, overflow: 'hidden', minHeight: 84 },
    cardWide: { flex: 1, minWidth: 0 },
    cardWrap: { flexGrow: 1, flexBasis: '23%', minWidth: 132 },
    accent: { position: 'absolute', top: 0, left: 0, right: 0, height: 3 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    label: { flex: 1, fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    leader: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    foot: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 4 },
    value: { fontSize: 15, lineHeight: 20, flexShrink: 1, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    count: { fontSize: 11, lineHeight: 15, flexShrink: 0, ...Typography.default() },
}));
