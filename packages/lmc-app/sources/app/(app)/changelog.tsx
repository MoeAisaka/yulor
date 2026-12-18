import { APP_REPOSITORY } from '@/brand';
import { Text } from '@/components/StyledText';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, View, Image as RNImage, ScrollView } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { layout } from '@/components/layout';
import { usePaneFill, usePaneInset } from '@/components/lmc/settings/flatSettings';
import { uiStableGutter } from '@/components/ui/tokens';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { MOBILE_GLASS_HEADER_HEIGHT } from '@/components/navigation/headerMetrics';
import { getChangelogEntries, getLatestTitle, loadChangelogData, setLastViewedTitle, type ChangelogEntry } from '@/changelog';
import {
    parseChangelogEntry,
    parseInlineCodeSegments,
    type ChangelogItemKind,
    type ParsedChangelogEntry,
} from '@/changelog/formatEntry';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, t } from '@/text';
import { formatChangelogEntryForMember } from '@/changelog/memberView';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { canViewOperationalDetails } from '@/utils/lmc/technicalViewer';
import { openExternalUrl } from '@/utils/openExternalUrl';

// Changelog images must be bundled, so each path used in CHANGELOG.md needs an entry here
const CHANGELOG_IMAGES: Record<string, number> = {
    'images/mouse-on-the-phone.webp': require('@/changelog/images/mouse-on-the-phone.webp'),
};

type SummarySegment =
    | { type: 'text'; text: string }
    | { type: 'link'; label: string; url: string }
    | { type: 'image'; path: string };

const SUMMARY_INLINE = /!\[[^\]]*\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)/g;

function parseSummary(summary: string): SummarySegment[] {
    const segments: SummarySegment[] = [];
    let last = 0;
    for (const match of summary.matchAll(SUMMARY_INLINE)) {
        if (match.index! > last) {
            segments.push({ type: 'text', text: summary.slice(last, match.index) });
        }
        if (match[1]) {
            segments.push({ type: 'image', path: match[1] });
        } else {
            segments.push({ type: 'link', label: match[2], url: match[3] });
        }
        last = match.index! + match[0].length;
    }
    if (last < summary.length) {
        segments.push({ type: 'text', text: summary.slice(last) });
    }
    return segments;
}

function SummaryLine({ summary }: { summary: string }) {
    return (
        <Text style={styles.leadText}>
            {parseSummary(summary).map((segment, index) => {
                if (segment.type === 'image') {
                    const source = CHANGELOG_IMAGES[segment.path];
                    return source ? (
                        <RNImage key={index} source={source} style={styles.summaryImage} resizeMode="contain" />
                    ) : null;
                }
                if (segment.type === 'link') {
                    return (
                        <Text
                            key={index}
                            accessibilityRole="link"
                            style={styles.summaryLink}
                            {...(Platform.OS === 'web'
                                ? { onClick: () => openExternalUrl(segment.url) } as any
                                : { onPress: () => openExternalUrl(segment.url) })}
                        >
                            {segment.label}
                        </Text>
                    );
                }
                return <Text key={index}>{segment.text}</Text>;
            })}
        </Text>
    );
}

const lineHeight15 = (fontSize: number): number =>
    Platform.OS === 'web' ? ('1.5' as unknown as number) : Math.round(fontSize * 1.5);

function RichInlineText({ text, style }: { text: string; style: any }) {
    const segments = useMemo(() => parseInlineCodeSegments(text), [text]);
    return (
        <Text style={style}>
            {segments.map((seg, idx) => {
                if (seg.type === 'code') {
                    return (
                        <Text key={idx} style={styles.inlineCode}>
                            {` ${seg.text} `}
                        </Text>
                    );
                }
                if (seg.type === 'bold') {
                    return (
                        <Text key={idx} style={styles.inlineBold}>
                            {seg.text}
                        </Text>
                    );
                }
                return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
            })}
        </Text>
    );
}

