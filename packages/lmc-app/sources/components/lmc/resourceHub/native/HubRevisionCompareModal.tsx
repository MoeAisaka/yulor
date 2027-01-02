import { BusySlot } from '@/components/ui/BusySlot';
import * as React from 'react';
import { ActivityIndicator, ScrollView, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import {
    downloadHubRevision,
    fetchHubResourceRevisions,
    restoreHubRevision,
    type HubResource,
    type HubResourceRevision,
    type HubResourceRevisionsResponse,
} from '@/sync/apiNativeHub';
import { getCurrentLanguage, getDateLocale, isChineseLanguage, t } from '@/text';
import { fileSize } from '@/utils/fileSize';
import { isWeb, webStyle } from '../../briefings/loungeTheme';
import { showToast } from '../../Toast';
import { downloadOriginal, hubActionFailure } from './hubActions';
import { computeRevisionDiffs } from './hubEnhancements';
import { HubLayer } from './HubLayer';
import { HubChip, HubTool } from './HubOpening';
import { digits, medium, plain, useHubPalette } from './hubTheme';

type Tab = 'history' | 'compare';

export const HubRevisionCompareModal = React.memo(function HubRevisionCompareModal({
    resource,
    onPreviewRevision,
    onUploadNewVersion,
    onClose,
}: {
    resource: HubResource;
    onPreviewRevision?: (rev: HubResourceRevision | null) => void;
    onUploadNewVersion?: (() => void) | null;
    onClose: () => void;
}) {
    const c = useHubPalette();
    const zh = isChineseLanguage(getCurrentLanguage());
    const { width, height } = useWindowDimensions();
    const wide = width >= 680;
    const [tab, setTab] = React.useState<Tab>('history');
    const [data, setData] = React.useState<HubResourceRevisionsResponse | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState<string | null>(null);
    const [baseIdx, setBaseIdx] = React.useState(1);
    const [targetIdx, setTargetIdx] = React.useState(0);
    const [showAll, setShowAll] = React.useState(false);
    const [busyRev, setBusyRev] = React.useState<string | null>(null);

    const load = React.useCallback(() => {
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

    React.useEffect(() => load(), [load, resource.editRevision]);

    const versions = React.useMemo<Array<{ rev: HubResourceRevision; isCurrent: boolean; tag: string; timeText: string; label: string }>>(() => {
        if (!data) return [];
        const fmt = (ts: number) => new Date(ts).toLocaleString(getDateLocale(), {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
        const curTag = data.current.versionLabel || `V${data.current.versionNumber ?? (data.revisions.length + 1)}`;
        const curTime = fmt(data.current.savedAt);
        return [
            { rev: data.current, isCurrent: true, tag: curTag, timeText: curTime, label: `${curTag} (${t('lmc.hub.revCurrent')}) · ${curTime}` },
            ...data.revisions.map((rev, i) => {
                const tag = rev.versionLabel || `V${rev.versionNumber ?? Math.max(1, data.revisions.length - i)}`;
                const timeText = fmt(rev.savedAt);
                return {
                    rev,
                    isCurrent: false,
                    tag,
                    timeText,
                    label: `${tag} · ${timeText}`,
                };
            }),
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

    const handleRestore = async (rev: HubResourceRevision, tag: string) => {
        if (busyRev) return;
        setBusyRev(rev.revision);
        try {
            const restored = await restoreHubRevision(resource.id, rev.revision, resource.editRevision);
            const verText = restored.versionLabel || (restored.versionNumber ? `V${restored.versionNumber}` : '');
            const msg = restored.reviewStatus === 'pending'
                ? (zh ? `已基于 ${tag} 生成 ${verText || '新版本'}（原受限快照），已转入待本人确认公开，暂仅自己可见` : `Restored ${tag} as ${verText || 'new version'} (previously restricted) — awaiting your confirmation before colleagues can view`)
                : (zh ? `已基于 ${tag} 生成新版本 ${verText}`.trim() : `Restored ${tag} as ${verText || 'new version'}`);
            showToast(msg, 'success');
            load();
        } catch (err) {
            showToast(hubActionFailure(err), 'error');
        } finally {
            setBusyRev(null);
        }
    };

    const handleDownload = async (rev: HubResourceRevision, isCurrent: boolean) => {
        try {
            if (isCurrent) await downloadOriginal(resource);
            else await downloadHubRevision(resource, rev);
        } catch (err) {
            showToast(hubActionFailure(err), 'error');
        }
    };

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
                        <Ionicons name="layers-outline" size={18} color={c.ink} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text numberOfLines={1} style={{ fontSize: 16, lineHeight: 23, color: c.ink, ...medium }}>
                                {zh ? `版本管理 · 共 ${Math.max(1, versions.length)} 版` : `Versions (${Math.max(1, versions.length)})`}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.sub, ...plain }}>
                                {resource.name}
                            </Text>
                        </View>
                        {isWeb && resource.canEdit && onUploadNewVersion ? (
                            <Pressable
                                testID="hub-rev-upload-new"
                                accessibilityRole="button"
                                onPress={() => { onClose(); onUploadNewVersion(); }}
                                style={{ height: 32, borderRadius: 16, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: c.ink }}
                            >
                                <Ionicons name="cloud-upload-outline" size={14} color={c.onInk} />
                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.onInk, ...medium }}>
                                    {zh ? '上传新版本' : 'New version'}
                                </Text>
                            </Pressable>
                        ) : null}
                        <HubTool testID="hub-revision-close" size={32} icon="close" label={t('lmc.hub.hideDetails')} onPress={onClose} />
                    </View>

                    {!loading && !error && versions.length > 0 ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 20, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: c.line, backgroundColor: c.canvas }}>
                            <HubChip
                                testID="hub-rev-tab-history"
                                label={zh ? `版本列表 (${versions.length})` : `History (${versions.length})`}
                                on={tab === 'history'}
                                onPress={() => setTab('history')}
                            />
                            <HubChip
                                testID="hub-rev-tab-compare"
                                label={zh ? '字段对比' : 'Compare'}
                                on={tab === 'compare'}
                                onPress={() => setTab('compare')}
                            />
                        </View>
                    ) : null}

                    {loading ? (
                        <View style={{ padding: 48, alignItems: 'center', justifyContent: 'center' }}>
                            <ActivityIndicator color={c.sub} />
                        </View>
                    ) : error ? (
                        <View style={{ padding: 36, alignItems: 'center', gap: 8 }}>
                            <Text style={{ fontSize: 14, color: c.sub }}>{error}</Text>
                        </View>
                    ) : tab === 'history' ? (
                        <ScrollView contentContainerStyle={{ padding: 20, gap: 10 }}>
                            {versions.map((entry, idx) => {
                                const isBundle = resource.kind === 'hosted_bundle';
                                const hasRevFile = isBundle ? Boolean(entry.rev.hasBundle) : Boolean(entry.rev.hasAsset);
                                const canPreview = Boolean(resource.hosted && onPreviewRevision && (entry.isCurrent || entry.rev.hasAsset));
                                const canDownload = Boolean(isWeb && (resource.hosted || isBundle) && resource.canDownload && (entry.isCurrent || hasRevFile));
                                const canRestore = Boolean(!entry.isCurrent && resource.canEdit && ((!resource.hosted && !isBundle) || hasRevFile));
                                const restoring = busyRev === entry.rev.revision;
                                return (
                                    <View
                                        key={`${entry.rev.revision}-${idx}`}
                                        testID={`hub-rev-item-${idx}`}
                                        style={{
                                            borderRadius: 14,
                                            borderWidth: 1,
                                            borderColor: entry.isCurrent ? c.ink : c.line,
                                            backgroundColor: c.canvas,
                                            padding: 14,
                                            gap: 8,
                                        }}
                                    >
                                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                            <View style={{ paddingHorizontal: 9, paddingVertical: 2, borderRadius: 10, backgroundColor: entry.isCurrent ? c.ink : c.fill }}>
                                                <Text style={{ fontSize: 12, lineHeight: 18, color: entry.isCurrent ? c.onInk : c.ink, ...medium }}>
                                                    {entry.tag}
                                                </Text>
                                            </View>
                                            {entry.isCurrent ? (
                                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.ink, ...medium }}>
                                                    {zh ? '当前版本' : 'Current'}
                                                </Text>
                                            ) : null}
                                            <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub, ...digits }}>
                                                {[entry.rev.savedByName || null, entry.timeText, entry.rev.size ? fileSize(entry.rev.size) : null].filter(Boolean).join(' · ')}
                                            </Text>
                                        </View>
                                        {entry.rev.changeNote ? (
                                            <Text style={{ fontSize: 13, lineHeight: 20, color: c.ink, ...plain }}>
                                                {entry.rev.changeNote}
                                            </Text>
                                        ) : null}
                                        {entry.rev.filename ? (
                                            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}>
                                                {entry.rev.filename}
                                            </Text>
                                        ) : null}
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 2 }}>
                                            {canPreview ? (
                                                <Pressable
                                                    testID={`hub-rev-preview-${idx}`}
                                                    accessibilityRole="button"
                                                    onPress={() => {
                                                        onClose();
                                                        onPreviewRevision?.(entry.isCurrent ? null : entry.rev);
                                                    }}
                                                    style={{ height: 30, borderRadius: 15, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: entry.isCurrent ? c.ink : c.fill }}
                                                >
                                                    <Ionicons name="eye-outline" size={14} color={entry.isCurrent ? c.onInk : c.ink} />
                                                    <Text style={{ fontSize: 12, lineHeight: 18, color: entry.isCurrent ? c.onInk : c.ink, ...medium }}>
                                                        {entry.isCurrent ? (zh ? '阅读当前版' : 'Open current') : (zh ? '预览此版' : 'Preview')}
                                                    </Text>
                                                </Pressable>
                                            ) : null}
                                            {canDownload ? (
                                                <Pressable
                                                    testID={`hub-rev-download-${idx}`}
                                                    accessibilityRole="button"
                                                    onPress={() => void handleDownload(entry.rev, entry.isCurrent)}
                                                    style={{ height: 30, borderRadius: 15, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: c.fill }}
                                                >
                                                    <Ionicons name="download-outline" size={14} color={c.ink} />
                                                    <Text style={{ fontSize: 12, lineHeight: 18, color: c.ink, ...plain }}>
                                                        {zh ? '下载' : 'Download'}
                                                    </Text>
                                                </Pressable>
                                            ) : null}
                                            {!entry.isCurrent ? (
                                                <Pressable
                                                    testID={`hub-rev-diff-btn-${idx}`}
                                                    accessibilityRole="button"
                                                    onPress={() => { setBaseIdx(idx); setTargetIdx(0); setTab('compare'); }}
                                                    style={{ height: 30, borderRadius: 15, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: c.fill }}
                                                >
                                                    <Ionicons name="git-compare-outline" size={14} color={c.ink} />
                                                    <Text style={{ fontSize: 12, lineHeight: 18, color: c.ink, ...plain }}>
                                                        {zh ? '对比当前' : 'Diff'}
                                                    </Text>
                                                </Pressable>
                                            ) : null}
                                            {canRestore ? (
                                                <Pressable
                                                    testID={`hub-rev-restore-${idx}`}
                                                    accessibilityRole="button"
                                                    disabled={busyRev !== null}
                                                    onPress={() => void handleRestore(entry.rev, entry.tag)}
                                                    style={{ height: 30, borderRadius: 15, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: c.fill, opacity: busyRev !== null && !restoring ? 0.5 : 1 }}
                                                >
                                                    <BusySlot busy={restoring} color={c.ink} size={14}><Ionicons name="arrow-undo-outline" size={14} color={c.ink} /></BusySlot>
                                                    <Text style={{ fontSize: 12, lineHeight: 18, color: c.ink, ...medium }}>
                                                        {zh ? '恢复为此版' : 'Restore'}
                                                    </Text>
                                                </Pressable>
                                            ) : null}
                                            {!entry.isCurrent && resource.hosted && !entry.rev.hasAsset ? (
                                                <Text style={{ fontSize: 12, lineHeight: 28, color: c.mute, ...plain }}>
                                                    {zh ? '早期快照仅保留元信息' : 'Metadata snapshot only'}
                                                </Text>
                                            ) : null}
                                        </View>
                                    </View>
                                );
                            })}
                            {versions.length < 2 ? (
                                <Text style={{ fontSize: 12, lineHeight: 19, color: c.sub, textAlign: 'center', paddingVertical: 8 }}>
                                    {zh ? '后续每次更新文件或关键内容都会自动归档历史版本，可随时预览、下载或无损恢复。' : 'Future updates automatically archive each version for preview, download, or non-destructive restore.'}
                                </Text>
                            ) : null}
                        </ScrollView>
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
