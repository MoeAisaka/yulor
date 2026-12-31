import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
    fetchWorkshopItemVersions,
    rollbackWorkshopItem,
    type PointsShopItemDef,
    type WorkshopItemVersionsResponse,
    type WorkshopPendingRevisionView,
    type WorkshopRevisionSnapshotView,
} from '@/sync/apiHonors';
import { refreshHonorDirectory, refreshMyHonors, useHonorDirectory } from '@/sync/useMemberHonors';
import { SettingsBadge, SettingsButton, useSettingsTokens } from '../settings/settingsPrimitives';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { honorCopy, honorZh, type HonorCopy } from './honorCopy';
import { ShopItemPreview } from './ShopItemPreview';

/** The item as one of its versions looks: that version's artwork and words, the item's own id, kind and price. */
export function withWorkshopSnapshot<T extends PointsShopItemDef>(item: T, snapshot: WorkshopRevisionSnapshotView): T {
    return {
        ...item,
        nameZh: snapshot.nameZh,
        nameEn: snapshot.nameEn,
        descriptionZh: snapshot.descriptionZh,
        descriptionEn: snapshot.descriptionEn,
        titleZh: snapshot.titleZh,
        titleEn: snapshot.titleEn,
        badgeTextZh: snapshot.badgeTextZh,
        badgeTextEn: snapshot.badgeTextEn,
        rarityTag: snapshot.rarityTag,
        assetUrl: snapshot.assetUrl,
        stickerAssetUrl: snapshot.stickerAssetUrl ?? null,
        frameScale: snapshot.frameScale,
        frameOffsetY: snapshot.frameOffsetY,
        bubbleTint: snapshot.bubbleTint ?? null,
        bubbleScrim: snapshot.bubbleScrim ?? null,
        titlePalette: snapshot.titlePalette ?? null,
        titleEffect: snapshot.titleEffect ?? null,
        titleIconPosition: snapshot.titleIconPosition ?? null,
        shellSkinConfig: snapshot.shellSkinConfig ?? null,
    };
}

/** The newer version of a live item that waits for an admin, or null. */
export function revisionInReview(item: PointsShopItemDef): WorkshopPendingRevisionView | null {
    return item.reviewStatus === 'published' && item.pendingRevision?.reviewStatus === 'pending' ? item.pendingRevision : null;
}

/** Whether an admin has something to decide: a first submission, or a new version of a live item. */
export function awaitsWorkshopReview(item: PointsShopItemDef): boolean {
    return item.source === 'workshop' && (item.reviewStatus === 'pending' || revisionInReview(item) !== null);
}

/** The item's version number when it has one to show. */
export function workshopVersionOf(item: PointsShopItemDef): number | null {
    return typeof item.version === 'number' && item.version >= 1 ? item.version : null;
}

export function VersionBadge({ item, copy, testID }: { item: PointsShopItemDef; copy: HonorCopy; testID?: string }) {
    const version = workshopVersionOf(item);
    return version === null ? null : <SettingsBadge testID={testID} label={copy.versionLabel(version)} />;
}

export function openWorkshopVersions(item: PointsShopItemDef, onChanged?: () => void) {
    Modal.show({ component: WorkshopVersionsDialog, props: { item, onChanged }, animateExit: true });
}

/** Version number and history in one small button, for a shop card where every row counts. */
export function VersionChip({ item, copy, zh, testID }: { item: PointsShopItemDef; copy: HonorCopy; zh: boolean; testID: string }) {
    const tokens = useSettingsTokens();
    const version = workshopVersionOf(item);
    if (version === null) return null;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={copy.versionsA11y(zh ? item.nameZh : item.nameEn, version)}
            onPress={() => openWorkshopVersions(item)}
            hitSlop={4}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 22, paddingHorizontal: 8, borderRadius: tokens.radius.pill, borderWidth: 1, borderColor: tokens.border }}
        >
            <Ionicons name="time-outline" size={11} color={tokens.theme.colors.textSecondary} />
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: tokens.theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>
                {`${copy.versionLabel(version)} · ${copy.versions}`}
            </Text>
        </Pressable>
    );
}

