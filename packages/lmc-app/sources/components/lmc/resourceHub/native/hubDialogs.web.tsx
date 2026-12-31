import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { uiDialog, uiFont, uiRadius, uiStableGutter } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { encodeBase64 } from '@/encryption/base64';
import { Modal } from '@/modal';
import {
    HUB_BATCH_LIMIT, OPEN_PERMISSIONS, applyHubGroupAccess, createHubResource, createHubTopic, deleteHubGroup, deleteHubPolicy, previewHubGroupAccess, putHubTopicItem, saveHubGroup, saveHubPolicy, saveHubTaxonomy, updateHubResource, updateHubTopic, uploadHubBundleZip, useNativeHubStore,
    type HubDownloadScope, type HubGroupAccessAnswer, type HubGroupMode, type HubGroupSkip, type HubLibrary, type HubMember, type HubPermissions, type HubReadScope, type HubResource, type HubResourceInput, type HubTopic, type HubUploadedBundle,
} from '@/sync/apiNativeHub';
import { isRevisionConflict, loadResourceHubConfig, type ResourceHubError } from '@/sync/apiResourceHub';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { fileSize } from '@/utils/fileSize';
import { lmcColors } from '../../lmcColors';
import { MissionButton, MissionField, MissionNotice, MissionSegmented } from '../../missionUi';
import { showToast } from '../../Toast';
import { UtilityDialog } from '../../UtilityDialog';
import { safeHtmlFilename } from '../resourceHubModel';
import { hubActionFailure } from './hubActions';
import { HubLabelPicker } from './HubLabels';
import { audienceLabels, isHubApp, linesOf } from './hubModel';

const show = (component: React.ComponentType<any>, props: object) => { Modal.show({ component, props, blurBackdrop: true, animateExit: true }); };
export function openHubEditor(resource?: HubResource): void { show(HubEditorDialog, { resource }); }
export function openHubGroupAccess(ids: readonly string[], onDone: () => void): void { show(HubGroupAccessDialog, { ids, onDone }); }
export function openHubSettings(): void { show(HubSettingsDialog, {}); }
export function openHubTopicDialog(topic?: HubTopic): void { show(HubTopicDialog, { topic }); }
export function openHubTopicItemDialog(topic: HubTopic): void { show(HubTopicItemDialog, { topic }); }

const MAX_HTML_BYTES = 10 * 1024 * 1024;

function useLook() {
    const { theme } = useUnistyles();
    return { theme, colors: lmcColors(theme) };
}

function Label({ children }: { children: string }) {
    const { theme } = useLook();
    return <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{children}</Text>;
}

function Choice({ label, value, options, onChange, testID }: { label: string; value: string; options: readonly { value: string; label: string }[]; onChange: (value: string) => void; testID: string }) {
    const { theme, colors } = useLook();
    return (
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0, gap: 4 }}>
            <Label>{label}</Label>
            <View style={{ position: 'relative' }}>
                <select data-testid={testID} aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}
                    style={{ appearance: 'none', WebkitAppearance: 'none', width: '100%', height: 36, padding: '0 30px 0 10px', borderRadius: uiRadius.control, border: `1px solid ${colors.border}`, background: theme.colors.surface, color: theme.colors.text, fontSize: uiFont.bodySm.fontSize, fontFamily: 'inherit', textOverflow: 'ellipsis', colorScheme: theme.dark ? 'dark' : 'light', cursor: 'pointer' }}>
                    {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                <View pointerEvents="none" style={{ position: 'absolute', right: 10, top: 11 }}><Ionicons name="chevron-down" size={14} color={theme.colors.textSecondary} /></View>
            </View>
        </View>
    );
}

function Shell({ title, onClose, footer, children, testID }: { title: string; onClose?: () => void; footer: React.ReactNode; children: React.ReactNode; testID: string }) {
    const { theme } = useLook();
    return (
        <UtilityDialog title={title} onClose={onClose} maxWidth={uiDialog.compactWidth} fitContent testID={testID}>
            <View style={{ flexShrink: 1, minHeight: 0 }}>
                <ScrollView style={[{ flexShrink: 1 }, uiStableGutter as object]} contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>{footer}</View>
            </View>
        </UtilityDialog>
    );
}

function Line({ label, hint, value, onChange, testID }: { label: string; hint: string; value: boolean; onChange: (value: boolean) => void; testID: string }) {
    const { theme } = useLook();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text }}>{label}</Text>
                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary }}>{hint}</Text>
            </View>
            <Switch testID={testID} accessibilityLabel={label} value={value} onValueChange={onChange} />
        </View>
    );
}

/** Names that can be switched on and off, with a search once there are many. */
function People({ members, groups = [], chosen, chosenGroups = [], onToggle, onToggleGroup, testID }: {
    members: readonly HubMember[]; groups?: readonly { id: string; name: string; memberCount: number }[]; chosen: readonly string[]; chosenGroups?: readonly string[];
    onToggle: (id: string) => void; onToggleGroup?: (id: string) => void; testID: string;
}) {
    const { theme, colors } = useLook();
    const [query, setQuery] = React.useState('');
    const words = query.trim().toLocaleLowerCase();
    const found = members.filter((member) => !words || `${member.displayName} ${member.department ?? ''}`.toLocaleLowerCase().includes(words));
    // Those already chosen never hide behind the cut.
    const shown = [...found.filter((member) => chosen.includes(member.id)), ...found.filter((member) => !chosen.includes(member.id))].slice(0, Math.max(24, chosen.length));
    const chip = (key: string, label: string, on: boolean, press: () => void, icon?: 'people-outline') => (
        <Pressable key={key} testID={`${testID}-${key}`} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked: on }} aria-checked={on} onPress={press}
            style={{ minHeight: 32, borderRadius: 16, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: on ? theme.colors.text : colors.border, backgroundColor: on ? theme.colors.surfaceHigh : 'transparent' }}>
            {icon ? <Ionicons name={icon} size={13} color={theme.colors.textSecondary} /> : null}
            <Text style={{ ...uiFont.caption, color: theme.colors.text }}>{label}</Text>
            {on ? <Ionicons name="checkmark" size={13} color={theme.colors.text} /> : null}
        </Pressable>
    );
    return (
        <View style={{ gap: 8 }}>
            {members.length > 12 ? <MissionField testID={`${testID}-search`} label={t('lmc.hub.findPerson')} value={query} onChangeText={setQuery} maxLength={60} /> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {groups.map((group) => chip(group.id, `${group.name} (${group.memberCount})`, chosenGroups.includes(group.id), () => onToggleGroup?.(group.id), 'people-outline'))}
                {shown.map((member) => chip(member.id, member.displayName, chosen.includes(member.id), () => onToggle(member.id)))}
            </View>
        </View>
    );
}

