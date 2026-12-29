import * as React from 'react';
import { Image, ScrollView, TextInput, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { SmoothChevron, SmoothCollapsible } from '../../SmoothCollapsible';
import { smoothScroll } from '@/hooks/usePaneMotion';
import { Modal } from '@/modal';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { createHubComment, deleteHubComment, fetchHubComments, fetchHubResource, useNativeHubStore, type HubAccessGroup, type HubMember, type HubResource, type HubResourceComment, type HubResourceRevision } from '@/sync/apiNativeHub';
import { getCurrentLanguage, getDateLocale, isChineseLanguage, t } from '@/text';
import { fileSize } from '@/utils/fileSize';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { isWeb, webData, webStyle } from '../../briefings/loungeTheme';
import { showToast } from '../../Toast';
import { copyHubAddress, copyHubDirectLink, downloadOriginal, executiveAction, hubActionFailure, openHubLink, openHubRepo, removeHubResource, toggleFavorite, toggleLike } from './hubActions';
import { HubInlineText, saveInline } from './HubInlineText';
import { HubLabelPicker, HubTypePicker } from './HubLabels';
import { HubLayer } from './HubLayer';
import { HubMiniature } from './HubMiniature';
import { MAX_COMMENT, audienceLabels, insertMention, isHubApp, markPieces, mentionQuery, mentionedIds, type HubMention } from './hubModel';
import { HubOpening, HubTool, HubChip } from './HubOpening';
import { HubReviewBar } from './HubReview';
import { HubRevisionCompareModal } from './HubRevisionCompareModal';
import { HubTurntable } from './HubTurntable';
import { medium, plain, stage, useHubPalette } from './hubTheme';
import { useStageKeys } from './useStageKeys';
import { HUB_STUDIO, modelArt } from './hubWhiteModels';
import { installHubStyle, rectOf, useHubExit, type HubRect } from './hubMotion';

const BOARD_INK = stage.ink;
const BOARD_SUB = stage.sub;
const COVER = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const;

/** The obsidian stage: one entry in the light. A page leans on its board, anything else is its model, which turns after the pointer. */
export const HubInspector = React.memo(function HubInspector({ resource, list, asking, onAsk, onRead, onTurn, onEdit, onClose, sheet = false, layer = sheet, active = true }: {
    resource: HubResource;
    /** What the arrows walk through. */
    list: readonly HubResource[];
    asking: boolean;
    onAsk: () => void;
    onRead: (from: HubRect | null, revision?: HubResourceRevision | null) => void;
    onTurn: (next: HubResource) => void;
    onEdit: (() => void) | null;
    onClose: () => void;
    /** On a phone it rises from below. */
    sheet?: boolean;
    /** Lies over the page rather than beside the list. */
    layer?: boolean;
    /** False while another screen covers this one, so it leaves the keyboard alone. */
    active?: boolean;
}) {
    const board = React.useRef<View>(null);
    const [managing, setManaging] = React.useState(false);
    const [comparingRevisions, setComparingRevisions] = React.useState(false);
    // Its rows open below the edge of the stage, so the stage follows them while they do.
    const scroll = React.useRef<ScrollView>(null);
    const followUntil = React.useRef(0);
    const [busy, setBusy] = React.useState(false);
    React.useLayoutEffect(installHubStyle, []);
    // Likes and receipts by name come with the entry itself, not with the list.
    React.useEffect(() => {
        setManaging(false);
        setComparingRevisions(false);
        scroll.current?.scrollTo?.({ y: 0, animated: false });
        const timer = setTimeout(() => { fetchHubResource(resource.id).catch(() => {}); }, 260);
        return () => clearTimeout(timer);
    }, [resource.id]);
    const at = list.findIndex((item) => item.id === resource.id);
    const [previous, next] = [list[at - 1] ?? null, at >= 0 ? list[at + 1] ?? null : null];
    const read = () => (resource.hosted ? onRead(rectOf(board.current)) : void openHubLink(resource));
    useStageKeys({ active, layer, previous: () => { if (previous) onTurn(previous); }, next: () => { if (next) onTurn(next); }, open: read, copy: () => void copyHubAddress(resource), close: onClose });
    const manage = async (call: () => Promise<boolean>) => { setBusy(true); await call(); setBusy(false); setManaging(false); };
    const canManage = resource.canEdit || resource.canDelete || resource.canExecutiveControl;
    // Pages are published and arranged on the web; the phone app only reads.
    const canWrite = isWeb && resource.canEdit;
    const zh = isChineseLanguage(getCurrentLanguage());
    const totalVersions = (resource.revisionCount ?? 0) + 1;
    return (
        <View testID="hub-inspector" role="complementary" aria-label={resource.name} style={[{ flex: sheet ? undefined : 1, flexShrink: 1, minHeight: 0, borderRadius: 22, overflow: 'hidden', backgroundColor: stage.floor, borderWidth: 1, borderColor: stage.line }, sheet ? { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 } : null]}>
            <View {...webData({ lmcHubVitrine: 'true' })} style={[{ height: sheet ? 230 : undefined, aspectRatio: sheet ? undefined : 1.25, minHeight: 190, flexShrink: 0, overflow: 'hidden' }, sheet ? null : webStyle({ maxHeight: '42vh' })]}>
                <View key={resource.id} {...webData({ lmcHubLight: 'true' })} style={COVER}>
                    <Image source={HUB_STUDIO} resizeMode="cover" accessibilityIgnoresInvertColors style={{ width: '100%', height: '100%' }} />
                    {resource.hosted ? (
                        <>
                            <View ref={board} {...webData({ lmcHubBoard: 'true' })} style={[{ position: 'absolute', left: '20%', right: '20%', top: '20%', bottom: '15%', borderRadius: 8, overflow: 'hidden' }, webStyle({ boxShadow: '22px 26px 50px -12px rgba(0,0,0,.85), 0 0 0 1px rgba(255,255,255,.1)' })]}>
                                <HubMiniature resource={resource} rank={2} delay={240} />
                                <View pointerEvents="none" {...webData({ lmcHubShade: 'true' })} style={[COVER, webStyle({ backgroundImage: 'linear-gradient(100deg, rgba(0,0,0,0) 45%, rgba(0,0,0,.24))' })]} />
                            </View>
                            <Pressable interaction="none" testID="hub-inspector-read" accessibilityRole="button" accessibilityLabel={t('lmc.hub.enlarge')} onPress={read} style={[COVER, { alignItems: 'center', justifyContent: 'flex-end', paddingBottom: '15%' }, webStyle({ cursor: 'zoom-in' })]}>
                                <View {...webData({ lmcHubCue: 'true' })} style={{ marginBottom: 14, height: 34, borderRadius: 17, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: 'rgba(9,9,11,0.94)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)' }}>
                                    <Ionicons name="expand-outline" size={14} color={BOARD_INK} />
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: BOARD_INK, ...plain }}>{t('lmc.hub.enlarge')}</Text>
                                    {isWeb && !sheet ? <View style={{ borderRadius: 5, paddingHorizontal: 6, backgroundColor: stage.strong }}><Text style={{ fontSize: 11, lineHeight: 17, color: BOARD_SUB, ...plain }}>{t('lmc.hub.spaceKey')}</Text></View> : null}
                                </View>
                            </Pressable>
                        </>
                    ) : <HubTurntable type={resource.type} />}
                </View>
                <View pointerEvents="box-none" style={{ position: 'absolute', top: 10, left: 10, right: 10, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    {list.length > 1 && at >= 0 ? (
                        <>
                            <HubTool testID="hub-stage-previous" size={32} onStage icon="chevron-up" label={t('lmc.hub.previous')} disabled={!previous} onPress={() => previous && onTurn(previous)} />
                            <HubTool testID="hub-stage-next" size={32} onStage icon="chevron-down" label={t('lmc.hub.next')} disabled={!next} onPress={() => next && onTurn(next)} />
                            <Text testID="hub-stage-position" style={{ marginLeft: 6, fontSize: 12, lineHeight: 18, color: BOARD_SUB, fontVariant: ['tabular-nums'], ...plain }}>{at + 1} / {list.length}</Text>
                        </>
                    ) : null}
                    <View style={{ flex: 1 }} />
                    <HubTool testID="hub-inspector-favorite" size={32} onStage lit icon={resource.favorite ? 'star' : 'star-outline'} label={resource.favorite ? t('lmc.hub.unfavorite') : t('lmc.hub.favorite')} pressed={resource.favorite} onPress={() => void toggleFavorite(resource)} />
                    <HubTool testID="hub-inspector-close" size={32} onStage icon="close" label={t('lmc.hub.hideDetails')} onPress={onClose} />
                </View>
            </View>
            <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" onContentSizeChange={() => { if (Date.now() < followUntil.current) scroll.current?.scrollToEnd({ animated: false }); }} style={{ flex: sheet ? undefined : 1, flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 26, gap: 16 }}>
                <HubReviewBar resource={resource} where="stage" onStage />
                <View style={{ gap: 6 }}>
                    <HubInlineText key={`${resource.id} name`} testID="hub-stage-name" heading label={t('lmc.hub.name')} value={resource.name} max={120} required editable={canWrite} style={{ fontSize: 20, lineHeight: 29, color: BOARD_INK, ...medium }} onSave={(name) => saveInline(resource, { name })} />
                    {resource.conclusion || canWrite ? <HubInlineText key={`${resource.id} conclusion`} testID="hub-stage-conclusion" label={t('lmc.hub.conclusion')} value={resource.conclusion ?? ''} max={600} editable={canWrite} style={{ fontSize: 14, lineHeight: 23, color: BOARD_INK, ...plain }} onSave={(conclusion) => saveInline(resource, { conclusion: conclusion || null })} /> : null}
                    {resource.description || canWrite ? <HubInlineText key={`${resource.id} description`} testID="hub-stage-description" label={t('lmc.hub.description')} value={resource.description} max={400} editable={canWrite} style={{ fontSize: 13, lineHeight: 21, color: BOARD_SUB, ...plain }} onSave={(description) => saveInline(resource, { description })} /> : null}
                </View>
                <HubOpening id="stage" onStage fill name={resource.name} openLabel={isHubApp(resource) ? (zh ? '打开应用' : 'Open app') : undefined} asking={asking} onAsk={onAsk} onOpen={read} />
                <Specs key={resource.id} resource={resource} canWrite={canWrite} />
                {resource.changeNote ? <Fact label={zh ? '本版更新说明' : 'Version note'} text={resource.changeNote} /> : null}
                {resource.background && resource.background !== resource.conclusion ? <Fact label={t('lmc.hub.background')} text={resource.background} /> : null}
                {resource.provenance ? <Fact label={t('lmc.hub.provenance')} text={resource.provenance} /> : null}
                <People resource={resource} onLike={() => void toggleLike(resource)} />
                <HubComments key={`${resource.id} comments`} resource={resource} />
                <View style={{ marginHorizontal: -8 }}>
                    {isHubApp(resource) ? <CaseRow testID="hub-inspector-launch" icon="rocket-outline" label={zh ? '打开应用' : 'Open app'} onPress={read} /> : null}
                    {resource.appDirectUrl ? <CaseRow testID="hub-inspector-copy-direct" icon="link-outline" label={zh ? '复制应用直达链接' : 'Copy direct app link'} onPress={() => void copyHubDirectLink(resource)} /> : null}
                    {resource.repoUrl ? <CaseRow testID="hub-inspector-repo" icon="git-branch-outline" label={zh ? '打开代码仓库' : 'Open repository'} onPress={() => void openHubRepo(resource)} /> : null}
                    {totalVersions > 1 || canWrite ? (
                        <CaseRow
                            testID="hub-inspector-revisions"
                            icon="layers-outline"
                            label={zh ? `版本管理（${resource.versionLabel || `V${resource.versionNumber ?? 1}`} · 共 ${totalVersions} 版）` : `Versions (${resource.versionLabel || `V${resource.versionNumber ?? 1}`} · ${totalVersions})`}
                            onPress={() => setComparingRevisions(true)}
                        />
                    ) : null}
                    {canWrite && onEdit ? (
                        <CaseRow
                            testID="hub-inspector-new-version"
                            icon="cloud-upload-outline"
                            label={zh ? '上传 / 发布新版本' : 'Upload new version'}
                            onPress={onEdit}
                        />
                    ) : null}
                    {isWeb && (resource.hosted || resource.kind === 'hosted_bundle') && resource.canDownload ? <CaseRow testID="hub-inspector-download" icon="download-outline" label={t('lmc.hub.download')} onPress={() => void downloadOriginal(resource)} /> : null}
                    <CaseRow testID="hub-inspector-copy" icon="copy-outline" label={t('lmc.hub.copyLink')} onPress={() => void copyHubAddress(resource)} />
                    {canManage ? <CaseRow testID="hub-inspector-manage" icon="options-outline" label={t('lmc.hub.manage')} expanded={managing} onPress={() => { followUntil.current = managing ? 0 : Date.now() + 400; setManaging(!managing); }} /> : null}
                    <SmoothCollapsible expanded={managing} unmountWhenCollapsed>
                        <View style={{ marginLeft: 28, opacity: busy ? 0.5 : 1 }} pointerEvents={busy ? 'none' : 'auto'}>
                            {resource.canEdit && onEdit ? <CaseRow testID="hub-inspector-edit" icon="create-outline" label={t('lmc.hub.edit')} onPress={onEdit} /> : null}
                            {resource.canEdit && !resource.archived ? <CaseRow testID="hub-inspector-submit" icon="arrow-up-circle-outline" label={resource.submittedToExecutive ? t('lmc.hub.unsubmit') : t('lmc.hub.submit')} onPress={() => void manage(() => executiveAction(resource, resource.submittedToExecutive ? 'unsubmit' : 'submit'))} /> : null}
                            {resource.canExecutiveControl && !resource.archived ? <CaseRow testID="hub-inspector-pin" icon="pin-outline" label={resource.pinnedGlobally ? t('lmc.hub.unpinAll') : t('lmc.hub.pinAll')} onPress={() => void manage(() => executiveAction(resource, resource.pinnedGlobally ? 'unpin_global' : 'pin_global'))} /> : null}
                            <CaseRow testID="hub-inspector-archive" icon="archive-outline" label={resource.archived ? t('lmc.hub.restore') : t('lmc.hub.archive')} onPress={() => void manage(() => executiveAction(resource, resource.archived ? 'unarchive' : 'archive'))} />
                            {resource.canDelete ? <CaseRow testID="hub-inspector-delete" icon="trash-outline" label={t('common.delete')} onPress={() => void manage(() => removeHubResource(resource))} /> : null}
                        </View>
                    </SmoothCollapsible>
                </View>
            </ScrollView>
            {comparingRevisions ? (
                <HubRevisionCompareModal
                    resource={resource}
                    onPreviewRevision={resource.hosted ? (rev) => onRead(rectOf(board.current), rev) : undefined}
                    onUploadNewVersion={canWrite ? onEdit : null}
                    onClose={() => setComparingRevisions(false)}
                />
            ) : null}
        </View>
    );
});

export function audienceLabel(resource: HubResource, groups: readonly HubAccessGroup[]): string {
    const permissions = resource.permissions;
    if (!permissions) return resource.restricted ? t('lmc.hub.readSelected') : t('lmc.hub.readAll');
    if (permissions.read === 'private') return t('lmc.hub.readPrivate');
    if (permissions.read === 'all') return t('lmc.hub.readAll');
    const names = [...groups.filter((group) => permissions.readGroups.includes(group.id)).map((group) => group.name), ...(resource.sharedMembers ?? []).filter((member) => permissions.readers.includes(member.id)).map((member) => member.displayName)];
    return names.length ? names.join(', ') : t('lmc.hub.readSelected');
}

type Editing = 'type' | 'project' | 'audiences';

/** Two columns of facts. Those that can be changed open their choice underneath. */
function Specs({ resource, canWrite }: { resource: HubResource; canWrite: boolean }) {
    const c = useHubPalette();
    const library = useNativeHubStore((state) => state.library);
    const [editing, setEditing] = React.useState<Editing | null>(null);
    const [labels, setLabels] = React.useState(resource.audiences);
    const openedAudiences = React.useRef<string[]>(resource.audiences);
    const panel = React.useRef<View>(null);
    // The choice opens below what is in sight, so it is brought there.
    React.useEffect(() => { if (editing) (panel.current as unknown as Element | null)?.scrollIntoView?.({ block: 'nearest', behavior: smoothScroll() ? 'smooth' : 'auto' }); }, [editing]);
    const topics = library?.topics.filter((topic) => resource.topicIds.includes(topic.id)).map((topic) => topic.name) ?? [];
    const saveAudiencesIfChanged = () => {
        if (labels.join('\n') === openedAudiences.current.join('\n')) return;
        void saveInline(resource, { audiences: labels }, { baseline: { audiences: openedAudiences.current } });
    };
    const toggle = (field: Editing) => {
        if (editing === 'audiences') saveAudiencesIfChanged();
        const nextEditing = editing === field ? null : field;
        if (nextEditing === 'audiences') {
            openedAudiences.current = [...resource.audiences];
            setLabels(resource.audiences);
        }
        setEditing(nextEditing);
    };
    const pick = (patch: { type: string } | { project: string }) => { setEditing(null); void saveInline(resource, patch); };
    const zh = isChineseLanguage(getCurrentLanguage());
    const versionText = `${resource.versionLabel || `V${resource.versionNumber ?? 1}`}${(resource.revisionCount ?? 0) > 0 ? (zh ? ` · 共 ${(resource.revisionCount ?? 0) + 1} 版` : ` · ${(resource.revisionCount ?? 0) + 1} versions`) : ''}`;
    const cells: { label: string; value: string | null | undefined; edit?: Editing }[] = [
        { label: t('lmc.hub.type'), value: resource.type, edit: 'type' }, { label: t('lmc.hub.project'), value: resource.project, edit: 'project' },
        { label: zh ? '版本' : 'Version', value: versionText },
        { label: t('lmc.hub.audiences'), value: resource.audiences.join(', ') || (canWrite ? t('lmc.hub.notSet') : null), edit: 'audiences' },
        { label: t('lmc.hub.owner'), value: resource.ownerName }, { label: t('lmc.hub.publisher'), value: resource.createdByName === resource.ownerName ? null : resource.createdByName },
        { label: t('lmc.hub.updated'), value: new Date(resource.updatedAt).toLocaleString(getDateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) },
        { label: t('lmc.hub.topics'), value: topics.join(', ') }, { label: t('lmc.hub.access'), value: audienceLabel(resource, library?.accessGroups ?? []) },
        { label: t('lmc.hub.file'), value: (resource.hosted || resource.kind === 'hosted_bundle') && resource.size ? [fileSize(resource.size), resource.bundleFileCount ? (zh ? `${resource.bundleFileCount} 个文件` : `${resource.bundleFileCount} files`) : null].filter(Boolean).join(' · ') : null },
        { label: zh ? '入口文件' : 'Entry file', value: resource.kind === 'hosted_bundle' ? resource.bundleEntry : null },
        { label: zh ? '内网地址' : 'Internal address', value: resource.kind === 'internal_app' ? resource.upstreamUrl : null },
    ];
    return (
        <View style={{ gap: 12 }}>
            <View testID="hub-stage-specs" style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16 }}>
                {cells.filter(({ value }) => value).map(({ label, value, edit }) => {
                    const open = canWrite && edit;
                    const content = (
                        <>
                            {edit === 'type' ? <Image source={modelArt(resource.type).thumb} resizeMode="contain" accessibilityIgnoresInvertColors style={[{ width: 34, height: 28 }, c.modelImageStyle]} /> : null}
                            <View style={{ flex: 1, minWidth: 0 }}>
                                <Text style={{ fontSize: 12, lineHeight: 18, color: BOARD_SUB, ...plain }}>{label}</Text>
                                <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 20, color: BOARD_INK, fontVariant: ['tabular-nums'], ...plain }}>{value}</Text>
                            </View>
                        </>
                    );
                    const look = { minHeight: 48, flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8 };
                    return <View key={label} style={{ flexGrow: 1, flexShrink: 1, flexBasis: '42%', minWidth: 0, borderTopWidth: 1, borderTopColor: stage.line, paddingVertical: 4 }}>{open ? (
                        <Pressable testID={`hub-spec-${edit}`} accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} accessibilityState={{ expanded: editing === edit }} onPress={() => toggle(edit)} style={{ ...look, borderRadius: 10, marginHorizontal: -6, paddingHorizontal: 6 }}>
                            {content}<Ionicons name={editing === edit ? 'chevron-up' : 'chevron-down'} size={13} color={BOARD_SUB} />
                        </Pressable>
                    ) : <View style={look}>{content}</View>}</View>;
                })}
            </View>
            {editing && library ? (
                <View ref={panel} testID={`hub-spec-panel-${editing}`} {...webData({ lmcHubPanel: 'true' })} style={{ gap: 10 }}>
                    {editing === 'type' ? <HubTypePicker testID="hub-spec-types" onStage types={library.types} value={resource.type} onChange={(type) => pick({ type })} /> : null}
                    {editing === 'project' ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{library.projects.map((project) => <HubChip key={project} testID={`hub-spec-projects-${project}`} onStage label={project} on={project === resource.project} onPress={() => pick({ project })} />)}</View> : null}
                    {editing === 'audiences' ? (
                        <>
                            <HubLabelPicker testID="hub-spec-labels" onStage known={audienceLabels(library.resources)} value={labels} onChange={setLabels} />
                            <View style={{ alignSelf: 'flex-start' }}><HubChip testID="hub-spec-labels-save" onStage on label={t('common.save')} onPress={() => { setEditing(null); saveAudiencesIfChanged(); }} /></View>
                        </>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}

function People({ resource, onLike }: { resource: HubResource; onLike: () => void }) {
    const likers = resource.likers ?? [];
    const readers = resource.readers ?? [];
    const now = Date.now();
    return (
        <View style={{ borderTopWidth: 1, borderTopColor: stage.line, paddingTop: 12, gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Pressable testID="hub-inspector-like" accessibilityRole="button" accessibilityLabel={resource.likedByMe ? t('lmc.hub.unlike') : t('lmc.hub.like')} aria-pressed={resource.likedByMe} onPress={onLike}
                    style={{ height: 32, borderRadius: 16, marginLeft: -8, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                    <Ionicons name={resource.likedByMe ? 'heart' : 'heart-outline'} size={16} color={BOARD_INK} />
                    <Text style={{ fontSize: 13, lineHeight: 18, color: BOARD_INK, fontVariant: ['tabular-nums'] }}>{resource.likeCount}</Text>
                </Pressable>
                {likers.length ? <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, lineHeight: 18, color: BOARD_SUB }}>{likers.map((liker) => liker.displayName).join(', ')}</Text> : null}
            </View>
            {readers.length ? (
                <View testID="hub-inspector-readers" style={{ gap: 5 }}>
                    <Text style={{ fontSize: 12, lineHeight: 18, color: BOARD_SUB }}>{t('lmc.hub.readBy', { count: readers.length })}</Text>
                    {readers.slice(0, 6).map((reader) => (
                        <View key={reader.id} style={{ flexDirection: 'row', gap: 10 }}>
                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, lineHeight: 20, color: BOARD_INK }}>{reader.displayName}</Text>
                            <Text style={{ fontSize: 12, lineHeight: 20, color: BOARD_SUB, fontVariant: ['tabular-nums'] }}>{formatRelativeShort(reader.lastReadAt, now)}</Text>
                        </View>
                    ))}
                    {readers.length > 6 ? <Text style={{ fontSize: 12, lineHeight: 18, color: BOARD_SUB }}>{t('lmc.hub.others', { count: readers.length - 6 })}</Text> : null}
                </View>
            ) : null}
        </View>
    );
}

const NO_MEMBERS: readonly HubMember[] = [];

/** What colleagues say about the entry. An @ offers names; the server tells only those who may read it. */
export function HubComments({ resource }: { resource: HubResource }) {
    const zh = isChineseLanguage(getCurrentLanguage());
    const { accountId } = useCurrentLmcAccount();
    const members = useNativeHubStore((state) => state.library?.members) ?? NO_MEMBERS;
    const [comments, setComments] = React.useState<HubResourceComment[] | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [round, setRound] = React.useState(0);
    const [draft, setDraft] = React.useState('');
    const [picked, setPicked] = React.useState<HubMention[]>([]);
    const [busy, setBusy] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    const field = React.useRef<TextInput>(null);
    const known = React.useRef(-1);
    // Again when someone else has written, but not for one's own, which is already here.
    React.useEffect(() => {
        if (known.current === (resource.commentCount ?? 0)) return;
        let live = true;
        const timer = setTimeout(() => {
            fetchHubComments(resource.id).then(
                (list) => { if (live) { known.current = resource.commentCount ?? 0; setComments(list); setFailed(false); } },
                () => { if (live) setFailed(true); },
            );
        }, 260);
        return () => { live = false; clearTimeout(timer); };
    }, [resource.id, resource.commentCount, round]);
    const asked = mentionQuery(draft);
    const offered = asked === null ? [] : members.filter((member) => member.id !== accountId && `${member.displayName} ${member.department ?? ''}`.toLocaleLowerCase().includes(asked.toLocaleLowerCase())).slice(0, 8);
    const body = draft.trim();
    const pick = (member: HubMember) => {
        setDraft((text) => insertMention(text, member.displayName).slice(0, MAX_COMMENT));
        setPicked((list) => [...list.filter((person) => person.id !== member.id), { id: member.id, displayName: member.displayName }]);
        field.current?.focus?.();
    };
    const send = async () => {
        if (!body || busy) return;
        setBusy(true);
        setProblem(null);
        const before = known.current;
        try {
            const ids = mentionedIds(body, picked);
            // Until the earlier ones are here, the new count brings them.
            if (comments) known.current = (resource.commentCount ?? 0) + 1;
            const comment = await createHubComment(resource.id, { body, ...(ids.length ? { mentionAccountIds: ids } : {}) });
            setComments((list) => [...(list ?? []).filter((item) => item.id !== comment.id), comment]);
            setDraft('');
            setPicked([]);
            const missed = picked.filter((person) => ids.includes(person.id) && !comment.mentions.some((told) => told.id === person.id)).map((person) => person.displayName).join(', ');
            if (missed) showToast(zh ? `${missed} 无权查看此资源，未收到提醒` : `${missed} cannot open this entry and was not notified`, 'info');
        } catch (error) {
            known.current = before;
            setProblem(hubActionFailure(error));
        } finally {
            setBusy(false);
        }
    };
    const remove = async (comment: HubResourceComment) => {
        if (!await Modal.confirm(zh ? '删除这条评论？' : 'Delete this comment?', undefined, { confirmText: t('common.delete'), destructive: true })) return;
        try {
            known.current = Math.max(0, (resource.commentCount ?? 1) - 1);
            await deleteHubComment(resource.id, comment.id);
            setComments((list) => list && list.filter((item) => item.id !== comment.id));
        } catch (error) {
            known.current = resource.commentCount ?? 0;
            showToast(hubActionFailure(error), 'error');
        }
    };
    const now = Date.now();
    const count = comments?.length ?? resource.commentCount ?? 0;
    return (
        <View testID="hub-comments" style={{ borderTopWidth: 1, borderTopColor: stage.line, paddingTop: 12, gap: 12 }}>
            <Text style={{ fontSize: 12, lineHeight: 18, color: BOARD_SUB, ...plain }}>{zh ? '评论' : 'Comments'}{count ? ` · ${count}` : ''}</Text>
            {failed ? (
                <Pressable testID="hub-comments-retry" accessibilityRole="button" onPress={() => { known.current = -1; setRound((value) => value + 1); }} style={{ minHeight: 32, borderRadius: 10, justifyContent: 'center' }}>
                    <Text style={{ fontSize: 13, lineHeight: 20, color: BOARD_INK, ...plain }}>{zh ? '评论没有加载出来，点此重试' : 'Comments did not load. Try again'}</Text>
                </Pressable>
            ) : null}
            {comments?.map((comment) => (
                <View key={comment.id} testID={`hub-comment-${comment.id}`} style={{ gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: BOARD_INK, ...medium }}>{comment.authorName}</Text>
                        <Text style={{ flex: 1, fontSize: 12, lineHeight: 20, color: BOARD_SUB, fontVariant: ['tabular-nums'], ...plain }}>{formatRelativeShort(comment.createdAt, now)}</Text>
                        {comment.canDelete ? <HubTool testID={`hub-comment-delete-${comment.id}`} size={28} onStage icon="trash-outline" label={t('common.delete')} onPress={() => void remove(comment)} /> : null}
                    </View>
                    <Text selectable style={{ fontSize: 13, lineHeight: 21, color: BOARD_SUB, ...plain }}>
                        {markPieces(comment.body, comment.mentions.map((person) => `@${person.displayName}`.toLocaleLowerCase())).map((piece, index) => (piece.found ? <Text key={index} style={{ color: BOARD_INK, ...medium }}>{piece.text}</Text> : piece.text))}
                    </Text>
                </View>
            ))}
            <View style={{ gap: 8 }}>
                <TextInput ref={field} testID="hub-comment-field" multiline accessibilityLabel={zh ? '写评论' : 'Write a comment'} placeholder={zh ? '写评论，输入 @ 提醒同事' : 'Write a comment, @ to notify someone'} placeholderTextColor={BOARD_SUB} value={draft} maxLength={MAX_COMMENT} editable={!busy} onChangeText={(text) => { setDraft(text); setProblem(null); }}
                    style={[{ minHeight: 64, maxHeight: 160, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, borderWidth: 1, borderColor: stage.line, backgroundColor: stage.fill, fontSize: 13, lineHeight: 20, color: BOARD_INK, textAlignVertical: 'top', ...plain }, webStyle({ outlineStyle: 'none' })]} />
                {offered.length ? (
                    <View testID="hub-comment-people" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {offered.map((member) => <HubChip key={member.id} testID={`hub-mention-${member.id}`} onStage on={false} label={member.displayName} onPress={() => pick(member)} />)}
                    </View>
                ) : null}
                {problem ? <Text testID="hub-comment-problem" accessibilityRole="alert" style={{ fontSize: 12, lineHeight: 18, color: BOARD_INK, ...plain }}>{problem}</Text> : null}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                    <HubTool testID="hub-comment-at" size={32} onStage icon="at-outline" label={zh ? '提醒同事' : 'Notify someone'} disabled={busy} onPress={() => { setDraft((text) => (mentionQuery(text) !== null || text.length >= MAX_COMMENT ? text : `${text}${/[A-Za-z0-9._-]$/.test(text) ? ' ' : ''}@`)); field.current?.focus?.(); }} />
                    <Pressable testID="hub-comment-send" accessibilityRole="button" accessibilityLabel={zh ? '发送评论' : 'Send comment'} accessibilityState={{ disabled: !body || busy, busy }} disabled={!body || busy} onPress={() => void send()}
                        style={{ height: 32, borderRadius: 16, paddingHorizontal: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: stage.ink, opacity: body ? 1 : 0.4 }}>
                        <BusySlot busy={busy} color={stage.onInk}><Text style={{ fontSize: 13, lineHeight: 18, color: stage.onInk, ...medium }}>{zh ? '发送' : 'Send'}</Text></BusySlot>
                    </Pressable>
                </View>
            </View>
        </View>
    );
}

function Fact({ label, text }: { label: string; text: string }) {
    return (
        <View style={{ gap: 3 }}>
            <Text style={{ fontSize: 12, lineHeight: 18, color: BOARD_SUB }}>{label}</Text>
            <Text style={{ fontSize: 13, lineHeight: 22, color: BOARD_INK }}>{text}</Text>
        </View>
    );
}

function CaseRow({ icon, label, onPress, expanded, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; expanded?: boolean; testID: string }) {
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} {...(expanded === undefined ? {} : { accessibilityState: { expanded } })} onPress={onPress} style={{ minHeight: 38, borderRadius: 10, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 11 }}>
            <Ionicons name={icon} size={16} color={BOARD_SUB} />
            <Text style={{ fontSize: 13, lineHeight: 20, color: BOARD_INK }}>{label}</Text>
            {expanded === undefined ? null : <SmoothChevron expanded={expanded} size={13} color={BOARD_SUB} style={{ marginLeft: 'auto' }} />}
        </Pressable>
    );
}

/** The same stage over the page: from the right on a wide window, from below on a phone. */
export function HubDetailsSheet(props: Omit<React.ComponentProps<typeof HubInspector>, 'sheet' | 'layer'>) {
    const { leaving, leave } = useHubExit(props.onClose);
    const wide = useWindowDimensions().width >= 900;
    return (
        <HubLayer onClose={leave} leaving={leaving}>
            <Pressable interaction="none" accessibilityLabel={t('lmc.hub.hideDetails')} onPress={leave} {...webData({ lmcHubFade: 'true' })} style={[COVER, { backgroundColor: 'rgba(0,0,0,0.5)' }]} />
            <View pointerEvents="box-none" style={{ flex: 1, padding: wide ? 12 : 0, justifyContent: 'flex-end', alignItems: wide ? 'flex-end' : 'center' }}>
                <View {...webData({ lmcHubSheet: 'true' })} style={wide ? { width: 440, height: '100%' } : { width: '100%', maxWidth: 520, maxHeight: '88%' }}>
                    <HubInspector {...props} onClose={leave} sheet={!wide} layer />
                </View>
            </View>
        </HubLayer>
    );
}