function getKindMeta(kind: ChangelogItemKind, dark: boolean): { label: string; bg: string; fg: string; dot: string } {
    switch (kind) {
        case 'fix':
            return {
                label: t('lmc.changelog.tagFix'),
                bg: dark ? 'rgba(16, 185, 129, 0.16)' : 'rgba(16, 185, 129, 0.11)',
                fg: dark ? '#6EE7B7' : '#047857',
                dot: dark ? '#34D399' : '#10B981',
            };
        case 'security':
            return {
                label: t('lmc.changelog.tagSecurity'),
                bg: dark ? 'rgba(245, 158, 11, 0.16)' : 'rgba(245, 158, 11, 0.12)',
                fg: dark ? '#FCD34D' : '#B45309',
                dot: dark ? '#FBBF24' : '#D97706',
            };
        case 'feature':
            return {
                label: t('lmc.changelog.tagFeature'),
                bg: dark ? 'rgba(59, 130, 246, 0.18)' : 'rgba(0, 96, 240, 0.10)',
                fg: dark ? '#93C5FD' : '#0052CC',
                dot: dark ? '#60A5FA' : '#0060F0',
            };
        default:
            return {
                label: t('lmc.changelog.tagImprove'),
                bg: dark ? 'rgba(139, 92, 246, 0.18)' : 'rgba(124, 58, 237, 0.10)',
                fg: dark ? '#C4B5FD' : '#6D28D9',
                dot: dark ? '#A78BFA' : '#7C3AED',
            };
    }
}