const flip = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);

/** Keeps permission state strictly compatible with the server ACL invariants on every transition. */
function normalizePermissions(next: HubPermissions): HubPermissions {
    if (next.read === 'private') {
        return { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] };
    }
    const readers = next.read === 'selected' ? [...next.readers] : [];
    const readGroups = next.read === 'selected' ? [...next.readGroups] : [];
    if (next.download !== 'selected') {
        return { read: next.read, download: next.download, readers, downloaders: [], readGroups, downloadGroups: [] };
    }
    const downloaders = next.read === 'selected' ? next.downloaders.filter((id) => readers.includes(id)) : [...next.downloaders];
    const downloadGroups = next.read === 'selected' ? next.downloadGroups.filter((id) => readGroups.includes(id)) : [...next.downloadGroups];
    return { read: next.read, download: 'selected', readers, downloaders, readGroups, downloadGroups };
}

function isPermissionsComplete(p: HubPermissions): boolean {
    if (p.read === 'selected' && p.readers.length + p.readGroups.length === 0) return false;
    if (p.read !== 'private' && p.download === 'selected' && p.downloaders.length + p.downloadGroups.length === 0) return false;
    return true;
}

function Permissions({ value, onChange, library }: { value: HubPermissions; onChange: (value: HubPermissions) => void; library: HubLibrary }) {
    const update = (patch: Partial<HubPermissions>) => onChange(normalizePermissions({ ...value, ...patch }));
    const downloaderMembers = value.read === 'selected'
        ? library.members.filter((m) => value.readers.includes(m.id))
        : library.members;
    const downloaderGroups = value.read === 'selected'
        ? library.accessGroups.filter((g) => value.readGroups.includes(g.id))
        : library.accessGroups;
    return (
        <View style={{ gap: 12 }}>
            <View style={{ gap: 4 }}>
                <Label>{t('lmc.hub.whoReads')}</Label>
                <MissionSegmented<HubReadScope> testID="hub-read" value={value.read} onChange={(read) => update({ read })} options={[{ value: 'all', label: t('lmc.hub.readAll') }, { value: 'selected', label: t('lmc.hub.readSelected') }, { value: 'private', label: t('lmc.hub.readPrivate') }]} />
            </View>
            {value.read === 'selected' ? <People testID="hub-readers" members={library.members} groups={library.accessGroups} chosen={value.readers} chosenGroups={value.readGroups} onToggle={(id) => update({ readers: flip(value.readers, id) })} onToggleGroup={(id) => update({ readGroups: flip(value.readGroups, id) })} /> : null}
            {value.read === 'private' ? null : (
                <View style={{ gap: 4 }}>
                    <Label>{t('lmc.hub.whoDownloads')}</Label>
                    <MissionSegmented<HubDownloadScope> testID="hub-download" value={value.download} onChange={(download) => update({ download })} options={[{ value: 'readers', label: t('lmc.hub.downloadReaders') }, { value: 'selected', label: t('lmc.hub.readSelected') }, { value: 'private', label: t('lmc.hub.readPrivate') }]} />
                </View>
            )}
            {value.read !== 'private' && value.download === 'selected' ? <People testID="hub-downloaders" members={downloaderMembers} groups={downloaderGroups} chosen={value.downloaders} chosenGroups={value.downloadGroups} onToggle={(id) => update({ downloaders: flip(value.downloaders, id) })} onToggleGroup={(id) => update({ downloadGroups: flip(value.downloadGroups, id) })} /> : null}
        </View>
    );
}

// ---------------------------------------------------------------------------
// Publish and edit
// ---------------------------------------------------------------------------

type Page = { filename: string; htmlBase64: string; size: number };
/** The file stays at hand: what was uploaded lasts a quarter of an hour and is used up by the first save. */
type Bundle = { file: File; uploaded: HubUploadedBundle };