function versionTime(at: number, zh: boolean): string {
    return new Date(at).toLocaleString(zh ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * Every version of one workshop item, newest first. Its creator and admins can publish an old one
 * again: that asks twice, says what will happen, and always moves the version number forward.
 */
export function WorkshopVersionsDialog({ item, onChanged, onClose }: { item: PointsShopItemDef; onChanged?: () => void; onClose?: () => void }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const zh = honorZh();
    const copy = honorCopy(zh);
    const [data, setData] = React.useState<WorkshopItemVersionsResponse | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [confirming, setConfirming] = React.useState<number | null>(null);
    const [busy, setBusy] = React.useState(false);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const messageOf = (cause: unknown) => (cause instanceof Error && cause.message ? cause.message : honorCopy().failed);

    const load = React.useCallback(async () => {
        setError(null);
        try {
            const next = await fetchWorkshopItemVersions(item.id);
            if (mounted.current) setData(next);
        } catch (cause) {
            if (mounted.current) setError(messageOf(cause));
        }
    }, [item.id]);
    React.useEffect(() => { void load(); }, [load]);

    const rollback = async (version: number) => {
        if (busy) return;
        if (confirming !== version) { setConfirming(version); return; }
        setConfirming(null);
        setBusy(true);
        setError(null);
        try {
            const result = await rollbackWorkshopItem(item.id, { targetVersion: version });
            showToast(result.reviewRequired ? copy.versionRollbackQueued : copy.versionRollbackDone(result.currentVersion), 'success');
            void refreshMyHonors();
            void refreshHonorDirectory(true);
            onChanged?.();
            await load();
        } catch (cause) {
            if (mounted.current) setError(messageOf(cause));
        } finally {
            if (mounted.current) setBusy(false);
        }
    };

    const meta = { fontSize: 12, lineHeight: 16, color: colors.textSecondary, ...Typography.default() };
    const waiting = data?.pendingRevision?.reviewStatus === 'pending' ? data.pendingRevision : null;
    // Only the creator's own unapproved version goes back to review; an admin's rollback is the approval.
    const { myHonors, directory } = useHonorDirectory();
    const reviewed = item.reviewStatus === 'published' && !(myHonors?.canManage ?? directory?.viewer.canManage);
    return (
        <UtilityDialog title={copy.versionsTitle(zh ? item.nameZh : item.nameEn)} onClose={onClose} maxWidth={560} fitContent testID="workshop-versions">
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ padding: 16, gap: 12 }}>
                {error ? <Text testID="workshop-versions-error" accessibilityRole="alert" style={{ ...meta, color: tokens.tones.danger.fg }}>{error}</Text> : null}
                {!data ? (
                    error
                        ? <View style={{ flexDirection: 'row' }}><SettingsButton testID="workshop-versions-retry" size="sm" label={copy.retry} onPress={() => { void load(); }} /></View>
                        : <ActivityIndicator testID="workshop-versions-loading" size="small" color={colors.textSecondary} />
                ) : null}
                {data && data.versions.length === 0 ? <Text style={meta}>{copy.versionsEmpty}</Text> : null}
                {data?.versions.map((entry, index) => {
                    const current = entry.version === data.currentVersion;
                    const asking = confirming === entry.version;
                    const shown = withWorkshopSnapshot(item, entry.snapshot);
                    return (
                        <View key={entry.version} testID={`workshop-version-${entry.version}`} style={{ gap: 8, paddingTop: index === 0 ? 0 : 12, borderTopWidth: index === 0 ? 0 : 1, borderTopColor: tokens.border }}>
                            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                                <View style={{ width: item.kind === 'banner' ? 150 : 92, flexShrink: 0, borderRadius: tokens.radius.control, overflow: 'hidden' }}>
                                    <ShopItemPreview compact item={shown} zh={zh} name={item.creatorName || shown.nameZh} avatarUrl={item.creatorAvatarUrl} />
                                </View>
                                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                        <SettingsBadge testID={`workshop-version-label-${entry.version}`} tone={current ? 'accent' : 'neutral'} label={copy.versionLabel(entry.version)} />
                                        {current ? <SettingsBadge tone="accent" label={copy.versionCurrent} /> : null}
                                        {!entry.published ? <SettingsBadge testID={`workshop-version-draft-${entry.version}`} tone="warning" label={copy.versionDraft} /> : null}
                                        {entry.rolledBackFromVersion ? <SettingsBadge testID={`workshop-version-rolled-${entry.version}`} icon="arrow-undo-outline" label={copy.versionRolledBack(entry.rolledBackFromVersion)} /> : null}
                                    </View>
                                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: colors.text, ...Typography.default('semiBold') }}>{zh ? shown.nameZh : shown.nameEn}</Text>
                                    {entry.changeNote ? <Text testID={`workshop-version-note-${entry.version}`} style={{ ...meta, color: colors.text }}>{entry.changeNote}</Text> : null}
                                    <Text testID={`workshop-version-by-${entry.version}`} style={meta}>{copy.versionBy(entry.actorName || copy.versionUnknownActor, versionTime(entry.createdAt, zh))}</Text>
                                </View>
                            </View>
                            {data.canRollback && !current ? (
                                <View style={{ gap: 6 }}>
                                    {asking ? (
                                        <Text testID={`workshop-version-hint-${entry.version}`} accessibilityRole="alert" style={meta}>
                                            {[
                                                reviewed && !entry.published ? copy.versionRollbackReviewHint : copy.versionRollbackHint,
                                                waiting ? copy.versionRollbackDropsPending(waiting.targetVersion) : null,
                                            ].filter(Boolean).join(' ')}
                                        </Text>
                                    ) : null}
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                        <SettingsButton
                                            testID={`workshop-version-rollback-${entry.version}`}
                                            size="sm"
                                            variant={asking ? 'primary' : 'secondary'}
                                            icon={asking ? undefined : 'arrow-undo-outline'}
                                            label={asking ? copy.versionRollbackConfirm(entry.version) : copy.versionRollback}
                                            disabled={busy}
                                            onPress={() => { void rollback(entry.version); }}
                                        />
                                        {asking ? <SettingsButton testID={`workshop-version-cancel-${entry.version}`} size="sm" variant="ghost" label={copy.cancel} onPress={() => setConfirming(null)} /> : null}
                                    </View>
                                </View>
                            ) : null}
                        </View>
                    );
                })}
            </ScrollView>
        </UtilityDialog>
    );
}
