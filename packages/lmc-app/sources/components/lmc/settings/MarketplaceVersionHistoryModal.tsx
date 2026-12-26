import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiFont, uiRadius, uiSpace, uiTones, type UiTone } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import {
    MARKETPLACE_CHANGE_NOTE_MAX,
    fetchMarketplaceItemVersions,
    rollbackMarketplaceItem,
    type MarketplaceItemVersion,
    type MarketplaceItemVersionsResponse,
    type MarketplaceItemView,
    type MarketplaceVersionSnapshot,
} from '@/sync/apiMarketplace';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { lmcColors } from '../lmcColors';
import { FloatingBlurShell } from './MarketplaceDialogShell';
import { DialogButton, FieldInput, Notice, VersionPill } from './MarketplaceEditOverlay';
import { describeCredentialEffect, describeMcp, describeVersionChanges, editNeedsReview, hasVersionHistory, isFunctionalChange } from './marketplaceVersions';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';

type HistoryState =
    | { status: 'loading' | 'missing' | 'error'; data: null }
    | { status: 'ready'; data: MarketplaceItemVersionsResponse };

const LOADING: HistoryState = { status: 'loading', data: null };

function formatTime(at: number, zh: boolean): string {
    return Number.isFinite(at) ? new Date(at).toLocaleString(zh ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
}

function Tag({ label, tone, testID }: { label: string; tone: UiTone; testID?: string }) {
    const { theme } = useUnistyles();
    const colors = uiTones(theme)[tone];
    return (
        <View testID={testID} style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: uiRadius.tag, backgroundColor: colors.bg }}>
            <Text style={{ ...uiFont.micro, color: colors.fg, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
}

function SnapshotPreview({ snapshot, zh, testID }: { snapshot: MarketplaceVersionSnapshot; zh: boolean; testID: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const name = zh ? snapshot.name : snapshot.nameEn || snapshot.name;
    const description = zh ? snapshot.description : snapshot.descriptionEn || snapshot.description;
    const content = snapshot.skill?.content ?? snapshot.workflow?.content ?? snapshot.context?.content;
    return (
        <View testID={testID} style={{ gap: uiSpace.sm, padding: uiSpace.md, borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: colors.subtle }}>
            <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{name}</Text>
            {description ? <Text style={{ ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>{description}</Text> : null}
            {snapshot.mcp ? describeMcp(snapshot.mcp, zh).map(({ label, value }) => (
                <View key={label} style={{ flexDirection: 'row', gap: uiSpace.sm }}>
                    <Text style={{ width: 72, flexShrink: 0, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{label}</Text>
                    <Text selectable style={{ flex: 1, minWidth: 0, ...uiFont.caption, color: theme.colors.text, ...Typography.mono() }}>{value}</Text>
                </View>
            )) : null}
            {content ? (
                <ScrollView nestedScrollEnabled style={{ maxHeight: 260 }}>
                    <Text selectable style={{ ...uiFont.caption, lineHeight: 18, color: theme.colors.text, ...Typography.mono() }}>{content}</Text>
                </ScrollView>
            ) : null}
        </View>
    );
}

function VersionRow({ entry, current, currentVersion, last, canRestore, review, scope, zh, onRestore }: {
    entry: MarketplaceItemVersion;
    current: MarketplaceVersionSnapshot | undefined;
    currentVersion: number;
    last: boolean;
    canRestore: boolean;
    review: boolean;
    scope: MarketplaceItemView['scope'];
    zh: boolean;
    onRestore: (version: number, note: string) => Promise<string | null>;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [open, setOpen] = React.useState(false);
    const [confirming, setConfirming] = React.useState(false);
    const [note, setNote] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const confirmRef = React.useRef<View>(null);
    React.useEffect(() => {
        // Opened near the lower edge, its buttons would be out of sight.
        const node = Platform.OS === 'web' && confirming ? confirmRef.current as unknown as { scrollIntoView?: (options: object) => void } | null : null;
        node?.scrollIntoView?.({ block: 'nearest' });
    }, [confirming]);
    const { version } = entry;
    const isCurrent = version === currentVersion;
    const changes = React.useMemo(() => (isCurrent || !current ? null : describeVersionChanges(entry.snapshot, current, zh)), [entry.snapshot, current, isCurrent, zh]);
    const same = changes?.length === 0;
    const credentials = current ? describeCredentialEffect(entry.snapshot, current, scope, zh) : null;
    // The server writes this one itself when no note was given; the badge already says it.
    const ownNote = entry.changeNote && entry.changeNote !== `回滚至 v${entry.rolledBackFromVersion}` ? entry.changeNote : null;
    const secondary = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };

    const restore = async () => {
        if (busy) return;
        setBusy(true);
        setError(null);
        const failure = await onRestore(version, note);
        // On success the new list has replaced this row's state already.
        setBusy(false);
        if (failure) setError(failure);
        else { setConfirming(false); setNote(''); }
    };

    return (
        <View testID={`marketplace-version-${version}`} style={{ flexDirection: 'row', gap: uiSpace.md }}>
            <View style={{ width: 10, alignItems: 'center' }}>
                <View style={{ width: 10, height: 10, marginTop: 6, borderRadius: 5, borderWidth: 2, borderColor: isCurrent ? colors.brand : colors.border, backgroundColor: isCurrent ? colors.brand : theme.colors.surface }} />
                {last ? null : <View style={{ flex: 1, width: 1, marginTop: 4, marginBottom: -4, backgroundColor: theme.colors.divider }} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 4, paddingBottom: last ? 0 : uiSpace.lg }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.mono('semiBold') }}>{`v${version}`}</Text>
                    {isCurrent ? <Tag testID="marketplace-version-current" label={zh ? '当前版本' : 'Current'} tone="accent" /> : null}
                    {entry.rolledBackFromVersion ? <Tag testID={`marketplace-version-rolled-back-${version}`} label={zh ? `回滚自 v${entry.rolledBackFromVersion}` : `Restored from v${entry.rolledBackFromVersion}`} tone="warning" /> : null}
                </View>
                <Text style={secondary}>{[formatTime(entry.createdAt, zh), entry.actorName].filter(Boolean).join(' · ')}</Text>
                {ownNote ? <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{ownNote}</Text> : null}
                {changes ? (
                    <Text testID={`marketplace-version-changes-${version}`} style={secondary}>
                        {same ? (zh ? '内容与当前版本相同' : 'Same content as the current version') : (canRestore ? (zh ? '恢复后会改变：' : 'Restoring changes: ') : (zh ? '与当前版本不同：' : 'Differs from the current version: ')) + changes.join(zh ? '、' : ', ')}
                    </Text>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm, marginTop: 2 }}>
                    <Pressable
                        testID={`marketplace-version-toggle-${version}`}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: open }}
                        aria-expanded={open}
                        onPress={() => setOpen((value) => !value)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 28, paddingHorizontal: uiSpace.sm, marginLeft: -uiSpace.sm, borderRadius: uiRadius.tag }}
                    >
                        <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>{open ? (zh ? '收起内容' : 'Hide content') : (zh ? '查看内容' : 'Show content')}</Text>
                        <SmoothChevron expanded={open} mode="down-up" size={13} color={colors.brandInk} />
                    </Pressable>
                    {canRestore && !isCurrent && !same && !confirming ? (
                        <Pressable
                            testID={`marketplace-version-restore-${version}`}
                            accessibilityRole="button"
                            onPress={() => { setConfirming(true); setError(null); }}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 28, paddingHorizontal: uiSpace.sm, borderRadius: uiRadius.tag }}
                        >
                            <Ionicons name="arrow-undo-outline" size={13} color={theme.colors.text} />
                            <Text style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '恢复此版本' : 'Restore'}</Text>
                        </Pressable>
                    ) : null}
                </View>
                <SmoothCollapsible expanded={open} unmountWhenCollapsed style={{ marginTop: -4 }}>
                    <View style={{ paddingTop: 4 }}><SnapshotPreview testID={`marketplace-version-content-${version}`} snapshot={entry.snapshot} zh={zh} /></View>
                </SmoothCollapsible>
                {confirming ? (
                    <View ref={confirmRef} testID={`marketplace-version-confirm-${version}`} style={{ gap: 10, padding: uiSpace.md, borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider }}>
                        <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>
                            {(zh ? `把内容恢复到 v${version}？会发布为 v${currentVersion + 1}，现有版本都会保留。` : `Restore v${version}? It is published as v${currentVersion + 1} and every existing version is kept.`)
                                + (credentials ? (zh ? '' : ' ') + credentials : '')
                                + (review ? (zh ? '共享给团队的副本需要重新审核。' : ' The copy shared with the team goes back to review.') : '')}
                        </Text>
                        <FieldInput testID="marketplace-version-note" label={zh ? '说明（可选）' : 'Note (optional)'} value={note} onChangeText={setNote} maxLength={MARKETPLACE_CHANGE_NOTE_MAX} editable={!busy} placeholder={zh ? '为什么恢复' : 'Why it is restored'} />
                        {error ? <Text testID="marketplace-version-error" style={{ ...uiFont.bodySm, color: uiTones(theme).danger.fg }}>{error}</Text> : null}
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: uiSpace.sm }}>
                            <DialogButton testID="marketplace-version-confirm-cancel" label={zh ? '取消' : 'Cancel'} onPress={() => setConfirming(false)} disabled={busy} />
                            <DialogButton testID="marketplace-version-confirm-restore" label={zh ? '确认恢复' : 'Restore'} onPress={() => void restore()} primary busy={busy} />
                        </View>
                    </View>
                ) : null}
            </View>
        </View>
    );
}