async function readPage(file: File, limit: number): Promise<Page> {
    if (!/\.html?$/i.test(file.name)) throw new Error(t('lmc.hub.onlyHtml'));
    if (file.size > limit) throw new Error(t('lmc.resourceHub.errTooLarge'));
    if (file.size === 0) throw new Error(t('lmc.resourceHub.errEmpty'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error(t('lmc.resourceHub.errNotUtf8')); }
    return { filename: safeHtmlFilename(file.name), htmlBase64: encodeBase64(bytes), size: bytes.length };
}

export function HubEditorDialog({ resource, onClose }: { resource?: HubResource; onClose?: () => void }) {
    const { theme, colors } = useLook();
    const zh = isChineseLanguage(getCurrentLanguage());
    const library = useNativeHubStore((state) => state.library);
    const [kind, setKind] = React.useState<HubResource['kind']>(resource?.kind ?? 'hosted_html');
    const [page, setPage] = React.useState<Page | null>(null);
    const [url, setUrl] = React.useState(resource?.kind === 'internal_app' ? resource.upstreamUrl ?? '' : resource?.kind === 'link' ? resource.url : '');
    const [repoUrl, setRepoUrl] = React.useState(resource?.repoUrl ?? '');
    const [bundle, setBundle] = React.useState<Bundle | null>(null);
    const [uploading, setUploading] = React.useState(false);
    const upload = React.useRef(0);
    const spent = React.useRef(false);
    const nextVersionSuggestion = resource ? `V${(resource.versionNumber ?? (resource.revisionCount ?? 0) + 1) + 1}` : 'V1';
    const [form, setForm] = React.useState({
        name: resource?.name ?? '', project: resource?.project ?? library?.projects[0] ?? '', type: resource?.type ?? library?.types[0] ?? '', conclusion: resource?.conclusion ?? '', background: resource?.background ?? '',
        provenance: resource?.provenance ?? '', description: resource?.description ?? '', ownerName: resource?.ownerName ?? '',
        versionLabel: resource ? '' : 'V1', changeNote: '',
    });
    const [topicIds, setTopicIds] = React.useState<string[]>([]);
    const [audiences, setAudiences] = React.useState<string[]>(resource?.audiences ?? []);
    const [submitted, setSubmitted] = React.useState(resource?.submittedToExecutive ?? false);
    const [inherit, setInherit] = React.useState(resource?.inheritPermissions ?? true);
    const [permissions, setPermissions] = React.useState<HubPermissions>(resource?.permissions ?? OPEN_PERMISSIONS);
    const [revision, setRevision] = React.useState(resource?.editRevision ?? '');
    const [conflict, setConflict] = React.useState<ResourceHubError | null>(null);
    const [problem, setProblem] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [over, setOver] = React.useState(false);
    const [limit, setLimit] = React.useState(MAX_HTML_BYTES);
    const input = React.useRef<HTMLInputElement>(null);
    React.useEffect(() => { loadResourceHubConfig().then((config) => { if (config.maxHtmlBytes > 0) setLimit(config.maxHtmlBytes); }, () => {}); }, []);
    if (!library) return null;
    // Leaving a topic happens on the topic's own page.
    const topics = library.topics.filter((topic) => !resource?.topicIds.includes(topic.id));
    const set = (patch: Partial<typeof form>) => { setForm((known) => ({ ...known, ...patch })); setProblem(null); };
    const takeBundle = async (file: File, zip: boolean) => {
        const most = library.maxBundleZipBytes ?? 0;
        const wrong = !zip ? (zh ? '请选择 .zip 项目包' : 'Choose a .zip bundle') : file.size === 0 ? t('lmc.resourceHub.errEmpty') : most > 0 && file.size > most ? (zh ? `项目包不能超过 ${fileSize(most)}` : `A bundle can be up to ${fileSize(most)}`) : null;
        if (wrong) { setProblem(wrong); return; }
        const mine = ++upload.current;
        setKind('hosted_bundle');
        setBundle(null);
        setProblem(null);
        setUploading(true);
        try {
            const uploaded = await uploadHubBundleZip(file);
            if (mine !== upload.current) return;
            spent.current = false;
            setBundle({ file, uploaded });
            setForm((known) => (known.name.trim() ? known : { ...known, name: file.name.replace(/\.zip$/i, '').slice(0, 120) }));
        } catch (error) {
            if (mine === upload.current) setProblem(hubActionFailure(error));
        } finally {
            if (mine === upload.current) setUploading(false);
        }
    };
    const take = async (file: File | undefined) => {
        if (!file) return;
        const zip = /\.zip$/i.test(file.name);
        if (kind === 'hosted_bundle' ? zip || resource : zip && !resource) { await takeBundle(file, zip); return; }
        try {
            const next = await readPage(file, limit);
            setPage(next);
            setKind('hosted_html');
            setProblem(null);
            setForm((known) => (known.name.trim() ? known : { ...known, name: next.filename.replace(/\.html$/i, '').slice(0, 120) }));
        } catch (error) {
            setProblem(error instanceof Error ? error.message : t('lmc.resourceHub.errUnreadable'));
        }
    };
    const link = /^https?:\/\/\S+$/i.test(url.trim());
    const repo = repoUrl.trim();
    const repoFine = repo === '' || /^https?:\/\/\S+$/i.test(repo);
    const filled = kind === 'link' || kind === 'internal_app' ? link : kind === 'hosted_bundle' ? (bundle !== null || resource?.kind === 'hosted_bundle') && !uploading : page !== null || resource?.hosted === true;
    // “Selected people” with nobody selected would quietly hide the entry from everyone or fail server ACL checks.
    const normalizedPerms = normalizePermissions(permissions);
    const readable = inherit || isPermissionsComplete(normalizedPerms);
    const ready = readable && form.name.trim() !== '' && form.project !== '' && form.type !== '' && filled && repoFine && !busy;
    const save = async (overwrite?: { liveRevision?: string }) => {
        if (!ready) return;
        setBusy(true);
        setProblem(null);
        const text = (value: string) => value.trim();
        const body: HubResourceInput = {
            name: text(form.name), project: form.project, type: form.type, description: text(form.description), audiences,
            ...(text(form.ownerName) ? { ownerName: text(form.ownerName) } : {}),
            ...(text(form.versionLabel) ? { versionLabel: text(form.versionLabel) } : {}),
            ...(text(form.changeNote) ? { changeNote: text(form.changeNote) } : {}),
            ...(kind === 'link' || kind === 'internal_app' ? { url: text(url) } : kind === 'hosted_html' && page ? { filename: page.filename, htmlBase64: page.htmlBase64 } : {}),
            inheritPermissions: inherit, ...(inherit ? {} : { permissions: normalizedPerms }), submittedToExecutive: submitted,
        };
        const optional = { repoUrl: repo, background: text(form.background), conclusion: text(form.conclusion), provenance: text(form.provenance) };
        try {
            if (kind === 'hosted_bundle' && bundle) {
                let { uploaded } = bundle;
                if (spent.current || uploaded.expiresAt < Date.now() + 15_000) {
                    uploaded = await uploadHubBundleZip(bundle.file);
                    setBundle({ file: bundle.file, uploaded });
                }
                spent.current = true;
                body.bundleToken = uploaded.bundleToken;
            }
            if (resource) {
                const saved = await updateHubResource(resource.id, {
                    ...body, ...Object.fromEntries(Object.entries(optional).map(([key, value]) => [key, value || null])),
                    expectedRevision: overwrite?.liveRevision ?? revision, ...(overwrite ? { forceOverwrite: true } : {}),
                });
                const today = new Date().toISOString().slice(0, 10);
                for (const id of topicIds) await putHubTopicItem(id, { resourceId: saved.id, day: today });
            } else {
                await createHubResource({ kind, ...body, ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value)), ...(topicIds.length ? { topicIds } : {}) });
            }
            showToast(resource ? t('lmc.hub.saved') : t('lmc.hub.published'), 'success');
            onClose?.();
        } catch (error) {
            if (isRevisionConflict(error)) setConflict(error as ResourceHubError);
            else setProblem(hubActionFailure(error));
        } finally {
            setBusy(false);
        }
    };

    const zipped = kind === 'hosted_bundle';
    const chosen = zipped ? bundle?.uploaded.filename : page?.filename;
    const pickLabel = zipped
        ? uploading ? (zh ? '正在上传并检查…' : 'Uploading and checking…') : resource ? (zh ? '替换项目包' : 'Replace the bundle') : (zh ? '拖入或选择 .zip 项目包' : 'Drop or choose a .zip bundle')
        : resource?.hosted ? t('lmc.hub.replacePage') : t('lmc.hub.dropPage');
    const pickDetail = !zipped ? (page ? fileSize(page.size) : t('lmc.hub.dropHint', { name: fileSize(limit) }))
        : bundle ? `${fileSize(bundle.uploaded.size)} · ${zh ? `${bundle.uploaded.fileCount} 个文件` : `${bundle.uploaded.fileCount} files`} · ${bundle.uploaded.entryFile}`
            : `${zh ? '打包后的静态网站，需含 index.html' : 'A built static site with an index.html'}${library.maxBundleZipBytes ? ` · ≤ ${fileSize(library.maxBundleZipBytes)}` : ''}`;

    if (conflict) return (
        <Shell testID="hub-editor-conflict" title={t('lmc.hub.conflictTitle')} onClose={onClose} footer={(
            <>
                <MissionButton testID="hub-conflict-back" label={t('lmc.hub.conflictBack')} onPress={() => setConflict(null)} />
                <MissionButton testID="hub-conflict-overwrite" kind="danger" busy={busy} label={t('lmc.hub.conflictOverwrite')} onPress={() => { const live = conflict.liveRevision; if (live) setRevision(live); setConflict(null); void save({ liveRevision: live }); }} />
            </>
        )}>
            <Text style={{ ...uiFont.bodySm, color: theme.colors.text }}>{t('lmc.hub.conflictBody')}</Text>
            {conflict.liveResource ? (
                <View style={{ borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 4 }}>
                    <Label>{t('lmc.hub.conflictLive')}</Label>
                    <Text style={{ ...uiFont.bodySm, color: theme.colors.text }}>{conflict.liveResource.name}</Text>
                    {conflict.liveResource.description ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary }}>{conflict.liveResource.description}</Text> : null}
                </View>
            ) : null}
        </Shell>
    );

    return (
        <Shell testID="hub-editor" title={resource ? t('lmc.hub.editTitle') : t('lmc.hub.publish')} onClose={onClose} footer={(
            <>
                <MissionButton testID="hub-editor-cancel" label={t('common.cancel')} onPress={() => onClose?.()} />
                <MissionButton testID="hub-editor-save" kind="primary" busy={busy} disabled={!ready} label={resource ? t('common.save') : t('lmc.hub.publish')} onPress={() => void save()} />
            </>
        )}>
            {resource ? null : <MissionSegmented<HubResource['kind']> fit testID="hub-kind" value={kind} onChange={(next) => { setKind(next); setProblem(null); }} options={[{ value: 'hosted_html', label: t('lmc.hub.kindPage') }, { value: 'hosted_bundle', label: zh ? '项目包' : 'Bundle' }, { value: 'internal_app', label: zh ? '内网应用' : 'Internal app' }, { value: 'link', label: t('lmc.hub.kindLink') }]} />}
            {isHubApp({ kind }) && library.appsOriginConfigured === false ? <MissionNotice testID="hub-apps-origin-missing" tone="warning" icon="alert-circle-outline">{zh ? '站点尚未配置独立应用域名（LMC_RESOURCE_APPS_ORIGIN）。现在可以发布，管理员配置后才能打开。' : 'This server has no separate address for apps yet (LMC_RESOURCE_APPS_ORIGIN). You can publish now; it opens once an administrator sets one.'}</MissionNotice> : null}
            {kind === 'hosted_html' || kind === 'hosted_bundle' ? (
                <div
                    data-testid="hub-drop"
                    onDragOver={(event) => { event.preventDefault(); setOver(true); }}
                    onDragLeave={() => setOver(false)}
                    onDrop={(event) => { event.preventDefault(); setOver(false); void take(event.dataTransfer.files[0]); }}
                >
                    <Pressable testID="hub-pick" accessibilityRole="button" accessibilityLabel={pickLabel} accessibilityState={{ busy: uploading }} onPress={() => input.current?.click()}
                        style={{ width: '100%', minHeight: 92, borderRadius: 14, borderWidth: 1, borderStyle: chosen ? 'solid' : 'dashed', borderColor: over ? theme.colors.text : colors.border, backgroundColor: over ? theme.colors.surfaceHigh : 'transparent', alignItems: 'center', justifyContent: 'center', gap: 5, padding: 14 }}>
                        <Ionicons name={!chosen ? 'arrow-up-outline' : zipped ? 'archive-outline' : 'document-text-outline'} size={20} color={theme.colors.textSecondary} />
                        <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text }}>{chosen ?? pickLabel}</Text>
                        <Text testID="hub-pick-detail" style={{ ...uiFont.caption, color: theme.colors.textSecondary, textAlign: 'center' }}>{pickDetail}</Text>
                    </Pressable>
                    <input ref={input} data-testid="hub-file" type="file" accept={zipped ? '.zip,application/zip' : '.html,.htm,text/html'} aria-label={pickLabel} style={{ display: 'none' }} onChange={(event) => { void take(event.target.files?.[0]); event.target.value = ''; }} />
                </div>
            ) : <MissionField testID="hub-url" label={kind === 'internal_app' ? (zh ? '内网服务地址' : 'Internal service address') : t('lmc.hub.address')} hint={kind === 'internal_app' ? (zh ? '由服务器转发访问，仅发布者和管理员能看到此地址' : 'Reached through the server. Only those who can edit this entry see the address.') : undefined} placeholder={kind === 'internal_app' ? 'http://' : 'https://'} value={url} onChangeText={setUrl} maxLength={2048} autoCapitalize="none" />}
            <MissionField testID="hub-repo-url" label={zh ? '代码仓库（选填）' : 'Repository (optional)'} placeholder="https://" hint={repoFine ? undefined : (zh ? '请填写 http(s) 开头的网页地址' : 'Use an address that starts with http(s)')} value={repoUrl} onChangeText={(value) => { setRepoUrl(value); setProblem(null); }} maxLength={2048} autoCapitalize="none" />
            <MissionField testID="hub-name" label={t('lmc.hub.name')} value={form.name} maxLength={120} onChangeText={(name) => set({ name })} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <View style={{ flexGrow: 1, flexBasis: 140 }}>
                    <MissionField
                        testID="hub-version-label"
                        label={zh ? '版本标签（选填）' : 'Version label (optional)'}
                        placeholder={nextVersionSuggestion}
                        value={form.versionLabel}
                        maxLength={32}
                        onChangeText={(versionLabel) => set({ versionLabel })}
                    />
                </View>
                <View style={{ flexGrow: 2, flexBasis: 220 }}>
                    <MissionField
                        testID="hub-change-note"
                        label={zh ? '本版更新说明（选填）' : 'Version note (optional)'}
                        placeholder={resource ? (zh ? '例如：补充最新留存数据与结论' : 'e.g. Added Q1 cohort data') : (zh ? '例如：初版定稿' : 'e.g. Initial release')}
                        value={form.changeNote}
                        maxLength={240}
                        onChangeText={(changeNote) => set({ changeNote })}
                    />
                </View>
            </View>
            <MissionField testID="hub-conclusion" label={t('lmc.hub.conclusion')} hint={t('lmc.hub.conclusionHint')} value={form.conclusion} maxLength={600} onChangeText={(conclusion) => set({ conclusion })} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <Choice testID="hub-editor-project" label={t('lmc.hub.project')} value={form.project} options={[...new Set([form.project, ...library.projects])].filter(Boolean).map((value) => ({ value, label: value }))} onChange={(project) => set({ project })} />
                <Choice testID="hub-editor-type" label={t('lmc.hub.type')} value={form.type} options={[...new Set([form.type, ...library.types])].filter(Boolean).map((value) => ({ value, label: value }))} onChange={(type) => set({ type })} />
            </View>
            <MissionField testID="hub-background" label={t('lmc.hub.background')} value={form.background} maxLength={600} multiline numberOfLines={2} onChangeText={(background) => set({ background })} />
            <MissionField testID="hub-provenance" label={t('lmc.hub.provenance')} value={form.provenance} maxLength={240} onChangeText={(provenance) => set({ provenance })} />
            <MissionField testID="hub-owner" label={t('lmc.hub.owner')} placeholder={t('lmc.hub.ownerHint')} value={form.ownerName} maxLength={80} onChangeText={(ownerName) => set({ ownerName })} />
            <View style={{ gap: 6 }}>
                <Label>{t('lmc.hub.audiences')}</Label>
                <HubLabelPicker testID="hub-audiences" known={audienceLabels(library.resources)} value={audiences} onChange={setAudiences} />
            </View>
            {topics.length ? (
                <View style={{ gap: 6 }}>
                    <Label>{t('lmc.hub.joinTopics')}</Label>
                    <People testID="hub-editor-topics" members={topics.map((topic) => ({ id: topic.id, displayName: topic.name, department: null }))} chosen={topicIds} onToggle={(id) => setTopicIds((known) => flip(known, id))} />
                </View>
            ) : null}
            <Line testID="hub-submit-toggle" label={t('lmc.hub.submit')} hint={t('lmc.hub.submitHint')} value={submitted} onChange={setSubmitted} />
            <Line testID="hub-inherit" label={t('lmc.hub.inherit')} hint={t('lmc.hub.inheritHint')} value={inherit} onChange={setInherit} />
            {inherit ? null : <Permissions value={permissions} onChange={setPermissions} library={library} />}
            {problem ? <MissionNotice testID="hub-editor-problem" tone="danger" icon="alert-circle-outline">{problem}</MissionNotice> : null}
        </Shell>
    );
}

