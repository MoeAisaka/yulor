import { Modal } from '@/modal';
import { apiSocket } from '@/sync/apiSocket';
import { storage } from '@/sync/storage';
import { sessionCapabilities } from '@/sync/sessionCapabilities';
import { deliverResourceFile } from '@/utils/deliverResourceFile';
import { isInsideSessionProject } from '@/utils/resourceFileScope';
import { FileActionSheet, type FileAction } from '@/components/FileActionSheet';
import { openFileReference } from './openFileReference';
import { fileName } from './fileKinds';
import { Platform } from 'react-native';
import { getCurrentLanguage, t } from '@/text';
import { buildLocalIdeUri, detectHostPlatform, getLocalIdeCopy, isWindowsStylePath, type LocalIdeEditor } from './localIdeUri';
import { readSessionResource } from '@/utils/readSessionResource';
import { openSavedFile } from '@/components/SavedFileDialog';
import { filePublicationSchema } from 'lmc-wire';
import { randomUUID } from 'expo-crypto';
import { showToast } from '@/components/lmc/Toast';
import { findPublishedAssetId, openSharedPublishedFile } from './openSharedPublishedFile';
import { formatSessionFileError, isMissingFileError } from './sessionFileErrors';
import { isTauri } from '@/utils/isTauri';
import { canOpenSessionFileExternally, copySessionFilePreviewLink, isHtmlFilePath, openSessionFileInNewTab } from './sessionFileUrl';
import { toSessionRelativePath } from './sessionRelativePath';
import { hasActiveStageForSession, openInActiveStage } from '@/components/lmc/stageOpenerBridge';

/**
 * The four things you can do with a file a session knows about.
 *
 * One sheet, wherever the file was named: the resource window lists files, the
 * transcript mentions them in prose, and picking one should not mean two
 * different interactions depending on where you found it. The choice that
 * matters is which device receives the file, and only the sheet states it.
 */

type Delivery = 'open-host' | 'download' | 'share';

const inFlight = new Set<string>();
// Retain an upload intent across a lost RPC reply. Retrying the menu action
// resumes this job instead of uploading another snapshot without knowing it.
const saveIntents = new Map<string, string>();

/** Reads the file off the session's device, following the chunk cursor to the end. */
async function fetchResource(sessionId: string, path: string) {
    const first = await readSessionResource<{ success: boolean; name?: string; content?: string; error?: string; nextOffset?: number | null; revision?: string }>(
        sessionId, { path, action: 'download' },
    );
    if (!first.success) throw new Error(first.error || t('lmc.resources.operationFailed'));
    const chunks = [first.content || ''];
    let next = first.nextOffset;
    while (typeof next === 'number') {
        const part = await readSessionResource<any>(sessionId, { path, action: 'download', offset: next, revision: first.revision });
        if (!part.success) throw new Error(part.error || t('lmc.resources.downloadInterrupted'));
        if (typeof part.nextOffset === 'number' && part.nextOffset <= next) throw new Error(t('lmc.resources.downloadOffset'));
        chunks.push(part.content);
        next = part.nextOffset;
    }
    if (!first.name) throw new Error(t('lmc.resources.incompleteResponse'));
    return { name: first.name, content: chunks.join('') };
}

/** The host no longer has the file, but this session published a snapshot of it: open that instead. */
function openPublishedCopyIfMissing(sessionId: string, path: string, message: string): boolean {
    if (!isMissingFileError(message)) return false;
    const publishedId = findPublishedAssetId(sessionId, path);
    if (!publishedId) return false;
    openSavedFile(publishedId);
    return true;
}

async function deliver(sessionId: string, path: string, action: Delivery, onBusyChange?: (path: string | null) => void) {
    if (inFlight.has(path)) return;
    inFlight.add(path);
    onBusyChange?.(path);
    try {
        if (action === 'open-host') {
            const result = await apiSocket.sessionRPC<{ success: boolean; error?: string }, { path: string; action: string }>(sessionId, 'resource-file', { path, action });
            if (!result.success) throw new Error(result.error || t('lmc.resources.operationFailed'));
            return;
        }
        const file = await fetchResource(sessionId, path);
        if (action === 'share') {
            // A second tap restores the browser user gesture the network request spent.
            Modal.alert(t('lmc.resources.fileReady'), file.name, [
                { text: t('common.cancel'), style: 'cancel' },
                { text: t('lmc.resources.systemShare'), onPress: () => {
                    void deliverResourceFile(file, 'share').catch((error) => Modal.alert(t('lmc.resources.operationFailed'), error.message));
                } },
            ]);
            return;
        }
        await deliverResourceFile(file, 'download');
    } catch (error) {
        const message = error instanceof Error ? error.message : t('lmc.resources.retry');
        if (openPublishedCopyIfMissing(sessionId, path, message)) return;
        Modal.alert(t('lmc.resources.operationFailed'), formatSessionFileError(message, fileName(path)));
    } finally {
        inFlight.delete(path);
        onBusyChange?.(null);
    }
}

