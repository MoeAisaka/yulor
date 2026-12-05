import * as React from 'react';
import { Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { storage } from '@/sync/storage';
import type { Machine, Session } from '@/sync/storageTypes';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { collectNeedsAttentionItems, type NeedsAttentionKind } from '@/utils/lmc/needsAttention';
import { lmcColors } from './lmcColors';

const DEFAULT_VISIBLE_LIMIT = 5;

const styles = StyleSheet.create((theme) => ({
    card: {
        marginTop: 6,
        marginBottom: 4,
        marginHorizontal: 2,
        borderRadius: 12,
        borderWidth: 1,
        overflow: 'hidden',
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        paddingHorizontal: 10,
        paddingVertical: 8,
    },
    dot: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    headerTitle: {
        fontSize: 12.5,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    countPill: {
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 999,
        minWidth: 18,
        alignItems: 'center',
    },
    countText: {
        fontSize: 11,
        color: '#FFFFFF',
        ...Typography.mono('semiBold'),
    },
    list: {
        paddingHorizontal: 6,
        paddingBottom: 6,
        gap: 3,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderRadius: 9,
    },
    kindPill: {
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 6,
        flexShrink: 0,
    },
    kindText: {
        fontSize: 10.5,
        ...Typography.default('semiBold'),
    },
    body: {
        flex: 1,
        minWidth: 0,
        gap: 1,
    },
    title: {
        fontSize: 13,
        lineHeight: 17,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    subtitle: {
        fontSize: 11,
        lineHeight: 14,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    trailing: {
        fontSize: 10.5,
        color: theme.colors.textSecondary,
        ...Typography.default(),
        flexShrink: 0,
    },
    showMoreButton: {
        alignItems: 'center',
        paddingVertical: 4,
        borderRadius: 8,
    },
}));

function badgeSpec(kind: NeedsAttentionKind, colors: ReturnType<typeof lmcColors>) {
    switch (kind) {
        case 'permission':
            return { label: t('lmc.workspace.needsAttentionPermission'), fg: '#D97706', bg: 'rgba(217, 119, 6, 0.14)' };
        case 'browser':
            return { label: t('lmc.workspace.needsAttentionBrowser'), fg: '#D97706', bg: 'rgba(217, 119, 6, 0.14)' };
        case 'input':
            return { label: t('lmc.workspace.needsAttentionInput'), fg: '#EA580C', bg: 'rgba(234, 88, 12, 0.14)' };
        case 'task_review':
            return { label: t('lmc.workspace.needsAttentionReview'), fg: colors.brand, bg: `${colors.brand}1A` };
        case 'done':
            return { label: t('lmc.workspace.needsAttentionDone'), fg: '#16A34A', bg: 'rgba(22, 163, 74, 0.14)' };
    }
}

export interface NeedsAttentionInboxProps {
    sessions: readonly Session[];
    machines: readonly Machine[];
    lockedSessionIds: readonly string[];
    selectedSessionId?: string | null;
    now: number;
    onNavigate?: () => void;
}

/**
 * Global cross-machine "Needs You" inbox pinned at the top of the sidebar.
 * Renders nothing when no session needs approval, sign-in, reply, or review.
 */
export const NeedsAttentionInbox = React.memo(function NeedsAttentionInbox({
    sessions,
    machines,
    lockedSessionIds,
    selectedSessionId,
    now,
    onNavigate,
}: NeedsAttentionInboxProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const navigateToSession = useNavigateToSession();
    const unreadSessionIds = storage((state) => state.unreadSessionIds);
    const [manualExpanded, setManualExpanded] = React.useState<boolean | null>(null);
    const [showAll, setShowAll] = React.useState(false);

    const summary = React.useMemo(
        () => collectNeedsAttentionItems({
            sessions,
            machines,
            unreadSessionIds,
            lockedSessionIds,
            now,
        }),
        [sessions, machines, unreadSessionIds, lockedSessionIds, now],
    );

    if (summary.items.length === 0) return null;

    const hasUrgent = summary.urgentCount > 0;
    const expanded = manualExpanded ?? hasUrgent;
    const accentColor = hasUrgent ? '#D97706' : '#16A34A';
    const visibleItems = showAll ? summary.items : summary.items.slice(0, DEFAULT_VISIBLE_LIMIT);
    const remainingCount = summary.items.length - visibleItems.length;

    return (
        <View
            testID="needs-attention-inbox"
            style={[
                styles.card,
                {
                    borderColor: hasUrgent ? 'rgba(217, 119, 6, 0.36)' : 'rgba(22, 163, 74, 0.30)',
                    backgroundColor: hasUrgent ? 'rgba(217, 119, 6, 0.06)' : 'rgba(22, 163, 74, 0.05)',
                },
            ]}
        >
            <Pressable
                testID="needs-attention-toggle"
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                onPress={() => setManualExpanded(!expanded)}
                style={({ pressed }) => [styles.header, { opacity: pressed ? 0.72 : 1 }]}
            >
                <View style={[styles.dot, { backgroundColor: accentColor }]} />
                <Text style={styles.headerTitle}>{t('lmc.workspace.needsAttentionTitle')}</Text>
                <View style={[styles.countPill, { backgroundColor: accentColor }]}>
                    <Text style={styles.countText}>{summary.items.length}</Text>
                </View>
                <View style={{ flex: 1 }} />
                <Ionicons
                    name={expanded ? 'chevron-up' : 'chevron-down'}
                    size={15}
                    color={theme.colors.textSecondary}
                />
            </Pressable>

            {expanded && (
                <View style={styles.list}>
                    {visibleItems.map((item) => {
                        const badge = badgeSpec(item.kind, colors);
                        const active = item.sessionId === selectedSessionId;
                        const subline = item.machineName
                            ? `${item.machineName} · ${item.reasonText}`
                            : item.reasonText;
                        return (
                            <Pressable
                                key={item.sessionId}
                                testID={`needs-attention-row-${item.sessionId}`}
                                accessibilityRole="button"
                                onPress={() => {
                                    navigateToSession(item.sessionId);
                                    onNavigate?.();
                                }}
                                style={({ pressed }) => [
                                    styles.row,
                                    {
                                        backgroundColor: active
                                            ? theme.colors.surfaceSelected
                                            : pressed
                                                ? theme.colors.surfacePressed
                                                : theme.colors.surface,
                                        opacity: Platform.OS !== 'web' && pressed ? 0.78 : 1,
                                    },
                                ]}
                            >
                                <View style={[styles.kindPill, { backgroundColor: badge.bg }]}>
                                    <Text style={[styles.kindText, { color: badge.fg }]}>{badge.label}</Text>
                                </View>
                                <View style={styles.body}>
                                    <Text numberOfLines={1} style={styles.title}>
                                        {item.title}
                                    </Text>
                                    <Text numberOfLines={1} style={styles.subtitle}>
                                        {subline}
                                    </Text>
                                </View>
                                <Text style={styles.trailing}>{item.trailing}</Text>
                            </Pressable>
                        );
                    })}
                    {remainingCount > 0 && (
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => setShowAll(true)}
                            style={({ pressed }) => [styles.showMoreButton, { opacity: pressed ? 0.65 : 1 }]}
                        >
                            <Text style={{ fontSize: 11.5, color: colors.brand, ...Typography.default('semiBold') }}>
                                {t('lmc.workspace.needsAttentionShowAll', { count: summary.items.length })}
                            </Text>
                        </Pressable>
                    )}
                    {showAll && summary.items.length > DEFAULT_VISIBLE_LIMIT && (
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => setShowAll(false)}
                            style={({ pressed }) => [styles.showMoreButton, { opacity: pressed ? 0.65 : 1 }]}
                        >
                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {t('lmc.workspace.needsAttentionShowLess')}
                            </Text>
                        </Pressable>
                    )}
                </View>
            )}
        </View>
    );
});