// ---------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------

function useSave(onClose?: () => void) {
    const [busy, setBusy] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    const save = async (call: () => Promise<unknown>, done?: string) => {
        setBusy(true);
        setProblem(null);
        try {
            await call();
            showToast(done ?? t('lmc.hub.saved'), 'success');
            onClose?.();
            return true;
        } catch (error) {
            setProblem(hubActionFailure(error));
            return false;
        } finally {
            setBusy(false);
        }
    };
    return { busy, problem: problem ? <MissionNotice testID="hub-problem" tone="danger" icon="alert-circle-outline">{problem}</MissionNotice> : null, save };
}

export function HubTopicDialog({ topic, onClose }: { topic?: HubTopic; onClose?: () => void }) {
    const library = useNativeHubStore((state) => state.library);
    const [name, setName] = React.useState(topic?.name ?? '');
    const [project, setProject] = React.useState(topic?.project ?? '');
    const [note, setNote] = React.useState(topic?.note ?? '');
    const { busy, problem, save } = useSave(onClose);
    const knownProjects = library?.projects ?? [];
    const projectOptions = [
        { value: '', label: t('lmc.hub.topicProjectNone') },
        ...(project && !knownProjects.includes(project) ? [{ value: project, label: project }] : []),
        ...knownProjects.map((p) => ({ value: p, label: p })),
    ];
    const input = {
        name: name.trim(),
        project: project.trim() ? project.trim() : null,
        note: note.trim(),
    };
    return (
        <Shell testID="hub-topic-dialog" title={topic ? t('lmc.hub.topicEdit') : t('lmc.hub.topicNew')} onClose={onClose} footer={(
            <>
                <MissionButton label={t('common.cancel')} onPress={() => onClose?.()} />
                <MissionButton testID="hub-topic-save" kind="primary" busy={busy} disabled={!input.name} label={t('common.save')} onPress={() => void save(() => (topic ? updateHubTopic(topic.id, input) : createHubTopic(input)))} />
            </>
        )}>
            <MissionField testID="hub-topic-name" label={t('lmc.hub.topicName')} value={name} maxLength={80} onChangeText={setName} />
            {knownProjects.length > 0 || project ? (
                <View style={{ flexDirection: 'row' }}>
                    <Choice testID="hub-topic-project" label={t('lmc.hub.project')} value={project} options={projectOptions} onChange={setProject} />
                </View>
            ) : null}
            <MissionField testID="hub-topic-note" label={t('lmc.hub.topicNote')} value={note} maxLength={400} multiline numberOfLines={3} onChangeText={setNote} />
            {problem}
        </Shell>
    );
}