/** Every kept version of a personal, community or team item. Those who may edit it can bring one back. */
export function MarketplaceVersionHistoryModal({ item, isManager, onClose, onEdit, onRestored }: {
    item: MarketplaceItemView;
    isManager: boolean;
    onClose: () => void;
    onEdit?: () => void;
    /** Called after a version was restored, to read the marketplace again. */
    onRestored: () => Promise<void> | void;
}) {
    const { theme } = useUnistyles();
    const zh = isChineseLanguage(getCurrentLanguage());
    const [state, setState] = React.useState<HistoryState>(LOADING);
    const [restored, setRestored] = React.useState<{ from: number; now: number } | null>(null);
    const { id } = item;
    const scope = hasVersionHistory(item) ? item.scope : null;
    // Only the newest request may answer, and none after the dialog is gone.
    const asked = React.useRef(0);
    const load = React.useCallback(async () => {
        const run = ++asked.current;
        try {
            const data = scope ? await fetchMarketplaceItemVersions(id, scope) : null;
            if (run === asked.current) setState(data && Array.isArray(data.versions) ? { status: 'ready', data } : { status: 'missing', data: null });
        } catch (error) {
            const status = (error as { status?: number } | null)?.status;
            if (run === asked.current) setState({ status: status === 404 || status === 405 || status === 501 ? 'missing' : 'error', data: null });
        }
    }, [id, scope]);
    React.useEffect(() => {
        setState(LOADING);
        setRestored(null);
        void load();
        return () => { asked.current += 1; };
    }, [load]);

    const data = state.data;
    const target = data?.canEdit && data.editableItemId && data.editableScope ? { id: data.editableItemId, scope: data.editableScope } : null;
    const restore = async (version: number, note: string): Promise<string | null> => {
        if (!target) return zh ? '当前账号不能恢复这项能力' : 'This account cannot restore this capability';
        try {
            const answer = await rollbackMarketplaceItem(target.id, target.scope, version, note);
            setRestored({ from: version, now: answer.currentVersion });
        } catch (error) {
            return error instanceof Error ? error.message : (zh ? '恢复失败，请重试' : 'Could not restore. Try again.');
        }
        // Restored either way; a failed re-read is not a failed restore.
        await Promise.allSettled([load(), Promise.resolve(onRestored())]);
        return null;
    };

    const versions = data?.versions ?? [];
    const current = versions.find((entry) => entry.version === data?.currentVersion)?.snapshot;
    const message = { ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() };
    return (
        <FloatingBlurShell visible title={zh ? '版本历史' : 'Version history'} subtitle={zh ? item.name : item.nameEn} onClose={onClose} maxWidth={600} testID="marketplace-versions-modal">
            {data ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: uiSpace.sm }}>
                    <VersionPill testID="marketplace-versions-current" version={data.currentVersion} />
                    <Text style={{ flexGrow: 1, flexShrink: 1, ...message }}>
                        {(zh ? `共 ${versions.length} 个版本` : `${versions.length} ${versions.length === 1 ? 'version' : 'versions'}`) + (target ? '' : (zh ? ' · 只读' : ' · read-only'))}
                    </Text>
                    {target && onEdit ? <DialogButton testID="marketplace-versions-edit" icon="create-outline" label={zh ? '编辑 / 发布新版本' : 'Edit / new version'} onPress={onEdit} /> : null}
                </View>
            ) : null}
            {restored ? <Notice testID="marketplace-versions-restored" tone="success" icon="checkmark-circle-outline" text={zh ? `已恢复 v${restored.from} 的内容，当前为 v${restored.now}` : `Restored the content of v${restored.from}. The current version is v${restored.now}`} /> : null}
            {state.status === 'loading' ? (
                <View testID="marketplace-versions-loading" style={{ paddingVertical: uiSpace.xl, alignItems: 'center' }}><ActivityIndicator size="small" color={theme.colors.textSecondary} /></View>
            ) : state.status === 'missing' ? (
                <Text testID="marketplace-versions-missing" style={message}>{zh ? '没有可用的版本历史。服务端可能还不支持，或者这项能力已被移除。' : 'There is no version history. The server may not support it yet, or this capability has been removed.'}</Text>
            ) : state.status === 'error' ? (
                <View testID="marketplace-versions-error" style={{ alignItems: 'flex-start', gap: uiSpace.sm }}>
                    <Text style={message}>{zh ? '版本历史读取失败。' : 'Could not load the version history.'}</Text>
                    <DialogButton testID="marketplace-versions-retry" label={zh ? '重试' : 'Try again'} onPress={() => { setState(LOADING); void load(); }} />
                </View>
            ) : (
                <View testID="marketplace-versions-list">
                    {versions.map((entry, index) => (
                        <VersionRow
                            key={entry.version}
                            entry={entry}
                            current={current}
                            currentVersion={data!.currentVersion}
                            last={index === versions.length - 1}
                            canRestore={target !== null}
                            review={editNeedsReview(item, isManager) && Boolean(current && isFunctionalChange(entry.snapshot, current))}
                            scope={item.scope}
                            zh={zh}
                            onRestore={restore}
                        />
                    ))}
                </View>
            )}
        </FloatingBlurShell>
    );
}
