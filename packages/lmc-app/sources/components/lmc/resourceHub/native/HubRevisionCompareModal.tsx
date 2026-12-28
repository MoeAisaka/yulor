import * as React from 'react';
import { ActivityIndicator, ScrollView, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import {
    fetchHubResourceRevisions,
    type HubResource,
    type HubResourceRevision,
    type HubResourceRevisionsResponse,
} from '@/sync/apiNativeHub';
import { getDateLocale, t } from '@/text';
import { webStyle } from '../../briefings/loungeTheme';
import { computeRevisionDiffs } from './hubEnhancements';
import { HubLayer } from './HubLayer';
import { HubChip, HubTool } from './HubOpening';
import { digits, medium, plain, useHubPalette } from './hubTheme';

export const HubRevisionCompareModal = React.memo(function HubRevisionCompareModal({
    resource,
    onClose,
}: {
    resource: HubResource;
    onClose: () => void;
}) {
    const c = useHubPalette();
    const { width, height } = useWindowDimensions();
    const wide = width >= 680;
    const [data, setData] = React.useState<HubResourceRevisionsResponse | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState<string | null>(null);
    const [baseIdx, setBaseIdx] = React.useState(1);
    const [targetIdx, setTargetIdx] = React.useState(0);
    const [showAll, setShowAll] = React.useState(false);

    React.useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        fetchHubResourceRevisions(resource.id)
            .then((res) => {
                if (cancelled) return;
                setData(res);
                setTargetIdx(0);
                setBaseIdx(res.revisions.length > 0 ? 1 : 0);
                setLoading(false);
            })
            .catch(() => {
                if (cancelled) return;
                setError(t('lmc.hub.revLoadFailed'));
                setLoading(false);
            });
        return () => { cancelled = true; };
    }, [resource.id]);

    const versions = React.useMemo<Array<{ rev: HubResourceRevision; isCurrent: boolean; label: string }>>(() => {
        if (!data) return [];
        const fmt = (ts: number) => new Date(ts).toLocaleString(getDateLocale(), {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
        return [
            { rev: data.current, isCurrent: true, label: `${t('lmc.hub.revCurrent')} · ${fmt(data.current.savedAt)}` },
            ...data.revisions.map((rev, i) => ({
                rev,
                isCurrent: false,
                label: `v-${i + 1} · ${fmt(rev.savedAt)}`,
            })),
        ];
    }, [data]);

    const beforeEntry = versions[baseIdx] ?? versions[versions.length - 1];
    const afterEntry = versions[targetIdx] ?? versions[0];
    const diffs = React.useMemo(
        () => (beforeEntry && afterEntry ? computeRevisionDiffs(beforeEntry.rev, afterEntry.rev) : []),
        [beforeEntry, afterEntry],
    );
    const changedCount = diffs.filter((d) => d.changed).length;
    const shownDiffs = showAll ? diffs : diffs.filter((d) => d.changed);

    return (
        <HubLayer onClose={onClose}>
            <View
                testID="hub-revision-modal"
                style={{
                    flex: 1,
                    backgroundColor: 'rgba(0,0,0,0.58)',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: wide ? 24 : 12,
                }}
            >
                <Pressable interaction="none" accessibilityRole="button" accessibilityLabel={t('lmc.hub.hideDetails')} onPress={onClose} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} />
                <View
                    style={[
                        {
                            width: '100%',
                            maxWidth: 780,
                            maxHeight: Math.min(760, Math.max(420, height - (wide ? 48 : 24))),
                            borderRadius: 22,
                            backgroundColor: c.paper,
                            borderWidth: 1,
                            borderColor: c.line,
                            overflow: 'hidden',
                        },
                        webStyle({ boxShadow: '0 24px 64px -16px rgba(0,0,0,0.45)' }),
                    ]}
                >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 15, borderBottomWidth: 1, borderBottomColor: c.line }}>
                        <Ionicons name="git-compare-outline" size={18} color={c.ink} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text numberOfLines={1} style={{ fontSize: 16, lineHeight: 23, color: c.ink, ...medium }}>
                                {t('lmc.hub.revTitle')}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.sub, ...plain }}>
                                {resource.name}
                            </Text>
                        </View>
                        <HubTool testID="hub-revision-close" size={32} icon="close" label={t('lmc.hub.hideDetails')} onPress={onClose} />
                    </View>

                    {loading ? (
                        <View style={{ padding: 48, alignItems: 'center', justifyContent: 'center' }}>
                            <ActivityIndicator color={c.sub} />
                        </View>
                    ) : error ? (
                        <View style={{ padding: 36, alignItems: 'center', gap: 8 }}>
                            <Text style={{ fontSize: 14, color: c.sub }}>{error}</Text>
                        </View>
                    ) : versions.length < 2 ? (
                        <View style={{ padding: 36, alignItems: 'center', gap: 6 }}>
                            <Text style={{ fontSize: 15, color: c.ink, ...medium }}>{t('lmc.hub.revEmpty')}</Text>
                            <Text style={{ fontSize: 13, color: c.sub }}>{t('lmc.hub.revEmptyBody')}</Text>
                        </View>
                    ) : (
                        <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
                            <View style={{ gap: 10 }}>
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 12, color: c.sub, ...plain }}>{t('lmc.hub.revBaseline')}</Text>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                        {versions.map((v, idx) => (
                                            <HubChip
                                                key={`base-${v.rev.revision}-${idx}`}
                                                testID={`hub-rev-base-${idx}`}
                                                label={v.label}
                                                on={idx === baseIdx}
                                                onPress={() => setBaseIdx(idx)}
                                            />
                                        ))}
                                    </View>
                                </View>
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 12, color: c.sub, ...plain }}>{t('lmc.hub.revTarget')}</Text>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                        {versions.map((v, idx) => (
                                            <HubChip
                                                key={`target-${v.rev.revision}-${idx}`}
                                                testID={`hub-rev-target-${idx}`}
                                                label={v.label}
                                                on={idx === targetIdx}
                                                onPress={() => setTargetIdx(idx)}
                                            />
                                        ))}
                                    </View>
                                </View>
                            </View>

                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 4, borderTopWidth: 1, borderTopColor: c.line }}>
                                <Text style={{ fontSize: 13, color: c.sub, ...digits }}>
                                    {t('lmc.hub.revDiffSummary', { count: changedCount })}
                                    {beforeEntry?.rev.savedByName || afterEntry?.rev.savedByName
                                        ? ` · ${beforeEntry?.rev.savedByName || '—'} → ${afterEntry?.rev.savedByName || '—'}`
                                        : ''}
                                </Text>
                                <Pressable
                                    testID="hub-rev-toggle-all"
                                    accessibilityRole="button"
                                    onPress={() => setShowAll((prev) => !prev)}
                                    style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, backgroundColor: c.fill }}
                                >
                                    <Text style={{ fontSize: 12, color: c.ink, ...plain }}>
                                        {showAll ? t('lmc.hub.revChangedOnly') : t('lmc.hub.revShowAll')}
                                    </Text>
                                </Pressable>
                            </View>

                            {shownDiffs.length === 0 ? (
                                <View style={{ paddingVertical: 24, alignItems: 'center' }}>
                                    <Text style={{ fontSize: 13, color: c.sub }}>{t('lmc.hub.revNoDiff')}</Text>
                                </View>
                            ) : (
                                <View style={{ gap: 10 }}>
                                    {shownDiffs.map((row) => (
                                        <View
                                            key={row.key}
                                            testID={`hub-rev-diff-${row.key}`}
                                            style={{
                                                borderRadius: 14,
                                                borderWidth: 1,
                                                borderColor: c.line,
                                                backgroundColor: c.canvas,
                                                padding: 12,
                                                gap: 8,
                                            }}
                                        >
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                                <Text style={{ fontSize: 12, color: c.sub, ...medium }}>
                                                    {t(row.labelKey)}
                                                </Text>
                                                {row.changed ? (
                                                    <View style={{ paddingHorizontal: 7, paddingVertical: 1, borderRadius: 8, backgroundColor: c.fill }}>
                                                        <Text style={{ fontSize: 11, color: c.ink }}>{t('lmc.hub.revChanged')}</Text>
                                                    </View>
                                                ) : null}
                                            </View>
                                            {row.changed ? (
                                                <View style={{ flexDirection: wide ? 'row' : 'column', gap: 8 }}>
                                                    <View style={{ flex: 1, minWidth: 0, borderRadius: 10, padding: 10, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line }}>
                                                        <Text style={{ fontSize: 11, color: c.mute, marginBottom: 4 }}>{t('lmc.hub.revBefore')}</Text>
                                                        <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub, ...plain }}>{row.before || '—'}</Text>
                                                    </View>
                                                    <View style={{ flex: 1, minWidth: 0, borderRadius: 10, padding: 10, backgroundColor: c.paper, borderWidth: 1, borderColor: c.ink }}>
                                                        <Text style={{ fontSize: 11, color: c.ink, marginBottom: 4, ...medium }}>{t('lmc.hub.revAfter')}</Text>
                                                        <Text style={{ fontSize: 13, lineHeight: 20, color: c.ink, ...plain }}>{row.after || '—'}</Text>
                                                    </View>
                                                </View>
                                            ) : (
                                                <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub, ...plain }}>{row.after || '—'}</Text>
                                            )}
                                        </View>
                                    ))}
                                </View>
                            )}
                        </ScrollView>
                    )}
                </View>
            </View>
        </HubLayer>
    );
});