export function HubTopicItemDialog({ topic, onClose }: { topic: HubTopic; onClose?: () => void }) {
    const library = useNativeHubStore((state) => state.library);
    const free = (library?.resources ?? []).filter((item) => !item.archived && !topic.items.some((entry) => entry.resourceId === item.id));
    const [resourceId, setResourceId] = React.useState(free[0]?.id ?? '');
    const [day, setDay] = React.useState(() => new Date().toISOString().slice(0, 10));
    const [stage, setStage] = React.useState('');
    const { busy, problem, save } = useSave(onClose);
    return (
        <Shell testID="hub-topic-item-dialog" title={t('lmc.hub.topicAddTitle', { name: topic.name })} onClose={onClose} footer={(
            <>
                <MissionButton label={t('common.cancel')} onPress={() => onClose?.()} />
                <MissionButton testID="hub-topic-item-save" kind="primary" busy={busy} disabled={!resourceId || !day.trim()} label={t('lmc.hub.topicAdd')} onPress={() => void save(() => putHubTopicItem(topic.id, { resourceId, day: day.trim(), ...(stage.trim() ? { stage: stage.trim() } : {}) }))} />
            </>
        )}>
            {free.length ? <View style={{ flexDirection: 'row' }}><Choice testID="hub-topic-item-resource" label={t('lmc.hub.entry')} value={resourceId} options={free.map((item) => ({ value: item.id, label: item.name }))} onChange={setResourceId} /></View> : <MissionNotice>{t('lmc.hub.topicAllIn')}</MissionNotice>}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <View style={{ flexGrow: 1, flexBasis: 160 }}><MissionField testID="hub-topic-item-day" label={t('lmc.hub.date')} value={day} maxLength={32} onChangeText={setDay} /></View>
                <View style={{ flexGrow: 1, flexBasis: 160 }}><MissionField testID="hub-topic-item-stage" label={t('lmc.hub.stage')} placeholder={t('lmc.hub.stageHint')} value={stage} maxLength={48} onChangeText={setStage} /></View>
            </View>
            {problem}
        </Shell>
    );
}