const ReleaseCard = React.memo(function ReleaseCard({
    entry,
    rawMarkdown,
    isLatest,
    isLast,
    expanded,
    onToggle,
}: {
    entry: ParsedChangelogEntry;
    rawMarkdown: string;
    isLatest: boolean;
    isLast: boolean;
    expanded: boolean;
    onToggle: () => void;
}) {
    const { theme } = useUnistyles();
    const titleImage = entry.titleImage ? CHANGELOG_IMAGES[entry.titleImage] : undefined;
    const itemCount = entry.items.length;
    const previewChips = useMemo(
        () => entry.items
            .map((item) => ({ kind: item.kind, label: (item.title ?? item.body).replace(/`/g, '') }))
            .filter((item) => item.label.length > 0),
        [entry.items],
    );

    return (
        <View style={styles.timelineRow}>
            {/* Left timeline rail */}
            <View style={styles.railCol}>
                <View
                    style={[
                        styles.railDot,
                        isLatest
                            ? {
                                backgroundColor: theme.dark ? '#60A5FA' : '#0060F0',
                                borderColor: theme.dark ? 'rgba(96, 165, 250, 0.28)' : 'rgba(0, 96, 240, 0.22)',
                            }
                            : {
                                backgroundColor: theme.dark ? '#4B5563' : '#CBD5E1',
                                borderColor: 'transparent',
                            },
                    ]}
                />
                {!isLast && <View style={styles.railLine} />}
            </View>

            {/* Release card */}
            <View
                style={[
                    styles.card,
                    isLatest && (theme.dark ? styles.cardLatestDark : styles.cardLatestLight),
                ]}
            >
                <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    onPress={onToggle}
                    style={({ pressed }) => [styles.cardHeader, pressed && { opacity: 0.78 }]}
                >
                    <View style={styles.metaRow}>
                        <View style={styles.metaLeft}>
                            {entry.version ? (
                                <View style={[styles.verPill, isLatest && styles.verPillLatest]}>
                                    <Text style={[styles.verPillText, isLatest && styles.verPillTextLatest]}>
                                        {`v${entry.version}`}
                                    </Text>
                                </View>
                            ) : null}
                            {isLatest ? (
                                <View style={styles.latestBadge}>
                                    <Text style={styles.latestBadgeText}>{t('lmc.changelog.latestBadge')}</Text>
                                </View>
                            ) : null}
                            {entry.date ? (
                                <Text style={styles.dateText}>{entry.date}</Text>
                            ) : null}
                        </View>
                        <View style={styles.metaRight}>
                            {itemCount > 0 ? (
                                <Text style={styles.countText}>
                                    {t('lmc.changelog.changeCount', { count: itemCount })}
                                </Text>
                            ) : null}
                            <SmoothChevron
                                expanded={expanded}
                                mode="down-up"
                                size={15}
                                color={theme.colors.textSecondary}
                            />
                        </View>
                    </View>

                    <View style={styles.headlineRow}>
                        <Text
                            numberOfLines={expanded ? undefined : 2}
                            style={[styles.headlineText, isLatest && styles.headlineTextLatest]}
                        >
                            {entry.headline}
                        </Text>
                        {titleImage ? (
                            <Image source={titleImage} style={{ width: 22, height: 22 }} contentFit="contain" />
                        ) : null}
                    </View>

                    {(previewChips.length > 0 || Boolean(entry.lead)) ? (
                        <SmoothCollapsible expanded={!expanded}>
                            {previewChips.length > 0 ? (
                                <View style={styles.chipRow}>
                                    {previewChips.slice(0, 3).map((chip, idx) => {
                                        const meta = getKindMeta(chip.kind, theme.dark);
                                        return (
                                            <View key={idx} style={styles.previewChip}>
                                                <View style={[styles.previewDot, { backgroundColor: meta.dot }]} />
                                                <Text numberOfLines={1} style={styles.previewChipText}>
                                                    {chip.label}
                                                </Text>
                                            </View>
                                        );
                                    })}
                                    {previewChips.length > 3 ? (
                                        <View style={styles.previewMoreChip}>
                                            <Text style={styles.previewMoreText}>{`+${previewChips.length - 3}`}</Text>
                                        </View>
                                    ) : null}
                                </View>
                            ) : entry.lead ? (
                                <Text numberOfLines={2} style={styles.collapsedSummary}>
                                    {entry.lead}
                                </Text>
                            ) : null}
                        </SmoothCollapsible>
                    ) : null}
                </Pressable>

                <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                    <View style={styles.cardBody}>
                        <View style={styles.cardDivider} />
                        {entry.lead ? (
                            <View style={styles.leadBox}>
                                {entry.hasRichSummary
                                    ? <SummaryLine summary={entry.lead} />
                                    : <RichInlineText text={entry.lead} style={styles.leadText} />}
                            </View>
                        ) : null}

                        {entry.useRawMarkdownFallback ? (
                            <View style={{ marginTop: 6 }}>
                                <MarkdownView markdown={rawMarkdown} />
                            </View>
                        ) : (
                            <View style={styles.itemsList}>
                                {entry.items.map((item, idx) => {
                                    const meta = getKindMeta(item.kind, theme.dark);
                                    return (
                                        <View key={idx} style={styles.changeRow}>
                                            <View style={[styles.kindPill, { backgroundColor: meta.bg }]}>
                                                <Text style={[styles.kindPillText, { color: meta.fg }]}>
                                                    {meta.label}
                                                </Text>
                                            </View>
                                            <View style={styles.changeCol}>
                                                {item.title ? (
                                                    <RichInlineText text={item.title} style={styles.changeTitle} />
                                                ) : null}
                                                {item.body ? (
                                                    <RichInlineText
                                                        text={item.body}
                                                        style={item.title ? styles.changeBody : styles.changeTitle}
                                                    />
                                                ) : null}
                                                {item.subItems.length > 0 ? (
                                                    <View style={styles.subList}>
                                                        {item.subItems.map((sub, subIdx) => (
                                                            <View key={subIdx} style={styles.subRow}>
                                                                <Text style={styles.subBullet}>•</Text>
                                                                <View style={{ flex: 1, minWidth: 0 }}>
                                                                    {sub.title ? (
                                                                        <RichInlineText
                                                                            text={`**${sub.title}**${sub.body ? `：${sub.body}` : ''}`}
                                                                            style={styles.subBody}
                                                                        />
                                                                    ) : (
                                                                        <RichInlineText text={sub.body} style={styles.subBody} />
                                                                    )}
                                                                </View>
                                                            </View>
                                                        ))}
                                                    </View>
                                                ) : null}
                                            </View>
                                        </View>
                                    );
                                })}
                            </View>
                        )}
                    </View>
                </SmoothCollapsible>
            </View>
        </View>
    );
});

export default function ChangelogScreen() {
    const { theme } = useUnistyles();
    const [rawEntries, setRawEntries] = useState<ChangelogEntry[]>(() => getChangelogEntries());
    const [loading, setLoading] = useState<boolean>(() => getChangelogEntries().length === 0);
    const safeArea = useSafeAreaInsets();
    const fill = usePaneFill();
    const inset = usePaneInset();
    const indicatorTopInset = safeArea.top + MOBILE_GLASS_HEADER_HEIGHT;

    const currentAccount = useCurrentLmcAccount();
    // Administrators and co-administrators read the full engineering notes; members get product-level highlights.
    const isTechnicalViewer = canViewOperationalDetails(currentAccount);
    const parsedEntries = useMemo(
        () => rawEntries.map((raw) => {
            const parsed = parseChangelogEntry(raw);
            return { raw, parsed: isTechnicalViewer ? parsed : formatChangelogEntryForMember(parsed, getCurrentLanguage()) };
        }),
        [rawEntries, isTechnicalViewer],
    );

    const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>(() => (
        rawEntries[0] ? { [rawEntries[0].title]: true } : {}
    ));

    useEffect(() => {
        let cancelled = false;
        const cachedTitle = getLatestTitle();
        if (cachedTitle) {
            setLastViewedTitle(cachedTitle);
        }
        void loadChangelogData().then((data) => {
            if (cancelled) return;
            setRawEntries(data.entries);
            setLoading(false);
            if (data.entries[0]) {
                setExpandedKeys((prev) => (
                    Object.keys(prev).length > 0 ? prev : { [data.entries[0].title]: true }
                ));
            }
            if (data.latestTitle) {
                setLastViewedTitle(data.latestTitle);
            }
        });
        return () => {
            cancelled = true;
        };
    }, []);

    if (loading) {
        return (
            <View style={styles.emptyState}>
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
            </View>
        );
    }

    if (parsedEntries.length === 0) {
        return (
            <View style={styles.emptyState}>
                <Text style={styles.emptyText}>
                    {t('changelog.noEntriesAvailable')}
                </Text>
            </View>
        );
    }

    const allExpanded = parsedEntries.every(({ raw }) => Boolean(expandedKeys[raw.title]));

    const toggleOne = (key: string) => {
        setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
    };

    const toggleAll = () => {
        if (allExpanded) {
            setExpandedKeys(rawEntries[0] ? { [rawEntries[0].title]: true } : {});
        } else {
            const next: Record<string, boolean> = {};
            for (const entry of rawEntries) next[entry.title] = true;
            setExpandedKeys(next);
        }
    };

    return (
        <ScrollView
            style={[styles.scroll, Platform.OS === 'web' && fill && uiStableGutter]}
            contentContainerStyle={[
                styles.content,
                fill && { maxWidth: '100%', paddingHorizontal: inset },
                {
                    paddingTop: Platform.OS === 'ios' ? safeArea.top + MOBILE_GLASS_HEADER_HEIGHT + 12 : 12,
                    paddingBottom: Math.max(28, safeArea.bottom + 20),
                },
            ]}
            automaticallyAdjustsScrollIndicatorInsets={Platform.OS !== 'ios'}
            scrollIndicatorInsets={Platform.OS === 'ios' ? { top: indicatorTopInset } : undefined}
        >
            <View style={styles.topBar}>
                <View style={styles.topLeft}>
                    <Text style={styles.totalText}>
                        {t('lmc.changelog.releaseCount', { count: parsedEntries.length })}
                    </Text>
                    <Pressable
                        testID="changelog-toggle-all"
                        accessibilityRole="button"
                        onPress={toggleAll}
                        style={({ pressed }) => [styles.topBtn, pressed && { opacity: 0.7 }]}
                    >
                        <Text style={styles.topBtnText}>
                            {allExpanded ? t('lmc.changelog.collapseAll') : t('lmc.changelog.expandAll')}
                        </Text>
                    </Pressable>
                </View>
                <Pressable
                    testID="changelog-github-releases"
                    accessibilityRole="link"
                    onPress={() => void openExternalUrl(`${APP_REPOSITORY}/releases`)}
                    style={({ pressed }) => [styles.topBtn, pressed && { opacity: 0.7 }]}
                >
                    <Ionicons name="logo-github" size={13} color={theme.colors.text} />
                    <Text style={styles.topBtnText}>{t('lmc.changelog.githubReleases')}</Text>
                    <Ionicons name="open-outline" size={12} color={theme.colors.textSecondary} />
                </Pressable>
            </View>

            <View style={styles.timeline}>
                {parsedEntries.map(({ raw, parsed }, index) => (
                    <ReleaseCard
                        key={raw.title}
                        entry={parsed}
                        rawMarkdown={raw.markdown}
                        isLatest={index === 0}
                        isLast={index === parsedEntries.length - 1}
                        expanded={Boolean(expandedKeys[raw.title])}
                        onToggle={() => toggleOne(raw.title)}
                    />
                ))}
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    scroll: {
        flex: 1,
    },
    content: {
        paddingHorizontal: 16,
        maxWidth: layout.maxWidth,
        alignSelf: 'center',
        width: '100%',
    },
    topBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 8,
        marginBottom: 14,
    },
    topLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    totalText: {
        fontSize: 12.5,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    topBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.10)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.04)' : theme.colors.surfaceHigh,
    },
    topBtnText: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    timeline: {
        gap: 10,
    },
    timelineRow: {
        flexDirection: 'row',
        alignItems: 'stretch',
        gap: 10,
    },
    railCol: {
        width: 14,
        alignItems: 'center',
        paddingTop: 18,
    },
    railDot: {
        width: 10,
        height: 10,
        borderRadius: 5,
        borderWidth: 2,
    },
    railLine: {
        flex: 1,
        width: 1.5,
        marginTop: 6,
        marginBottom: -14,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.09)',
    },
    card: {
        flex: 1,
        minWidth: 0,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.08)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.025)' : theme.colors.surface,
        overflow: 'hidden',
    },
    cardLatestLight: {
        borderColor: 'rgba(0, 96, 240, 0.22)',
        backgroundColor: theme.colors.surface,
    },
    cardLatestDark: {
        borderColor: 'rgba(96, 165, 250, 0.28)',
        backgroundColor: 'rgba(59, 130, 246, 0.05)',
    },
    cardHeader: {
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 7,
    },
    metaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    metaLeft: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 6,
    },
    metaRight: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        flexShrink: 0,
    },
    verPill: {
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 7,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.06)',
    },
    verPillLatest: {
        backgroundColor: theme.dark ? 'rgba(59, 130, 246, 0.22)' : 'rgba(0, 96, 240, 0.11)',
    },
    verPillText: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.text,
        ...Typography.mono('semiBold'),
    },
    verPillTextLatest: {
        color: theme.dark ? '#93C5FD' : '#0052CC',
    },
    latestBadge: {
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 6,
        backgroundColor: theme.dark ? '#2563EB' : '#0060F0',
    },
    latestBadgeText: {
        fontSize: 10.5,
        lineHeight: 14,
        color: '#FFFFFF',
        ...Typography.default('semiBold'),
    },
    dateText: {
        fontSize: 11.5,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.mono(),
    },
    countText: {
        fontSize: 11.5,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    headlineRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    headlineText: {
        flex: 1,
        minWidth: 0,
        fontSize: 14,
        lineHeight: lineHeight15(14),
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    headlineTextLatest: {
        fontSize: 15,
        lineHeight: lineHeight15(15),
    },
    chipRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 6,
        marginTop: 1,
    },
    previewChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        maxWidth: 230,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 7,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.04)',
    },
    previewDot: {
        width: 6,
        height: 6,
        borderRadius: 3,
        flexShrink: 0,
    },
    previewChipText: {
        fontSize: 11.5,
        lineHeight: 15,
        color: theme.colors.textSecondary,
        flexShrink: 1,
        ...Typography.default(),
    },
    previewMoreChip: {
        paddingHorizontal: 7,
        paddingVertical: 3,
        borderRadius: 7,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.04)',
    },
    previewMoreText: {
        fontSize: 11,
        lineHeight: 15,
        color: theme.colors.textSecondary,
        ...Typography.mono('semiBold'),
    },
    collapsedSummary: {
        fontSize: 12.5,
        lineHeight: lineHeight15(12.5),
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    cardBody: {
        paddingHorizontal: 14,
        paddingBottom: 14,
    },
    cardDivider: {
        height: StyleSheet.hairlineWidth,
        backgroundColor: theme.colors.divider,
        marginBottom: 12,
    },
    leadBox: {
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 10,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(15, 23, 42, 0.035)',
        marginBottom: 14,
    },
    leadText: {
        fontSize: 13,
        lineHeight: lineHeight15(13),
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    itemsList: {
        gap: 12,
    },
    changeRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
    },
    kindPill: {
        minWidth: 42,
        paddingHorizontal: 7,
        paddingVertical: 2.5,
        borderRadius: 6,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 1,
        flexShrink: 0,
    },
    kindPillText: {
        fontSize: 11,
        lineHeight: 15,
        ...Typography.default('semiBold'),
    },
    changeCol: {
        flex: 1,
        minWidth: 0,
        gap: 4,
    },
    changeTitle: {
        fontSize: 13.5,
        lineHeight: lineHeight15(13.5),
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    changeBody: {
        fontSize: 13,
        lineHeight: lineHeight15(13),
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    inlineCode: {
        fontSize: 11.5,
        lineHeight: lineHeight15(11.5),
        color: theme.colors.text,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.06)',
        borderRadius: 4,
        ...Typography.mono(),
    },
    inlineBold: {
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    subList: {
        marginTop: 6,
        paddingLeft: 9,
        borderLeftWidth: 1.5,
        borderLeftColor: theme.colors.divider,
        gap: 6,
    },
    subRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 6,
    },
    subBullet: {
        fontSize: 12,
        lineHeight: lineHeight15(12),
        color: theme.colors.textSecondary,
    },
    subBody: {
        fontSize: 12.5,
        lineHeight: lineHeight15(12.5),
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    summaryLink: {
        textDecorationLine: 'underline',
        cursor: 'pointer',
    },
    summaryImage: {
        width: 18,
        height: 18,
        transform: [{ translateY: 3 }],
    },
    emptyState: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 40,
        backgroundColor: theme.colors.groupped.background,
    },
    emptyText: {
        ...Typography.default('regular'),
        fontSize: 15,
        lineHeight: 22,
        color: theme.colors.textSecondary,
    },
}));