/** Launches an editor protocol link from a hidden anchor: no navigation away and no blank tab. */
function launchLocalIde(uri: string) {
    if (typeof document === 'undefined' || !document.body) return;
    const anchor = document.createElement('a');
    anchor.href = uri;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    try {
        anchor.click();
    } finally {
        document.body.removeChild(anchor);
    }
}

export function chooseSessionFile({ sessionId, path, line, onPreview, onBusyChange }: {
    sessionId: string;
    path: string;
    line?: number | null;
    /** Where "preview" goes. Defaults to reading the file and opening the viewer. */
    onPreview?: (path: string) => void;
    onBusyChange?: (path: string | null) => void;
}) {
    if (openSharedPublishedFile(sessionId, path)) return;
    const session = storage.getState().sessions[sessionId];
    const capabilities = sessionCapabilities(session?.metadata);
    const supported = capabilities.resourceFiles === true;
    const root = session?.metadata?.path;
    // The Agent only delivers files inside the project, so say so before the tap.
    const blocked = supported ? undefined : t('lmc.resources.unsupported');
    const copy = getLocalIdeCopy(getCurrentLanguage());
    const hostPlatform = detectHostPlatform(session?.metadata as { os?: string | null; platform?: string | null } | undefined);
    const ideAction = (editor: LocalIdeEditor): FileAction | null => {
        const uri = Platform.OS === 'web' ? buildLocalIdeUri(editor, path, line) : null;
        if (!uri) return null;
        return {
            key: editor,
            title: editor === 'vscode' ? copy.openVscode : copy.openCursor,
            subtitle: typeof line === 'number' && Number.isInteger(line) && line > 0 ? copy.jumpsToLine(line) : copy.ideHint,
            icon: 'code-slash-outline',
            onPress: () => launchLocalIde(uri),
        };
    };
    const ideActions = [ideAction('vscode'), ideAction('cursor')].filter((action): action is FileAction => action !== null);
    // A Windows path inside a session that is not on Windows is a personal-PC file: the local editor is the way in.
    const crossOsPersonalPath = isWindowsStylePath(path) && hostPlatform !== 'windows';
    const hostTitle = hostPlatform === 'unknown' ? t('lmc.resources.openOnHost') : copy.hostTitle(copy.host[hostPlatform]);
    const isZh = getCurrentLanguage().toLowerCase().startsWith('zh');
    const htmlQuickActions: FileAction[] = Platform.OS === 'web' && isHtmlFilePath(path) ? (() => {
        const relPath = toSessionRelativePath(path, root);
        const stageAvailable = hasActiveStageForSession(sessionId);
        const list: FileAction[] = [];
        if (stageAvailable) {
            list.push({
                key: 'stage-preview',
                title: isZh ? '在右侧直接渲染预览' : 'Preview in side stage',
                subtitle: isZh ? '自动加载同项目本地样式、脚本与图片，边聊边看' : 'Renders alongside chat with local CSS, JS, and images',
                icon: 'browsers-outline',
                onPress: () => { openInActiveStage(relPath, sessionId); },
            });
        }
        if (canOpenSessionFileExternally()) {
            const inTauri = isTauri();
            list.push({
                key: 'new-tab',
                title: inTauri
                    ? (isZh ? '在外部浏览器全屏预览' : 'Open preview in browser')
                    : (isZh ? '在新标签页全屏预览' : 'Open preview in new tab'),
                subtitle: inTauri
                    ? (isZh ? '直接在系统默认浏览器独立全屏查看完整页面' : 'Full-viewport sandboxed preview in your system browser')
                    : (isZh ? '独立无侧栏全屏查看完整页面，支持多标签页对照' : 'Full-viewport chromeless preview in a new browser tab'),
                icon: 'open-outline',
                onPress: () => { openSessionFileInNewTab(sessionId, relPath, { mode: 'preview' }); },
            });
        }
        list.push({
            key: 'copy-preview-link',
            title: isZh ? '复制预览链接' : 'Copy preview link',
            subtitle: isZh ? '复制独立预览地址，随时在新标签页中打开' : 'Copy standalone preview URL to open in any tab',
            icon: 'link-outline',
            onPress: () => {
                void copySessionFilePreviewLink(sessionId, relPath, { mode: 'preview' }).then((ok) => {
                    if (ok) showToast(isZh ? '已复制预览链接' : 'Preview link copied');
                });
            },
        });
        return list;
    })() : [];
    const actions: FileAction[] = [
        ...htmlQuickActions,
        ...(crossOsPersonalPath ? ideActions : []),
        { key: 'save', title: t('lmc.savedFiles.saveToLmc'), subtitle: t('lmc.savedFiles.saveToLmcSubtitle'), icon: 'cloud-upload-outline', disabledReason: capabilities.persistentFiles ? undefined : t('lmc.savedFiles.upgradeAgentToSave'), onPress: () => {
            void (async () => {
                if (inFlight.has(path)) return;
                inFlight.add(path); onBusyChange?.(path);
                const identity = sessionId + ':' + path;
                const requestId = saveIntents.get(identity) ?? randomUUID();
                saveIntents.set(identity, requestId);
                try {
                    const result = await apiSocket.sessionRPC<{ success: boolean; job?: unknown; error?: string }, { path: string; requestId: string }>(sessionId, 'publish-file', { path, requestId });
                    if (!result.success) throw new Error(result.error || t('lmc.savedFiles.saveFailed'));
                    let job = filePublicationSchema.parse(result.job);
                    while (job.state === 'uploading') {
                        showToast(t('lmc.savedFiles.savingToast', { percent: job.total ? Math.floor(job.bytes / job.total * 100) : null }));
                        const state = await apiSocket.sessionRPC<{ success: boolean; job?: unknown; error?: string }, { id: string }>(sessionId, 'file-publication', { id: job.id });
                        if (!state.success) throw new Error(state.error || t('lmc.savedFiles.saveStateUnavailable'));
                        job = filePublicationSchema.parse(state.job);
                    }
                    saveIntents.delete(identity);
                    if (job.state !== 'ready' || !job.file) throw new Error(job.error || t('lmc.savedFiles.saveFailed'));
                    openSavedFile(job.file.id);
                } catch (error) {
                    const message = error instanceof Error ? error.message : t('lmc.savedFiles.saveFailed');
                    if (openPublishedCopyIfMissing(sessionId, path, message)) return;
                    Modal.alert(t('lmc.savedFiles.saveModalTitle'), formatSessionFileError(message, fileName(path)));
                }
                finally { inFlight.delete(path); onBusyChange?.(null); }
            })();
        } },
        { key: 'preview', title: t('lmc.resources.preview'), subtitle: t('lmc.resources.previewHint'), icon: 'eye-outline', onPress: () => (onPreview ? onPreview(path) : void openFileReference(sessionId, path, line)) },
        ...(crossOsPersonalPath ? [] : ideActions),
        { key: 'host', title: hostTitle, subtitle: t('lmc.resources.openOnHostHint'), icon: 'desktop-outline', disabledReason: blocked, onPress: () => { void deliver(sessionId, path, 'open-host', onBusyChange); } },
        { key: 'download', title: t('lmc.resources.download'), subtitle: t('lmc.resources.downloadHint'), icon: 'download-outline', disabledReason: blocked, onPress: () => { void deliver(sessionId, path, 'download', onBusyChange); } },
        { key: 'share', title: t('lmc.resources.share'), subtitle: t('lmc.resources.shareHint'), icon: 'share-outline', disabledReason: blocked, onPress: () => { void deliver(sessionId, path, 'share', onBusyChange); } },
    ];
    Modal.show({
        component: FileActionSheet,
        props: {
            name: fileName(path) || t('lmc.resources.unnamedFile'),
            path,
            outsideProject: supported && root && !isInsideSessionProject(path, root) ? { root } : undefined,
            actions,
        },
    });
}