// ---------------------------------------------------------------------------
// Settings, for administrators
// ---------------------------------------------------------------------------

type SettingsTab = 'lists' | 'groups' | 'defaults';

export function HubSettingsDialog({ onClose }: { onClose?: () => void }) {
    const [tab, setTab] = React.useState<SettingsTab>('lists');
    const library = useNativeHubStore((state) => state.library);
    if (!library?.canManage) return null;
    return (
        <Shell testID="hub-settings-dialog" title={t('lmc.hub.settings')} onClose={onClose} footer={<MissionButton testID="hub-settings-done" label={t('lmc.hub.done')} onPress={() => onClose?.()} />}>
            <MissionSegmented<SettingsTab> testID="hub-settings-tab" value={tab} onChange={setTab} options={[{ value: 'lists', label: t('lmc.hub.setLists') }, { value: 'groups', label: t('lmc.hub.setGroups') }, { value: 'defaults', label: t('lmc.hub.setDefaults') }]} />
            {tab === 'lists' ? <Lists library={library} /> : tab === 'groups' ? <Groups library={library} /> : <Defaults library={library} />}
        </Shell>
    );
}

function Lists({ library }: { library: HubLibrary }) {
    const [projects, setProjects] = React.useState(library.projects.join('\n'));
    const [types, setTypes] = React.useState(library.types.join('\n'));
    const { busy, problem, save } = useSave();
    const input = { projects: linesOf(projects, 48), types: linesOf(types, 32) };
    return (
        <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <View style={{ flexGrow: 1, flexBasis: 220 }}><MissionField testID="hub-set-projects" label={t('lmc.hub.project')} hint={t('lmc.hub.onePerLine')} value={projects} multiline style={{ minHeight: 190, textAlignVertical: 'top' }} onChangeText={setProjects} /></View>
                <View style={{ flexGrow: 1, flexBasis: 220 }}><MissionField testID="hub-set-types" label={t('lmc.hub.type')} hint={t('lmc.hub.onePerLine')} value={types} multiline style={{ minHeight: 190, textAlignVertical: 'top' }} onChangeText={setTypes} /></View>
            </View>
            {problem}
            <View style={{ alignSelf: 'flex-end' }}><MissionButton testID="hub-set-lists-save" kind="primary" busy={busy} disabled={!input.projects.length || !input.types.length} label={t('common.save')} onPress={() => void save(() => saveHubTaxonomy(input))} /></View>
        </>
    );
}

function Listed({ title, detail, onEdit, onDelete, testID }: { title: string; detail: string; onEdit: () => void; onDelete: () => void; testID: string }) {
    const { theme } = useLook();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.divider, paddingBottom: 8 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text }}>{title}</Text>
                <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.textSecondary }}>{detail}</Text>
            </View>
            <MissionButton testID={`${testID}-edit`} label={t('lmc.hub.edit')} onPress={onEdit} />
            <MissionButton testID={`${testID}-delete`} label={t('common.delete')} onPress={onDelete} />
        </View>
    );
}

function Groups({ library }: { library: HubLibrary }) {
    const [editing, setEditing] = React.useState<{ id?: string; name: string; memberIds: string[] } | null>(null);
    const { busy, problem, save } = useSave();
    if (editing) return (
        <>
            <MissionField testID="hub-group-name" label={t('lmc.hub.groupName')} value={editing.name} maxLength={60} onChangeText={(name) => setEditing({ ...editing, name })} />
            <People testID="hub-group-members" members={library.members} chosen={editing.memberIds} onToggle={(id) => setEditing({ ...editing, memberIds: flip(editing.memberIds, id) })} />
            {problem}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                <MissionButton label={t('common.cancel')} onPress={() => setEditing(null)} />
                <MissionButton testID="hub-group-save" kind="primary" busy={busy} disabled={!editing.name.trim()} label={t('common.save')} onPress={() => void save(() => saveHubGroup({ ...editing, name: editing.name.trim() })).then((done) => { if (done) setEditing(null); })} />
            </View>
        </>
    );
    return (
        <>
            {library.accessGroups.length === 0 ? <MissionNotice>{t('lmc.hub.groupsEmpty')}</MissionNotice> : library.accessGroups.map((group) => (
                <Listed key={group.id} testID={`hub-group-${group.id}`} title={group.name} detail={t('lmc.hub.memberCount', { count: group.memberCount })} onEdit={() => setEditing({ id: group.id, name: group.name, memberIds: group.memberIds ?? [] })} onDelete={() => void save(() => deleteHubGroup(group.id), t('lmc.hub.deleted'))} />
            ))}
            {problem}
            <View style={{ alignSelf: 'flex-start' }}><MissionButton testID="hub-group-new" icon="add" label={t('lmc.hub.groupNew')} onPress={() => setEditing({ name: '', memberIds: [] })} /></View>
        </>
    );
}

function Defaults({ library }: { library: HubLibrary }) {
    const [editing, setEditing] = React.useState<{ id?: string; project: string; type: string; permissions: HubPermissions } | null>(null);
    const { busy, problem, save } = useSave();
    const scope: Record<HubReadScope, string> = { all: t('lmc.hub.readAll'), selected: t('lmc.hub.readSelected'), private: t('lmc.hub.readPrivate') };
    if (editing) return (
        <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <Choice testID="hub-policy-project" label={t('lmc.hub.project')} value={editing.project} options={[{ value: '', label: t('lmc.hub.anyProject') }, ...library.projects.map((value) => ({ value, label: value }))]} onChange={(project) => setEditing({ ...editing, project })} />
                <Choice testID="hub-policy-type" label={t('lmc.hub.type')} value={editing.type} options={[{ value: '', label: t('lmc.hub.anyType') }, ...library.types.map((value) => ({ value, label: value }))]} onChange={(type) => setEditing({ ...editing, type })} />
            </View>
            <Permissions value={editing.permissions} onChange={(permissions) => setEditing({ ...editing, permissions })} library={library} />
            {problem}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                <MissionButton label={t('common.cancel')} onPress={() => setEditing(null)} />
                <MissionButton testID="hub-policy-save" kind="primary" busy={busy} disabled={(!editing.project && !editing.type) || !isPermissionsComplete(normalizePermissions(editing.permissions))} label={t('common.save')} onPress={() => void save(() => saveHubPolicy({ ...(editing.id ? { id: editing.id } : {}), ...(editing.project ? { project: editing.project } : {}), ...(editing.type ? { type: editing.type } : {}), permissions: normalizePermissions(editing.permissions) })).then((done) => { if (done) setEditing(null); })} />
            </View>
        </>
    );
    const policies = library.defaultPolicies ?? [];
    return (
        <>
            {policies.length === 0 ? <MissionNotice>{t('lmc.hub.defaultsEmpty')}</MissionNotice> : policies.map((policy) => (
                <Listed key={policy.id} testID={`hub-policy-${policy.id}`} title={`${policy.project ?? t('lmc.hub.anyProject')} · ${policy.type ?? t('lmc.hub.anyType')}`} detail={scope[policy.permissions.read]} onEdit={() => setEditing({ id: policy.id, project: policy.project ?? '', type: policy.type ?? '', permissions: policy.permissions })} onDelete={() => void save(() => deleteHubPolicy(policy.id), t('lmc.hub.deleted'))} />
            ))}
            {problem}
            <View style={{ alignSelf: 'flex-start' }}><MissionButton testID="hub-policy-new" icon="add" label={t('lmc.hub.defaultNew')} onPress={() => setEditing({ project: '', type: '', permissions: OPEN_PERMISSIONS })} /></View>
        </>
    );
}

// ---------------------------------------------------------------------------
// Access for many entries at once
// ---------------------------------------------------------------------------

const SKIPPED: Record<HubGroupSkip, () => string> = {
    not_found: () => t('lmc.hub.skipGone'), archived: () => t('lmc.hub.skipArchived'), not_hosted: () => t('lmc.hub.skipLink'), no_audience_match: () => t('lmc.hub.skipNoMatch'),
    already_open_to_all: () => t('lmc.hub.skipOpen'), download_follows_readers: () => t('lmc.hub.skipFollows'), open_to_all_not_group_scoped: () => t('lmc.hub.skipNotScoped'), no_change: () => t('lmc.hub.skipSame'),
};

/** Nothing is changed before it has been shown, and for ten minutes it can be taken back. */
export function HubGroupAccessDialog({ ids, onDone, onClose }: { ids: readonly string[]; onDone: () => void; onClose?: () => void }) {
    const { theme, colors } = useLook();
    const groups = useNativeHubStore((state) => state.library?.accessGroups) ?? [];
    const [groupIds, setGroupIds] = React.useState<string[]>([]);
    const [mode, setMode] = React.useState<HubGroupMode>('read');
    const [matchAudienceTags, setMatch] = React.useState(true);
    const [matchTouched, setMatchTouched] = React.useState(false);
    const [plan, setPlan] = React.useState<HubGroupAccessAnswer | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    // A plan belongs to exactly these choices.
    const change = (apply: () => void) => { apply(); setPlan(null); setProblem(null); };
    const run = async () => {
        if (busy || groupIds.length === 0) return;
        setBusy(true);
        setProblem(null);
        const input = { ids: [...ids], groupIds, mode, matchAudienceTags };
        try {
            if (!plan) { setPlan(await previewHubGroupAccess(input)); return; }
            const { updatedIds } = await applyHubGroupAccess(input);
            showToast(t('lmc.hub.groupDone', { count: updatedIds.length }), 'success');
            onDone();
            onClose?.();
        } catch (error) {
            setProblem(hubActionFailure(error));
        } finally {
            setBusy(false);
        }
    };
    const skipped = [...(plan?.skipped ?? []).reduce((known, item) => known.set(item.reason, [...(known.get(item.reason) ?? []), item.name]), new Map<HubGroupSkip, string[]>())];
    const tooMany = ids.length > HUB_BATCH_LIMIT;
    return (
        <Shell testID="hub-group-access" title={t('lmc.hub.groupAccessTitle', { count: ids.length })} onClose={onClose} footer={(
            <>
                <MissionButton testID="hub-group-cancel" label={t('common.cancel')} onPress={() => onClose?.()} />
                <MissionButton testID="hub-group-run" kind="primary" busy={busy} disabled={tooMany || groupIds.length === 0 || (plan !== null && plan.planned.length === 0)} label={plan ? t('lmc.hub.groupApply', { count: plan.planned.length }) : t('lmc.hub.groupPreview')} onPress={() => void run()} />
            </>
        )}>
            {tooMany ? <MissionNotice tone="warning">{t('lmc.hub.groupLimit', { count: HUB_BATCH_LIMIT })}</MissionNotice> : null}
            <MissionSegmented<HubGroupMode> testID="hub-group-mode" value={mode} onChange={(next) => change(() => { setMode(next); if (!matchTouched) setMatch(next !== 'revoke'); })} options={[{ value: 'read', label: t('lmc.hub.groupRead') }, { value: 'read_download', label: t('lmc.hub.groupReadDownload') }, { value: 'revoke', label: t('lmc.hub.groupRevoke') }]} />
            <View style={{ gap: 6 }}>
                <Label>{t('lmc.hub.setGroups')}</Label>
                {groups.length ? <People testID="hub-group" members={[]} groups={groups} chosen={[]} chosenGroups={groupIds} onToggle={() => {}} onToggleGroup={(id) => change(() => setGroupIds(flip(groupIds, id)))} /> : <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary }}>{t('lmc.hub.groupsEmpty')}</Text>}
            </View>
            <Line testID="hub-group-match" label={t('lmc.hub.groupMatch')} hint={t('lmc.hub.groupMatchHint')} value={matchAudienceTags} onChange={(next) => change(() => { setMatchTouched(true); setMatch(next); })} />
            {problem ? <MissionNotice tone="danger" testID="hub-group-problem">{problem}</MissionNotice> : null}
            {plan ? (
                <View testID="hub-group-plan" style={{ borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 10 }}>
                    <Label>{plan.planned.length ? t('lmc.hub.groupPlan', { count: plan.planned.length }) : t('lmc.hub.groupPlanNone')}</Label>
                    {plan.planned.slice(0, 50).map((item) => (
                        <View key={item.id} testID={`hub-group-plan-${item.id}`} style={{ flexDirection: 'row', gap: 12 }}>
                            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text }}>{item.name}</Text>
                            <Text numberOfLines={1} style={{ maxWidth: '45%', ...uiFont.caption, lineHeight: uiFont.bodySm.lineHeight, color: theme.colors.textSecondary }}>{item.matchedGroupNames.join(', ')}</Text>
                        </View>
                    ))}
                    {plan.planned.length > 50 ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary }}>{t('lmc.hub.andMore', { count: plan.planned.length - 50 })}</Text> : null}
                    {skipped.map(([reason, names]) => (
                        <View key={reason} testID={`hub-group-skip-${reason}`} style={{ gap: 1 }}>
                            <Text style={{ ...uiFont.caption, color: theme.colors.text }}>{SKIPPED[reason]?.() ?? reason} ({names.length})</Text>
                            <Text numberOfLines={2} style={{ ...uiFont.caption, color: theme.colors.textSecondary }}>{names.join(', ')}</Text>
                        </View>
                    ))}
                </View>
            ) : null}
        </Shell>
    );
}
