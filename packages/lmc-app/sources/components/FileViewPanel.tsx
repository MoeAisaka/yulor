import { iconActionFrame } from '@/components/interactionGeometry';
/**
 * File view/edit overlay panel.
 * Hosted by a floating file dialog or the project-files dialog.
 * Renders rich previews, CodeMirror 6 reading/editing with outline & symbol lookup,
 * floating "Ask Agent" selection toolbar, and line-level Git Blame / File History.
 */
import * as React from 'react';
import { View, ScrollView, ActivityIndicator, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { MarkdownReviewView } from '@/components/lmc/MarkdownReviewView';
import { getV280CopyB } from '@/utils/lmc/v280CopyB';
import { DiffChunk } from '@/components/diff/DiffChunk';
import { sessionReadFile, sessionWriteFile } from '@/sync/ops';
import { Modal } from '@/modal';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { getCurrentLanguage, t } from '@/text';
import { layout } from '@/components/layout';
import { useSession } from '@/sync/storage';
import { rigCanUseShell, rigCanWriteFiles } from '@/sync/rig';
import { decodeBase64ToBytes, fileName as nameFromPath, isBinaryExtension, looksBinary } from '@/utils/lmc/fileKinds';
import { deliverResourceFile } from '@/utils/deliverResourceFile';
import { showToast } from '@/components/lmc/Toast';
import { RichFilePreview, type StandaloneHtmlControls } from '@/components/RichFilePreview';
import { FileDiffPane, useFileGitChange } from '@/components/FileDiffPane';
import {
    buildTruncatedTextPreview,
    getFilePreviewKind,
    isBinaryPreviewKind,
    isPrefixPreviewableTextKind,
    parseJsonPreview,
    readFilePreview,
    revokeFilePreviewUrls,
    type FilePreviewData,
    type TextPreviewTruncation,
} from '@/utils/lmc/filePreview';
import { FILE_PREVIEW_LIMIT } from '@/sync/apiFileAssets';
import { getFileLanguage } from '@/utils/lmc/codeLanguage';
import {
    formatPreviewLimit,
    LARGE_FILE_RICH_FEATURES_MAX_BYTES,
    PSD_PREFIX_THUMBNAIL_BYTES,
    resolveFilePreviewLimit,
    TEXT_PREFIX_PREVIEW_BYTES,
} from '@/utils/lmc/filePreviewLimits';
import { CodeTextPreview } from '@/components/preview/CodeTextPreview';
import { decodeTextBytes } from '@/utils/lmc/textBytes';
import { isRichTextKind, type RichTextKind } from '@/utils/lmc/richTextKinds';
import { formatSessionFileError, isMissingFileError } from '@/utils/lmc/sessionFileErrors';
import { isTauri } from '@/utils/isTauri';
import {
    buildStandaloneHtmlFileName,
    canExportStandaloneHtml,
    canOpenSessionFileExternally,
    copySessionFilePreviewLink,
    downloadStandaloneHtmlFile,
    openSessionFileInNewTab,
} from '@/utils/lmc/sessionFileUrl';
import {
    bundleWorkspaceHtml,
    MAX_WORKSPACE_HTML_ASSET_BYTES,
    revokeWorkspaceHtmlBundle,
    type WorkspaceHtmlBundleResult,
} from '@/utils/lmc/workspaceHtmlBundle';
import { useWorkspaceBus } from '@/components/lmc/workspaceBusStore';
import { lmcColors } from '@/components/lmc/lmcColors';
import { lmcElevation, lmcSurfaceBorder } from '@/components/lmc/elevation';
import type { CodeEditorHandle, CodeSelectionInfo } from '@/components/CodeEditor';
import {
    buildAskAgentPrompt,
    buildCodeReference,
    normalizeReaderPath,
} from '@/components/codeReader/fileReaderStore';
import {
    extractFileSymbols,
    searchCodeSymbol,
    type SymbolDefinitionPreview,
    type SymbolSearchResult,
} from '@/components/codeReader/codeSymbols';
import { CodeOutlinePanel } from '@/components/codeReader/CodeOutlinePanel';
import { SymbolLookupPanel } from '@/components/codeReader/SymbolLookupPanel';
import { GitBlameView } from '@/components/codeReader/GitBlameView';
import { GitHistoryView } from '@/components/codeReader/GitHistoryView';
import {
    useFileDiagnostics,
    type CodeDiagnostic,
} from '@/components/codeReader/codeDiagnostics';

export type FileDisplayMode = 'code' | 'edit' | 'preview' | 'diff' | 'blame' | 'history';

interface FileViewPanelProps {
    sessionId: string;
    filePath: string;
    /** Publishes edit/preview/save controls to the hosting dialog. */
    onHeaderRightSlotChange?: (slot: React.ReactNode) => void;
    /** Optional target line to scroll & highlight on load or jump. */
    targetLine?: number | null;
    /** Monotonic counter so jumping to the same line twice re-scrolls cleanly. */
    targetLineSeq?: number;
    /** Called when symbol lookup jumps to another file. */
    onOpenFile?: (path: string, line?: number | null) => void;
    /** Called when user opens a file or symbol definition in the side-by-side split pane. */
    onOpenSplit?: (path: string, line?: number | null) => void;
    /** Called after "Ask Agent" inserts selected snippet into the session composer. */
    onAfterAskAgent?: () => void;
    /** Reports unsaved edit state for tab indicators. */
    onDirtyChange?: (dirty: boolean) => void;
    /**
     * Keeps unsaved edits in memory under this key when the panel unmounts, for
     * hosts that navigation can tear down without asking.
     */
    draftKey?: string;
    /** Bumped by hosts that want the rendered preview back, e.g. reopening a delivered artifact. */
    previewRequestSeq?: number;
    /** Optional explicit initial display mode (e.g. standalone `/session/:id/file?mode=code`). */
    initialMode?: FileDisplayMode;
    /** Hides the "Open in new tab" button when already hosted inside the standalone file tab. */
    hideNewTabAction?: boolean;
    /** Renders HTML previews full-bleed with a minimal floating corner pill instead of full viewer chrome. */
    standaloneHtml?: boolean;
    /** Display path shown inside the standalone floating pill menu. */
    standaloneDisplayPath?: string;
    /** Switches from standalone HTML preview to source view. */
    onStandaloneViewSource?: () => void;
    /** Navigates from standalone HTML preview back to its session. */
    onStandaloneBackToSession?: () => void;
}

/** Unsaved edits of unmounted panels; `baseHash` lets the conflict check catch later disk changes. */
const fileDrafts = new Map<string, { content: string; baseHash: string | null }>();

type FileState =
    | { kind: 'loading' }
    | { kind: 'error'; message: string }
    | { kind: 'binary'; message?: string }
    | { kind: 'media'; preview: FilePreviewData }
    /** `bytes` is the file as read, for formats whose parts declare their own encodings. */
    | { kind: 'loaded'; content: string; byteLength: number; originalHash: string | null; bytes?: Uint8Array; truncation?: TextPreviewTruncation };

function decodeUtf8Bytes(bytes: Uint8Array): string {
    return new TextDecoder().decode(bytes);
}

function utf8ByteLength(str: string): number {
    return new TextEncoder().encode(str).byteLength;
}

function encodeStringToBase64(str: string): string {
    const encoder = new TextEncoder();
    const bytes = encoder.encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

const FILE_DOWNLOAD_LIMIT = 128 * 1024 * 1024;
/** The Agent's own cap on chunked reads, see RESOURCE_LIMIT in lmc-cli. It names the cap in the error. */
const HOST_LIMIT_ERROR = /文件过大|too large/i;
const hostReadLimit = (message: string) => Number(/(\d+)\s*MB/i.exec(message)?.[1] ?? 32) * 1024 * 1024;

/**
 * Reads a session file bounded strictly to `maxBytes`. Prefers chunked
 * `resource-file` reads so oversized files are rejected on the first chunk
 * (via exact server-reported `size`) without transferring megabytes over RPC,
 * falling back to single-shot `readFile` only when chunked reads are unavailable.
 */
async function readWholeFile(sessionId: string, filePath: string, maxBytes: number, isCancelled?: () => boolean): Promise<string[]> {
    const { readSessionFileChunks, SessionFileTooLargeError } = await import('@/utils/lmc/readSessionFileChunks');
    let chunkErr: Error | null = null;
    try {
        return await readSessionFileChunks(sessionId, filePath, maxBytes, isCancelled);
    } catch (error) {
        if (error instanceof SessionFileTooLargeError) throw new PreviewLimitError(maxBytes);
        if (error instanceof Error && HOST_LIMIT_ERROR.test(error.message)) {
            throw new PreviewLimitError(Math.min(maxBytes, hostReadLimit(error.message)));
        }
        if (error instanceof Error && isMissingFileError(error.message)) throw error;
        chunkErr = error instanceof Error ? error : new Error(t('files.failedToRead'));
    }
    const response = await sessionReadFile(sessionId, filePath);
    if (response.success && response.content !== undefined) {
        if (base64Bytes(response.content) > maxBytes) throw new PreviewLimitError(maxBytes);
        return [response.content];
    }
    if (response.error && HOST_LIMIT_ERROR.test(response.error)) {
        throw new PreviewLimitError(Math.min(maxBytes, hostReadLimit(response.error)));
    }
    throw new Error(response.error || chunkErr?.message || t('files.failedToRead'));
}

class PreviewLimitError extends Error {
    constructor(readonly limit: number) { super('Preview limit exceeded'); }
}

function joinBytes(parts: Uint8Array[]): Uint8Array {
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.byteLength; }
    return out;
}

const base64Bytes = (content: string) => content.length * 3 / 4 - (content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0);

type ReadFileContentResult =
    | { kind: 'ok'; content: string }
    | { kind: 'too_large' }
    | { kind: 'error' };

/** Read bounded text file content (up to `maxBytes`), distinguishing oversize from transport errors. */
async function readFileContentStatus(sessionId: string, filePath: string, maxBytes: number = resolveFilePreviewLimit('text')): Promise<ReadFileContentResult> {
    try {
        const chunks = await readWholeFile(sessionId, filePath, maxBytes);
        const bytes = joinBytes(chunks.map(decodeBase64ToBytes));
        if (bytes.byteLength > maxBytes) return { kind: 'too_large' };
        return { kind: 'ok', content: decodeUtf8Bytes(bytes) };
    } catch (error) {
        if (error instanceof PreviewLimitError) return { kind: 'too_large' };
        return { kind: 'error' };
    }
}

/** Read bounded text file content (up to `maxBytes`), returning null on failure or oversize. */
async function readFileContent(sessionId: string, filePath: string, maxBytes: number = resolveFilePreviewLimit('text')): Promise<string | null> {
    const res = await readFileContentStatus(sessionId, filePath, maxBytes);
    return res.kind === 'ok' ? res.content : null;
}

/** Compute SHA-256 hash of a UTF-8 string (matches server's crypto.createHash('sha256').update(str).digest('hex')) */
async function computeSHA256(content: string): Promise<string> {
    const data = new TextEncoder().encode(content);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export const FileViewPanel = React.memo(function FileViewPanel({
    sessionId,
    filePath,
    onHeaderRightSlotChange,
    targetLine,
    targetLineSeq,
    onOpenFile,
    onOpenSplit,
    onAfterAskAgent,
    onDirtyChange,
    draftKey,
    previewRequestSeq,
    initialMode,
    hideNewTabAction,
    standaloneHtml,
    standaloneDisplayPath,
    onStandaloneViewSource,
    onStandaloneBackToSession,
}: FileViewPanelProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const session = useSession(sessionId);
    const canWrite = rigCanWriteFiles(session?.metadata);
    const fileDiagnostics = useFileDiagnostics(sessionId, filePath);
    const [fileState, setFileState] = React.useState<FileState>({ kind: 'loading' });
    const [editContent, setEditContent] = React.useState('');
    const [isSaving, setIsSaving] = React.useState(false);
    const gitChange = useFileGitChange(sessionId, filePath, session?.metadata?.path, {
        enabled: rigCanUseShell(session?.metadata),
        revision: fileState.kind === 'loaded' ? fileState.originalHash : null,
    });

    const fileName = nameFromPath(filePath.replace(/\\/g, '/'));
    const language = getFileLanguage(filePath);
    const isMarkdown = language === 'markdown';
    const previewKind = Platform.OS === 'web' ? getFilePreviewKind(fileName) : null;
    // SVG is text: it reads like code and renders like a picture, so it gets both.
    const hasRichPreview = isMarkdown || previewKind === 'svg' || previewKind === 'html' || previewKind === 'csv' || previewKind === 'tsv' || previewKind === 'json' || isRichTextKind(previewKind);

    const defaultDisplayMode: FileDisplayMode = initialMode
        ? (initialMode === 'preview' && !hasRichPreview ? 'code' : initialMode)
        : (hasRichPreview && !targetLine ? 'preview' : 'code');
    const [displayMode, setDisplayMode] = React.useState<FileDisplayMode>(defaultDisplayMode);
    const [wordWrap, setWordWrap] = React.useState(false);
    const [reviewMode, setReviewMode] = React.useState(false);
    const [outlineOpen, setOutlineOpen] = React.useState(false);
    const [selection, setSelection] = React.useState<CodeSelectionInfo | null>(null);
    const [localJump, setLocalJump] = React.useState<{ line: number; seq: number } | null>(null);

    // Lightweight symbol definition / reference lookup drawer
    const [symbolLookup, setSymbolLookup] = React.useState<{
        symbol: string;
        loading: boolean;
        result: SymbolSearchResult | null;
    } | null>(null);
    const symbolSeqRef = React.useRef(0);
    const editorRef = React.useRef<CodeEditorHandle | null>(null);

    // External change detection
    const [externalChange, setExternalChange] = React.useState<string | null>(null);
    const [externalTooLarge, setExternalTooLarge] = React.useState(false);
    const [showConflictDiff, setShowConflictDiff] = React.useState(false);
    const [reloadSeq, setReloadSeq] = React.useState(0);

    const download = React.useCallback(async () => {
        try {
            const content = await readWholeFile(sessionId, filePath, FILE_DOWNLOAD_LIMIT);
            await deliverResourceFile({ name: fileName, content: content.join('') }, 'download');
            showToast(t('lmc.files.downloaded', { name: fileName }));
        } catch {
            showToast(t('lmc.files.downloadFailed', { name: fileName }), 'error');
        }
    }, [fileName, filePath, sessionId]);

    const hasChanges = fileState.kind === 'loaded' && editContent !== fileState.content;

    React.useEffect(() => {
        onDirtyChange?.(hasChanges);
    }, [hasChanges, onDirtyChange]);

    const draftRef = React.useRef<{ content: string; baseHash: string | null } | null>(null);
    draftRef.current = fileState.kind === 'loaded' && hasChanges
        ? { content: editContent, baseHash: fileState.originalHash }
        : null;

    React.useEffect(() => {
        if (!draftKey) return;
        return () => {
            if (draftRef.current) fileDrafts.set(draftKey, draftRef.current);
        };
    }, [draftKey]);

    const returnModeRef = React.useRef<FileDisplayMode>('code');
    const toggleDiff = React.useCallback(() => {
        setDisplayMode((previous) => {
            if (previous === 'diff') return returnModeRef.current;
            returnModeRef.current = previous;
            return 'diff';
        });
    }, []);
    // A commit or revert can remove the change while the diff is on screen.
    React.useEffect(() => {
        if (!gitChange && displayMode === 'diff') setDisplayMode(returnModeRef.current);
    }, [gitChange, displayMode]);

    React.useEffect(() => {
        if (previewRequestSeq && hasRichPreview) setDisplayMode((prev) => (prev === 'edit' ? 'edit' : 'preview'));
    }, [previewRequestSeq]);

    // When targetLine arrives from search / Quick Open / symbol jump, switch to code view
    React.useEffect(() => {
        if (targetLine && targetLine > 0) {
            setDisplayMode((prev) => (prev === 'edit' ? 'edit' : 'code'));
        }
    }, [targetLine, targetLineSeq]);

    const jumpToLineLocal = React.useCallback((line: number) => {
        setDisplayMode((prev) => (prev === 'edit' ? 'edit' : 'code'));
        setLocalJump((prev) => ({ line, seq: (prev?.seq ?? 0) + 1 }));
        editorRef.current?.scrollToLine(line);
    }, []);

    // Load file content
    React.useEffect(() => {
        let cancelled = false;
        let previewToRevoke: FilePreviewData | undefined;
        setFileState({ kind: 'loading' });
        setDisplayMode(defaultDisplayMode);
        setExternalChange(null);
        setExternalTooLarge(false);
        setShowConflictDiff(false);
        setSelection(null);
        setSymbolLookup(null);
        setReviewMode(false);

        // SVG counts as binary for other callers; here it is read as text so it can be viewed, edited and previewed.
        const isSvg = previewKind === 'svg';
        const isMedia = Boolean(previewKind && !isSvg && isBinaryPreviewKind(previewKind));
        if (!isMedia && !isSvg && isBinaryExtension(filePath)) {
            setFileState({ kind: 'binary' });
            return;
        }

        (async () => {
            try {
                if (isMedia && previewKind) {
                    const limit = resolveFilePreviewLimit(previewKind, FILE_PREVIEW_LIMIT);
                    let chunks: string[];
                    try {
                        chunks = await readWholeFile(sessionId, filePath, limit, () => cancelled);
                        if (chunks.reduce((total, chunk) => total + base64Bytes(chunk), 0) > limit) throw new PreviewLimitError(limit);
                    } catch (error) {
                        if (cancelled) return;
                        if (error instanceof PreviewLimitError && previewKind === 'psd') {
                            // Oversized PSD: fetch only the leading 2 MiB prefix so embedded JPEG thumbnails
                            // and dimensions render without loading multi-hundred-MiB binaries into RAM.
                            try {
                                const { readSessionFilePrefix } = await import('@/utils/lmc/readSessionFileChunks');
                                const prefix = await readSessionFilePrefix(sessionId, filePath, PSD_PREFIX_THUMBNAIL_BYTES, () => cancelled);
                                if (cancelled) return;
                                const prefixBytes = joinBytes(prefix.chunks.map(decodeBase64ToBytes));
                                const prefixBuffer = prefixBytes.buffer.slice(prefixBytes.byteOffset, prefixBytes.byteOffset + prefixBytes.byteLength) as ArrayBuffer;
                                const preview: FilePreviewData = {
                                    kind: 'psd',
                                    data: prefixBuffer,
                                    thumbnailOnly: true,
                                    fileSizeBytes: prefix.totalSize,
                                };
                                setFileState({ kind: 'media', preview });
                                return;
                            } catch {
                                // Fall through to standard file-too-large message.
                            }
                        }
                        setFileState(error instanceof PreviewLimitError
                            ? { kind: 'binary', message: t('lmc.savedFiles.previewTooLarge', { limit: formatPreviewLimit(error.limit) }) }
                            : { kind: 'error', message: formatSessionFileError(error instanceof Error ? error.message : undefined, fileName) });
                        return;
                    }
                    if (cancelled) return;
                    try {
                        const blob = new Blob(chunks.map((chunk) => decodeBase64ToBytes(chunk) as BlobPart));
                        const preview = await readFilePreview(blob, previewKind, fileName);
                        if (cancelled) {
                            revokeFilePreviewUrls(preview);
                        } else {
                            previewToRevoke = preview;
                            setFileState({ kind: 'media', preview });
                        }
                    } catch {
                        if (!cancelled) setFileState({ kind: 'binary', message: t('lmc.savedFiles.previewUnsupported') });
                    }
                    return;
                }

                const textLimit = resolveFilePreviewLimit(previewKind ?? 'text');
                let content: string[];
                try {
                    content = await readWholeFile(sessionId, filePath, textLimit, () => cancelled);
                    if (content.reduce((total, chunk) => total + base64Bytes(chunk), 0) > textLimit) {
                        throw new PreviewLimitError(textLimit);
                    }
                } catch (error) {
                    if (cancelled) return;
                    if (error instanceof PreviewLimitError && previewKind !== 'html' && (!previewKind || isPrefixPreviewableTextKind(previewKind))) {
                        try {
                            const { readSessionFilePrefix } = await import('@/utils/lmc/readSessionFileChunks');
                            const prefix = await readSessionFilePrefix(sessionId, filePath, TEXT_PREFIX_PREVIEW_BYTES, () => cancelled);
                            if (cancelled) return;
                            const prefixBytes = joinBytes(prefix.chunks.map(decodeBase64ToBytes));
                            const rawDecoded = decodeUtf8Bytes(prefixBytes);
                            if (looksBinary(prefixBytes, rawDecoded)) {
                                setFileState({ kind: 'binary' });
                                return;
                            }
                            const { text: truncatedText, truncation } = buildTruncatedTextPreview(
                                prefixBytes,
                                prefix.totalSize ?? prefixBytes.byteLength,
                            );
                            setDisplayMode('code');
                            setFileState({ kind: 'loaded', content: truncatedText, byteLength: truncation.totalBytes, originalHash: null, truncation });
                            setEditContent(truncatedText);
                            return;
                        } catch {
                            // Fall through to standard file-too-large message.
                        }
                    }
                    setFileState(error instanceof PreviewLimitError
                        ? { kind: 'binary', message: t('lmc.savedFiles.previewTooLarge', { limit: formatPreviewLimit(error.limit) }) }
                        : { kind: 'error', message: formatSessionFileError(error instanceof Error ? error.message : undefined, fileName) });
                    return;
                }
                if (cancelled) return;

                let rawBytes: Uint8Array;
                let decodedContent: string;
                try {
                    rawBytes = joinBytes(content.map(decodeBase64ToBytes));
                    decodedContent = decodeUtf8Bytes(rawBytes);
                } catch {
                    setFileState({ kind: 'binary' });
                    return;
                }

                if (looksBinary(rawBytes, decodedContent)) {
                    setFileState({ kind: 'binary' });
                    return;
                }

                const hash = await computeSHA256(decodedContent);
                if (cancelled) return;
                const draft = draftKey ? fileDrafts.get(draftKey) : undefined;
                if (draftKey && draft && rawBytes.byteLength <= LARGE_FILE_RICH_FEATURES_MAX_BYTES) {
                    fileDrafts.delete(draftKey);
                    setFileState({ kind: 'loaded', content: decodedContent, byteLength: rawBytes.byteLength, originalHash: draft.baseHash });
                    setEditContent(draft.content);
                    setDisplayMode('edit');
                    return;
                }
                if (rawBytes.byteLength > LARGE_FILE_RICH_FEATURES_MAX_BYTES && isMarkdown) {
                    setDisplayMode('code');
                }
                setFileState({ kind: 'loaded', content: decodedContent, byteLength: rawBytes.byteLength, originalHash: hash, bytes: isRichTextKind(previewKind) ? rawBytes : undefined });
                setEditContent(decodedContent);
            } catch {
                if (!cancelled) {
                    setFileState({ kind: 'error', message: t('files.failedToRead') });
                }
            }
        })();

        return () => {
            cancelled = true;
            if (previewToRevoke) revokeFilePreviewUrls(previewToRevoke);
        };
    }, [sessionId, filePath, fileName, previewKind, hasRichPreview, reloadSeq]);

    // Poll for external changes every 5s (skipped for large or truncated read-only previews to avoid OOM/stalls).
    React.useEffect(() => {
        if (fileState.kind !== 'loaded' || !fileState.originalHash || fileState.truncation) return;
        if (fileState.byteLength > LARGE_FILE_RICH_FEATURES_MAX_BYTES) return;
        const originalHash = fileState.originalHash;
        const textLimit = resolveFilePreviewLimit(previewKind ?? 'text');

        const interval = setInterval(async () => {
            const res = await readFileContentStatus(sessionId, filePath, textLimit);
            if (res.kind === 'too_large') {
                if (draftRef.current) {
                    setExternalChange(null);
                    setShowConflictDiff(false);
                    setExternalTooLarge(true);
                } else {
                    setExternalChange(null);
                    setExternalTooLarge(false);
                    setShowConflictDiff(false);
                    setReloadSeq((v) => v + 1);
                }
                return;
            }
            if (res.kind !== 'ok') return;
            const currentHash = await computeSHA256(res.content);
            if (currentHash !== originalHash) {
                setExternalTooLarge(false);
                setExternalChange(res.content);
            }
        }, 5000);

        return () => clearInterval(interval);
    }, [sessionId, filePath, fileState, previewKind]);

    // Cmd/Ctrl+Shift+O toggles Symbol Outline on Web
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined' || fileState.kind !== 'loaded') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'o') {
                event.preventDefault();
                setOutlineOpen((v) => !v);
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [fileState.kind]);

    const editByteLength = React.useMemo(
        () => (fileState.kind === 'loaded' && (fileState.truncation || fileState.byteLength > LARGE_FILE_RICH_FEATURES_MAX_BYTES)
            ? fileState.byteLength
            : utf8ByteLength(editContent)),
        [fileState.kind, fileState.kind === 'loaded' ? fileState.truncation : null, fileState.kind === 'loaded' ? fileState.byteLength : 0, editContent],
    );

    const symbols = React.useMemo(
        () => (fileState.kind === 'loaded' && !fileState.truncation && fileState.byteLength <= LARGE_FILE_RICH_FEATURES_MAX_BYTES && editByteLength <= LARGE_FILE_RICH_FEATURES_MAX_BYTES
            ? extractFileSymbols(editContent, language)
            : []),
        [fileState.kind, fileState.kind === 'loaded' ? fileState.truncation : null, fileState.kind === 'loaded' ? fileState.byteLength : 0, editByteLength, editContent, language],
    );

    const handleReload = React.useCallback(() => {
        if (!externalChange) return;
        const reloaded = externalChange;
        const reloadedBytes = utf8ByteLength(reloaded);
        const textLimit = resolveFilePreviewLimit(previewKind ?? 'text');
        setExternalChange(null);
        setExternalTooLarge(false);
        setShowConflictDiff(false);
        if (reloadedBytes > textLimit) {
            setReloadSeq((v) => v + 1);
            return;
        }
        (async () => {
            const hash = await computeSHA256(reloaded);
            if (reloadedBytes > LARGE_FILE_RICH_FEATURES_MAX_BYTES) {
                setDisplayMode('code');
            }
            setFileState({ kind: 'loaded', content: reloaded, byteLength: reloadedBytes, originalHash: hash });
            setEditContent(reloaded);
        })();
    }, [externalChange, previewKind]);

    const handleForceReloadFromDisk = React.useCallback(() => {
        setExternalChange(null);
        setExternalTooLarge(false);
        setShowConflictDiff(false);
        setReloadSeq((v) => v + 1);
    }, []);

    const handleDismissWarning = React.useCallback(() => {
        setExternalChange(null);
        setExternalTooLarge(false);
    }, []);

    const handleShowDiff = React.useCallback(() => {
        setShowConflictDiff(true);
    }, []);

    const handleSave = React.useCallback(async () => {
        if (!canWrite || fileState.kind !== 'loaded' || fileState.truncation || fileState.byteLength > LARGE_FILE_RICH_FEATURES_MAX_BYTES || editByteLength > LARGE_FILE_RICH_FEATURES_MAX_BYTES || !hasChanges) return;
        setIsSaving(true);

        try {
            const base64 = encodeStringToBase64(editContent);
            const response = await sessionWriteFile(
                sessionId,
                filePath,
                base64,
                fileState.originalHash,
            );

            if (!response.success) {
                if (response.error?.includes('hash') || response.error?.includes('mismatch')) {
                    const serverRes = await readFileContentStatus(sessionId, filePath, resolveFilePreviewLimit(previewKind ?? 'text'));
                    if (serverRes.kind === 'too_large') {
                        setExternalChange(null);
                        setShowConflictDiff(false);
                        setExternalTooLarge(true);
                        Modal.alert(t('files.fileConflict'), t('files.fileConflictDescription'));
                    } else if (serverRes.kind === 'ok') {
                        setExternalTooLarge(false);
                        setExternalChange(serverRes.content);
                        setShowConflictDiff(true);
                    } else {
                        Modal.alert(t('files.fileConflict'), t('files.fileConflictDescription'));
                    }
                } else {
                    Modal.alert(t('common.error'), response.error || t('files.failedToSave'));
                }
                return;
            }

            setFileState({
                kind: 'loaded',
                content: editContent,
                byteLength: utf8ByteLength(editContent),
                originalHash: response.hash ?? null,
            });
            setExternalChange(null);
            setExternalTooLarge(false);
            setShowConflictDiff(false);
            showToast(t('files.saveFile'));
        } finally {
            setIsSaving(false);
        }
    }, [sessionId, filePath, editContent, editByteLength, fileState, hasChanges, canWrite, previewKind]);

    const handleForceSave = React.useCallback(async () => {
        if (!canWrite || fileState.kind !== 'loaded' || fileState.truncation || fileState.byteLength > LARGE_FILE_RICH_FEATURES_MAX_BYTES || editByteLength > LARGE_FILE_RICH_FEATURES_MAX_BYTES) return;
        setIsSaving(true);

        try {
            const serverRes = await readFileContentStatus(sessionId, filePath, resolveFilePreviewLimit(previewKind ?? 'text'));
            if (serverRes.kind === 'too_large') {
                setExternalChange(null);
                setShowConflictDiff(false);
                setExternalTooLarge(true);
                Modal.alert(t('files.fileConflict'), t('files.fileConflictDescription'));
                return;
            }
            const currentHash = serverRes.kind === 'ok' ? await computeSHA256(serverRes.content) : undefined;

            const base64 = encodeStringToBase64(editContent);
            const response = await sessionWriteFile(sessionId, filePath, base64, currentHash);

            if (!response.success) {
                Modal.alert(t('common.error'), response.error || t('files.failedToSave'));
                return;
            }

            setFileState({
                kind: 'loaded',
                content: editContent,
                byteLength: utf8ByteLength(editContent),
                originalHash: response.hash ?? null,
            });
            setExternalChange(null);
            setExternalTooLarge(false);
            setShowConflictDiff(false);
        } finally {
            setIsSaving(false);
        }
    }, [sessionId, filePath, editContent, editByteLength, fileState, canWrite, previewKind]);

    const handleLookupSymbol = React.useCallback((symbol: string) => {
        const clean = symbol.trim();
        if (!clean) return;
        const seq = ++symbolSeqRef.current;
        setSymbolLookup({ symbol: clean, loading: true, result: null });
        void searchCodeSymbol(sessionId, clean, filePath).then((res) => {
            if (seq !== symbolSeqRef.current) return;
            setSymbolLookup({ symbol: clean, loading: false, result: res });
        });
    }, [sessionId, filePath]);

    const handleSymbolNavigate = React.useCallback((targetPath: string, line: number) => {
        if (normalizeReaderPath(targetPath) === normalizeReaderPath(filePath)) {
            jumpToLineLocal(line);
            return;
        }
        onOpenFile?.(targetPath, line);
    }, [filePath, jumpToLineLocal, onOpenFile]);

    const handleAskSymbol = React.useCallback((symbol: string, preview: SymbolDefinitionPreview | null) => {
        const ref = preview
            ? buildCodeReference(preview.path, preview.startLine, preview.endLine)
            : buildCodeReference(filePath, 1);
        const snippetBlock = preview?.snippet
            ? `\n\`\`\`\n${preview.snippet}\n\`\`\`\n`
            : '\n';
        const prompt = `${t('codeReader.askSymbolPrompt', { symbol })}\n${ref}${snippetBlock}`;
        useWorkspaceBus.getState().insertIntoComposer(sessionId, prompt);
        showToast(t('codeReader.sentToComposerExplain'));
        onAfterAskAgent?.();
    }, [filePath, onAfterAskAgent, sessionId]);

    const handleSelectionQuote = React.useCallback((mode: 'quote' | 'explain') => {
        if (!selection) return;
        if (mode === 'quote') {
            const ref = buildCodeReference(filePath, selection.startLine, selection.endLine);
            useWorkspaceBus.getState().addComposerQuote(sessionId, {
                quote: selection.text,
                sourceLabel: ref,
                language: language ?? undefined,
            });
            showToast(t('codeReader.quotedToComposer'));
            return;
        }
        const prompt = buildAskAgentPrompt(
            filePath,
            selection.startLine,
            selection.endLine,
            selection.text,
            mode,
            language,
            t('codeReader.explainPromptPrefix'),
        );
        useWorkspaceBus.getState().insertIntoComposer(sessionId, prompt);
        showToast(t('codeReader.sentToComposerExplain'));
        onAfterAskAgent?.();
    }, [selection, filePath, language, sessionId, onAfterAskAgent]);

    const handleCopySelectionRef = React.useCallback(() => {
        if (!selection) return;
        const ref = buildCodeReference(filePath, selection.startLine, selection.endLine);
        void Clipboard.setStringAsync(ref);
        showToast(t('codeReader.copiedRef', { ref }));
    }, [selection, filePath]);

    // Publish controls to hosting dialog
    const isLoaded = fileState.kind === 'loaded';
    const isTruncatedPreview = fileState.kind === 'loaded' && Boolean(fileState.truncation);
    const isLargeReadOnlyText = isLoaded && (isTruncatedPreview || fileState.byteLength > LARGE_FILE_RICH_FEATURES_MAX_BYTES);
    const effectiveCanWrite = canWrite && !isLargeReadOnlyText && editByteLength <= LARGE_FILE_RICH_FEATURES_MAX_BYTES;
    const effectiveHasRichPreview = hasRichPreview && !isTruncatedPreview && (!isMarkdown || (!isLargeReadOnlyText && editByteLength <= LARGE_FILE_RICH_FEATURES_MAX_BYTES));
    const showDownload = fileState.kind === 'media' || isTruncatedPreview || (isLoaded && (['svg', 'html', 'csv', 'tsv'].includes(previewKind ?? '') || isRichTextKind(previewKind)));
    const isCodeView = displayMode === 'code' || displayMode === 'edit';
    const isZh = getCurrentLanguage().toLowerCase().startsWith('zh');
    const showExternalPreviewActions = Platform.OS === 'web' && !isTruncatedPreview && (isLoaded || fileState.kind === 'media') && (previewKind === 'html' || effectiveHasRichPreview);
    const previewLinkMode: 'preview' | 'code' = displayMode === 'code' || displayMode === 'edit' ? 'code' : 'preview';

    const handleOpenInNewTab = React.useCallback(() => {
        openSessionFileInNewTab(sessionId, filePath, { mode: previewLinkMode });
    }, [sessionId, filePath, previewLinkMode]);

    const handleCopyPreviewLink = React.useCallback(() => {
        void copySessionFilePreviewLink(sessionId, filePath, { mode: previewLinkMode }).then((ok) => {
            if (ok) {
                showToast(isZh ? '已复制预览链接' : 'Preview link copied');
            }
        });
    }, [sessionId, filePath, previewLinkMode, isZh]);

    React.useEffect(() => {
        if (!onHeaderRightSlotChange) return;
        onHeaderRightSlotChange(
            <FileHeaderRight
                isLoaded={isLoaded}
                displayMode={displayMode}
                hasRichPreview={effectiveHasRichPreview}
                previewLabel={previewKind === 'html' ? t('lmc.resources.preview') : t('lmc.savedFiles.tabPreview')}
                outlineInPreview={previewKind !== 'svg'}
                onDisplayModeChange={setDisplayMode}
                onToggleDiff={gitChange && !isTruncatedPreview ? toggleDiff : undefined}
                hasChanges={hasChanges}
                isSaving={isSaving}
                onSave={handleSave}
                canWrite={effectiveCanWrite}
                onDownload={showDownload ? download : undefined}
                onOpenNewTab={showExternalPreviewActions && !hideNewTabAction && canOpenSessionFileExternally() ? handleOpenInNewTab : undefined}
                onCopyPreviewLink={showExternalPreviewActions ? handleCopyPreviewLink : undefined}
                outlineOpen={outlineOpen}
                symbolCount={symbols.length}
                onToggleOutline={() => setOutlineOpen((v) => !v)}
                wordWrap={wordWrap}
                onToggleWordWrap={() => setWordWrap((v) => !v)}
                onOpenSearch={isCodeView && !isTruncatedPreview && Platform.OS === 'web' ? () => editorRef.current?.openSearch() : undefined}
                onOpenGotoLine={isCodeView && !isTruncatedPreview && Platform.OS === 'web' ? () => editorRef.current?.openGotoLine() : undefined}
            />,
        );
        return () => onHeaderRightSlotChange(null);
    }, [
        isLoaded,
        isTruncatedPreview,
        displayMode,
        effectiveHasRichPreview,
        hasChanges,
        isSaving,
        handleSave,
        onHeaderRightSlotChange,
        effectiveCanWrite,
        showDownload,
        download,
        showExternalPreviewActions,
        hideNewTabAction,
        handleOpenInNewTab,
        handleCopyPreviewLink,
        outlineOpen,
        symbols.length,
        wordWrap,
        isCodeView,
        Boolean(gitChange),
        toggleDiff,
    ]);

    const reviewCopy = getV280CopyB(getCurrentLanguage()).review;

    const effectiveTargetLine = localJump ? localJump.line : targetLine;
    const effectiveTargetSeq = localJump ? localJump.seq + 100000 : targetLineSeq;

    return (
        <View style={styles.outer}>
            {/* External change warning bar (suppressed in standalone HTML mode; surfaced inside the floating pill instead) */}
            {(externalChange || externalTooLarge) && !showConflictDiff && !(standaloneHtml && displayMode === 'preview' && previewKind === 'html') && (
                <View testID="external-change-banner" style={[styles.warningBar, { backgroundColor: theme.colors.warning + '18', borderBottomColor: theme.colors.divider }]}>
                    <Ionicons name="alert-circle" size={16} color={theme.colors.warning} />
                    <Text style={[styles.warningText, { color: theme.colors.text }]}>
                        {externalTooLarge
                            ? (isZh ? '磁盘文件已变更且超过大文件预览阈值，已保留本地草稿' : 'Disk file changed and exceeds full preview limit; local draft kept')
                            : t('files.fileConflict')}
                    </Text>
                    <View style={{ flex: 1 }} />
                    {externalChange && (
                        <Pressable onPress={handleShowDiff} style={[styles.warningAction, { borderColor: theme.colors.divider }]}>
                            <Text style={[styles.warningActionText, { color: theme.colors.textLink }]}>Diff</Text>
                        </Pressable>
                    )}
                    <Pressable testID="external-change-reload" onPress={externalTooLarge ? handleForceReloadFromDisk : handleReload} style={[styles.warningAction, { borderColor: theme.colors.divider }]}>
                        <Text style={[styles.warningActionText, { color: theme.colors.textLink }]}>{t('files.reload')}</Text>
                    </Pressable>
                    <Pressable style={iconActionFrame} onPress={handleDismissWarning} hitSlop={8}>
                        <Ionicons name="close" size={16} color={theme.colors.textSecondary} />
                    </Pressable>
                </View>
            )}

            {/* Conflict diff view */}
            {showConflictDiff && externalChange && fileState.kind === 'loaded' ? (
                <View style={{ flex: 1 }}>
                    <View style={[styles.conflictHeader, { backgroundColor: theme.colors.surfaceHigh, borderBottomColor: theme.colors.divider }]}>
                        <Text style={[styles.conflictTitle, { color: theme.colors.text }]}>
                            {t('files.fileConflictDescription')}
                        </Text>
                        <View style={{ flex: 1 }} />
                        {effectiveCanWrite && (
                            <Pressable
                                onPress={handleForceSave}
                                disabled={isSaving}
                                style={({ pressed }) => [styles.actionButton, { backgroundColor: theme.colors.textDestructive, opacity: isSaving ? 0.6 : pressed ? 0.8 : 1 }]}
                            >
                                <Text style={styles.actionButtonText}>{isSaving ? '...' : t('files.overwrite')}</Text>
                            </Pressable>
                        )}
                        <Pressable
                            onPress={handleReload}
                            style={({ pressed }) => [styles.actionButton, { backgroundColor: theme.colors.textLink, opacity: pressed ? 0.8 : 1 }]}
                        >
                            <Text style={styles.actionButtonText}>{t('files.reload')}</Text>
                        </Pressable>
                        <Pressable onPress={() => setShowConflictDiff(false)} hitSlop={8} style={{ ...iconActionFrame, padding: 4 }}>
                            <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>
                    <ScrollView
                        style={{ flex: 1 }}
                        contentContainerStyle={{ paddingHorizontal: 16, width: '100%' }}
                    >
                        <DiffChunk
                            fileName={filePath}
                            oldText={editContent}
                            newText={externalChange}
                            collapseAfter={600}
                        />
                    </ScrollView>
                </View>
            ) : fileState.kind === 'loading' ? (
                <View style={styles.centered}>
                    <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                </View>
            ) : fileState.kind === 'error' ? (
                <View style={styles.centered}>
                    <Ionicons name="alert-circle-outline" size={32} color={theme.colors.textDestructive} />
                    <Text style={{ color: theme.colors.textSecondary, marginTop: 8, paddingHorizontal: 20, maxWidth: 520, textAlign: 'center', ...Typography.default() }}>
                        {fileState.message}
                    </Text>
                </View>
            ) : fileState.kind === 'media' ? (
                <RichFilePreview key={filePath} file={fileState.preview} name={fileName} fill />
            ) : fileState.kind === 'binary' ? (
                <View style={styles.centered}>
                    <Ionicons name="document-outline" size={32} color={theme.colors.textSecondary} />
                    <Text style={{ color: theme.colors.textSecondary, marginTop: 8, paddingHorizontal: 20, maxWidth: 520, textAlign: 'center', ...Typography.default() }}>
                        {fileState.message || t('files.cannotDisplayBinary')}
                    </Text>
                    <Pressable
                        accessibilityRole="button"
                        onPress={download}
                        style={({ pressed }) => ({
                            marginTop: 16,
                            paddingVertical: 8,
                            paddingHorizontal: 16,
                            borderRadius: 999,
                            backgroundColor: theme.colors.text,
                            opacity: pressed ? 0.8 : 1,
                        })}
                    >
                        <Text style={{ color: theme.colors.surface, fontSize: 13, ...Typography.default('semiBold') }}>
                            {t('lmc.files.download')}
                        </Text>
                    </Pressable>
                </View>
            ) : fileState.kind === 'loaded' && fileState.truncation ? (
                <CodeTextPreview key={filePath} text={fileState.content} name={fileName} fill truncation={fileState.truncation} />
            ) : displayMode === 'diff' && gitChange ? (
                <FileDiffPane sessionId={sessionId} change={gitChange} />
            ) : displayMode === 'blame' ? (
                <GitBlameView sessionId={sessionId} filePath={filePath} onJumpToLine={jumpToLineLocal} />
            ) : displayMode === 'history' ? (
                <GitHistoryView sessionId={sessionId} filePath={filePath} />
            ) : isMarkdown && displayMode === 'preview' && !isLargeReadOnlyText && editByteLength <= LARGE_FILE_RICH_FEATURES_MAX_BYTES ? (
                <View style={{ flex: 1, minHeight: 0 }}>
                    <View style={styles.reviewToggleRow}>
                        <Pressable
                            testID="markdown-review-toggle"
                            accessibilityRole="button"
                            accessibilityState={{ selected: reviewMode }}
                            onPress={() => setReviewMode((value) => !value)}
                            style={[styles.toolPillBtn, reviewMode && { backgroundColor: `${colors.brand}1F` }]}
                        >
                            <Ionicons
                                name={reviewMode ? 'book-outline' : 'chatbox-ellipses-outline'}
                                size={14}
                                color={reviewMode ? colors.brandInk : theme.colors.textSecondary}
                            />
                            <Text style={[styles.toolPillText, { color: reviewMode ? colors.brandInk : theme.colors.textSecondary }]}>
                                {reviewMode ? reviewCopy.done : reviewCopy.annotate}
                            </Text>
                        </Pressable>
                    </View>
                    <View style={styles.bodySplit}>
                        {reviewMode ? (
                            <MarkdownReviewView
                                sessionId={sessionId}
                                filePath={filePath}
                                source={editContent}
                                onAfterSend={onAfterAskAgent}
                            />
                        ) : (
                            <ScrollView
                                style={{ flex: 1 }}
                                contentContainerStyle={{ padding: 20, maxWidth: Math.max(layout.maxWidth, 960), alignSelf: 'center', width: '100%' }}
                            >
                                <MarkdownView markdown={editContent} sessionId={sessionId} presentation="prose" inferOptions={false} />
                            </ScrollView>
                        )}
                        {outlineOpen && (
                            <CodeOutlinePanel
                                symbols={symbols}
                                onSelectLine={jumpToLineLocal}
                                onClose={() => setOutlineOpen(false)}
                            />
                        )}
                    </View>
                </View>
            ) : displayMode === 'preview' && previewKind === 'svg' ? (
                <SvgTextPreview text={editContent} name={fileName} />
            ) : displayMode === 'preview' && previewKind === 'html' ? (
                <WorkspaceHtmlPreview
                    sessionId={sessionId}
                    filePath={filePath}
                    sessionRoot={session?.metadata?.path}
                    text={editContent}
                    name={fileName}
                    reloadSeq={reloadSeq}
                    hideNewTabAction={hideNewTabAction}
                    standalone={Boolean(standaloneHtml)}
                    standaloneDisplayPath={standaloneDisplayPath}
                    hasExternalChange={Boolean(externalChange || externalTooLarge)}
                    onReload={handleForceReloadFromDisk}
                    onOpenNewTab={handleOpenInNewTab}
                    onCopyPreviewLink={handleCopyPreviewLink}
                    onViewSource={onStandaloneViewSource}
                    onBackToSession={onStandaloneBackToSession}
                />
            ) : displayMode === 'preview' && (previewKind === 'csv' || previewKind === 'tsv' || previewKind === 'json' || isRichTextKind(previewKind)) ? (
                <SessionTextPreview kind={previewKind} text={editContent} name={fileName} bytes={hasChanges ? undefined : fileState.bytes} />
            ) : (
                <View style={{ flex: 1, minHeight: 0 }}>
                    <View style={styles.bodySplit}>
                        <View style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative' }}>
                            <EditorView
                                editorRef={editorRef}
                                value={editContent}
                                onChange={setEditContent}
                                language={language}
                                readOnly={!canWrite || isLargeReadOnlyText || displayMode !== 'edit'}
                                wordWrap={wordWrap}
                                targetLine={effectiveTargetLine}
                                targetLineSeq={effectiveTargetSeq}
                                diagnostics={fileDiagnostics}
                                onSelectionChange={setSelection}
                                onSymbolClick={handleLookupSymbol}
                                onSave={handleSave}
                            />

                            {/* Floating selection toolbar: Ask Agent / Quote / Copy ref / Lookup symbol */}
                            {selection && (
                                <View
                                    style={[
                                        styles.selectionBar,
                                        { backgroundColor: theme.colors.surface },
                                        lmcSurfaceBorder(theme),
                                        lmcElevation(theme, 2),
                                    ]}
                                >
                                    <Text style={[styles.selectionRange, { color: theme.colors.textSecondary }]}>
                                        {selection.endLine > selection.startLine
                                            ? `L${selection.startLine}–${selection.endLine}`
                                            : `L${selection.startLine}`}
                                    </Text>
                                    <Pressable
                                        accessibilityRole="button"
                                        onPress={() => handleSelectionQuote('explain')}
                                        style={[styles.selBtn, { backgroundColor: `${colors.brand}1F` }]}
                                    >
                                        <Ionicons name="sparkles-outline" size={13} color={colors.brandInk} />
                                        <Text style={[styles.selBtnText, { color: colors.brandInk }]}>
                                            {t('codeReader.askAgent')}
                                        </Text>
                                    </Pressable>
                                    <Pressable
                                        accessibilityRole="button"
                                        onPress={() => handleSelectionQuote('quote')}
                                        style={[styles.selBtn, { backgroundColor: theme.colors.surfaceHigh }]}
                                    >
                                        <Ionicons name="chatbubble-ellipses-outline" size={13} color={theme.colors.text} />
                                        <Text style={[styles.selBtnText, { color: theme.colors.text }]}>
                                            {t('codeReader.quoteToComposer')}
                                        </Text>
                                    </Pressable>
                                    <Pressable
                                        accessibilityRole="button"
                                        onPress={handleCopySelectionRef}
                                        style={[styles.selBtn, { backgroundColor: theme.colors.surfaceHigh }]}
                                    >
                                        <Ionicons name="link-outline" size={13} color={theme.colors.text} />
                                        <Text style={[styles.selBtnText, { color: theme.colors.text }]}>
                                            {t('codeReader.copyRef')}
                                        </Text>
                                    </Pressable>
                                    {selection.identifier && (
                                        <Pressable
                                            accessibilityRole="button"
                                            onPress={() => handleLookupSymbol(selection.identifier!)}
                                            style={[styles.selBtn, { backgroundColor: theme.colors.surfaceHigh }]}
                                        >
                                            <Ionicons name="git-branch-outline" size={13} color={theme.colors.text} />
                                            <Text style={[styles.selBtnText, { color: theme.colors.text }]}>
                                                {t('codeReader.findSymbol')}
                                            </Text>
                                        </Pressable>
                                    )}
                                </View>
                            )}
                        </View>

                        {outlineOpen && (
                            <CodeOutlinePanel
                                symbols={symbols}
                                onSelectLine={jumpToLineLocal}
                                onClose={() => setOutlineOpen(false)}
                            />
                        )}
                    </View>

                    {symbolLookup && (
                        <SymbolLookupPanel
                            sessionId={sessionId}
                            symbol={symbolLookup.symbol}
                            loading={symbolLookup.loading}
                            result={symbolLookup.result}
                            onNavigate={handleSymbolNavigate}
                            onOpenSplit={onOpenSplit ? (p, line) => onOpenSplit(p, line) : undefined}
                            onAskAgent={handleAskSymbol}
                            onClose={() => setSymbolLookup(null)}
                        />
                    )}
                </View>
            )}
        </View>
    );
});

function SessionTextPreview({ kind, text, name, bytes }: { kind: 'csv' | 'tsv' | 'json' | RichTextKind; text: string; name: string; bytes?: Uint8Array }) {
    const file = React.useMemo<FilePreviewData>(() => {
        if (kind === 'json') {
            const lines = /\.jsonl$/i.test(name);
            const parsed = parseJsonPreview(text, lines);
            return { kind: 'json', text, value: parsed.value, valid: parsed.valid, lines };
        }
        if (isRichTextKind(kind)) {
            // Subtitles and calendars are often saved in a legacy code page; the editor only knows UTF-8.
            return { kind, text: bytes && text.includes('\uFFFD') ? decodeTextBytes(bytes) : text, bytes: kind === 'eml' ? bytes : undefined };
        }
        return { kind, text };
    }, [kind, text, name, bytes]);
    return <RichFilePreview file={file} name={name} fill />;
}

/**
 * Bundles project-local relative CSS, JS, ES modules, images, and fonts for a
 * workspace HTML file before handing it to `RichFilePreview`'s opaque-origin
 * sandboxed iframe. Shows compact Copy-Link and Open-in-New-Tab actions in the
 * HTML toolbar and revokes any created module `blob:` URLs cleanly.
 */
function WorkspaceHtmlPreview({
    sessionId,
    filePath,
    sessionRoot,
    text,
    name,
    reloadSeq,
    hideNewTabAction,
    standalone,
    standaloneDisplayPath,
    hasExternalChange,
    onReload,
    onOpenNewTab,
    onCopyPreviewLink,
    onViewSource,
    onBackToSession,
}: {
    sessionId: string;
    filePath: string;
    sessionRoot?: string | null;
    text: string;
    name: string;
    reloadSeq: number;
    hideNewTabAction?: boolean;
    standalone?: boolean;
    standaloneDisplayPath?: string;
    hasExternalChange?: boolean;
    onReload?: () => void;
    onOpenNewTab: () => void;
    onCopyPreviewLink: () => void;
    onViewSource?: () => void;
    onBackToSession?: () => void;
}) {
    const { theme } = useUnistyles();
    const zh = getCurrentLanguage().toLowerCase().startsWith('zh');
    const inTauri = isTauri();
    const [bundled, setBundled] = React.useState<WorkspaceHtmlBundleResult | null>(null);
    const [resolving, setResolving] = React.useState(false);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof DOMParser === 'undefined') {
            setBundled({ html: text, blobUrls: [], stats: { inlinedFiles: 0, missingLocalRefs: [], skippedLocalRefs: [], externalRefs: [] } });
            return;
        }
        const controller = new AbortController();
        let owned: WorkspaceHtmlBundleResult | null = null;
        setResolving(true);

        const readFileBytes = async (targetPath: string): Promise<Uint8Array | null> => {
            if (controller.signal.aborted) return null;
            try {
                const chunks = await readWholeFile(sessionId, targetPath, MAX_WORKSPACE_HTML_ASSET_BYTES, () => controller.signal.aborted);
                if (controller.signal.aborted) return null;
                return joinBytes(chunks.map(decodeBase64ToBytes));
            } catch {
                return null;
            }
        };

        void bundleWorkspaceHtml({
            html: text,
            htmlPath: filePath,
            sessionRoot,
            readFileBytes,
            signal: controller.signal,
        }).then((result) => {
            if (controller.signal.aborted) {
                revokeWorkspaceHtmlBundle(result);
                return;
            }
            owned = result;
            setBundled(result);
            setResolving(false);
        }).catch(() => {
            if (!controller.signal.aborted) {
                setBundled({ html: text, blobUrls: [], stats: { inlinedFiles: 0, missingLocalRefs: [], skippedLocalRefs: [], externalRefs: [] } });
                setResolving(false);
            }
        });

        return () => {
            controller.abort();
            if (owned) revokeWorkspaceHtmlBundle(owned);
        };
    }, [sessionId, filePath, sessionRoot, text, reloadSeq]);

    const file = React.useMemo<FilePreviewData>(
        () => ({ kind: 'html', text: bundled?.html ?? text }),
        [bundled?.html, text],
    );

    const canExportHtml = canExportStandaloneHtml();
    const exportReady = canExportHtml && !resolving && bundled !== null;
    const handleExportSingleHtml = React.useCallback(() => {
        if (!bundled || !canExportHtml) return;
        const ok = downloadStandaloneHtmlFile(bundled.html, name);
        if (ok) {
            const exportedName = buildStandaloneHtmlFileName(name);
            showToast(zh ? `已导出单文件 HTML：${exportedName}` : `Exported ${exportedName}`);
        } else {
            showToast(zh ? '导出单文件 HTML 失败' : 'Failed to export single-file HTML', 'error');
        }
    }, [bundled, canExportHtml, name, zh]);

    const htmlNotice = React.useMemo(() => {
        if (resolving && !bundled) {
            return zh ? '正在加载同项目本地样式、脚本与图片资源…' : 'Loading local stylesheets, scripts, and images…';
        }
        if (!bundled) return null;
        const { missingLocalRefs, skippedLocalRefs, externalRefs } = bundled.stats;
        const parts: string[] = [];
        if (missingLocalRefs.length > 0) {
            parts.push(zh
                ? `有 ${missingLocalRefs.length} 个本地引用未找到`
                : `${missingLocalRefs.length} local asset reference(s) not found`);
        }
        if (skippedLocalRefs.length > 0) {
            parts.push(zh
                ? `有 ${skippedLocalRefs.length} 个本地资源超出预览配额已跳过`
                : `${skippedLocalRefs.length} local asset(s) skipped due to preview limits`);
        }
        if (externalRefs.length > 0) {
            parts.push(zh
                ? `安全沙箱已拦截 ${externalRefs.length} 个远程 CDN 资源请求`
                : `Sandbox blocked ${externalRefs.length} remote CDN request(s)`);
        }
        return parts.length > 0 ? parts.join(zh ? '；' : '; ') : null;
    }, [bundled, resolving, zh]);

    const btnStyle: React.CSSProperties = {
        minHeight: 28,
        padding: '3px 10px',
        borderRadius: 8,
        border: `1px solid ${theme.colors.divider}`,
        background: theme.colors.surface,
        color: theme.colors.textSecondary,
        cursor: 'pointer',
        fontSize: 12,
        fontFamily: 'inherit',
        whiteSpace: 'nowrap',
    };

    const standaloneHtmlControls = React.useMemo<StandaloneHtmlControls | undefined>(() => {
        if (!standalone) return undefined;
        return {
            displayPath: standaloneDisplayPath,
            hasExternalChange,
            exportDisabled: !exportReady,
            onReload,
            onCopyLink: onCopyPreviewLink,
            onExportSingleHtml: canExportHtml ? handleExportSingleHtml : undefined,
            onViewSource,
            onBackToSession,
            onHidePill: () => {
                showToast(zh ? '浮标已隐藏，刷新页面可恢复' : 'Floating controls hidden; reload page to restore');
            },
        };
    }, [
        standalone,
        standaloneDisplayPath,
        hasExternalChange,
        exportReady,
        onReload,
        onCopyPreviewLink,
        handleExportSingleHtml,
        onViewSource,
        onBackToSession,
        zh,
    ]);

    const htmlActions = Platform.OS === 'web' && !standalone ? (
        <>
            {canExportHtml ? (
                <button
                    type="button"
                    data-testid="html-export-single-file"
                    title={zh ? '导出已内联本地样式、脚本与资源的单文件 HTML' : 'Export self-contained single-file HTML'}
                    disabled={!exportReady}
                    onClick={handleExportSingleHtml}
                    style={{ ...btnStyle, opacity: exportReady ? 1 : 0.5, cursor: exportReady ? 'pointer' : 'default' }}
                >
                    {zh ? '导出单文件 HTML' : 'Export HTML'}
                </button>
            ) : null}
            <button type="button" data-testid="html-copy-preview-link" onClick={onCopyPreviewLink} style={btnStyle}>
                {zh ? '复制预览链接' : 'Copy link'}
            </button>
            {!hideNewTabAction && canOpenSessionFileExternally() ? (
                <button type="button" data-testid="html-open-new-tab" onClick={onOpenNewTab} style={btnStyle}>
                    {inTauri
                        ? (zh ? '外部浏览器打开' : 'Open in browser')
                        : (zh ? '新标签页打开' : 'New tab')}
                </button>
            ) : null}
        </>
    ) : null;

    return (
        <RichFilePreview
            file={file}
            name={name}
            fill
            htmlNotice={htmlNotice}
            htmlActions={htmlActions}
            standaloneHtml={Boolean(standalone)}
            standaloneHtmlControls={standaloneHtmlControls}
        />
    );
}

/**
 * Draws the SVG from the text on screen, so edits show as soon as the reader flips back.
 * It only ever reaches an `<img>` through a Blob URL: scripts in the file cannot run there.
 */
function SvgTextPreview({ text, name }: { text: string; name: string }) {
    const [url, setUrl] = React.useState<string | null>(null);
    React.useEffect(() => {
        const next = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
        setUrl(next);
        return () => URL.revokeObjectURL(next);
    }, [text]);
    // Keyed by URL so a drawing that failed to decode gets another try once it is fixed.
    return url ? <RichFilePreview key={url} file={{ kind: 'svg', url, mime: 'image/svg+xml' }} name={name} fill /> : null;
}

/** Right-side header controls for the file-view overlay. */
const FileHeaderRight = React.memo(function FileHeaderRight({
    isLoaded,
    displayMode,
    hasRichPreview,
    previewLabel,
    outlineInPreview,
    onDisplayModeChange,
    onToggleDiff,
    hasChanges,
    isSaving,
    onSave,
    canWrite,
    onDownload,
    onOpenNewTab,
    onCopyPreviewLink,
    outlineOpen,
    symbolCount,
    onToggleOutline,
    wordWrap,
    onToggleWordWrap,
    onOpenSearch,
    onOpenGotoLine,
}: {
    isLoaded: boolean;
    displayMode: FileDisplayMode;
    hasRichPreview: boolean;
    previewLabel: string;
    /** A drawing has no symbols to outline. */
    outlineInPreview: boolean;
    onDisplayModeChange: (mode: FileDisplayMode) => void;
    /** Present only when git reports changes for this file. */
    onToggleDiff?: () => void;
    hasChanges: boolean;
    isSaving: boolean;
    onSave: () => void;
    canWrite: boolean;
    onDownload?: () => void;
    onOpenNewTab?: () => void;
    onCopyPreviewLink?: () => void;
    outlineOpen: boolean;
    symbolCount: number;
    onToggleOutline: () => void;
    wordWrap: boolean;
    onToggleWordWrap: () => void;
    onOpenSearch?: () => void;
    onOpenGotoLine?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = getCurrentLanguage().toLowerCase().startsWith('zh');

    const modeTabs: Array<{ key: FileDisplayMode; label: string }> = [];
    if (hasRichPreview) {
        modeTabs.push({ key: 'preview', label: previewLabel });
    }
    modeTabs.push({ key: 'code', label: t('codeReader.modeCode') });
    if (canWrite) {
        modeTabs.push({ key: 'edit', label: t('files.editFile') });
    }
    modeTabs.push({ key: 'blame', label: t('codeReader.modeBlame') });
    modeTabs.push({ key: 'history', label: t('codeReader.modeHistory') });

    return (
        <>
            {isLoaded && onOpenSearch && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.findInFile')}
                    onPress={onOpenSearch}
                    style={styles.toolIconBtn}
                >
                    <Ionicons name="search-outline" size={16} color={theme.colors.textSecondary} />
                </Pressable>
            )}
            {isLoaded && onOpenGotoLine && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.goToLine')}
                    onPress={onOpenGotoLine}
                    style={styles.toolIconBtn}
                >
                    <Ionicons name="locate-outline" size={16} color={theme.colors.textSecondary} />
                </Pressable>
            )}
            {isLoaded && (displayMode === 'code' || displayMode === 'edit' || (displayMode === 'preview' && outlineInPreview)) && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.outline')}
                    accessibilityState={{ selected: outlineOpen }}
                    onPress={onToggleOutline}
                    style={[
                        styles.toolPillBtn,
                        outlineOpen && { backgroundColor: `${colors.brand}1F` },
                    ]}
                >
                    <Ionicons name="list-outline" size={15} color={outlineOpen ? colors.brandInk : theme.colors.textSecondary} />
                    <Text style={[styles.toolPillText, { color: outlineOpen ? colors.brandInk : theme.colors.textSecondary }]}>
                        {t('codeReader.outline')}{symbolCount > 0 ? ` ${symbolCount}` : ''}
                    </Text>
                </Pressable>
            )}
            {isLoaded && (displayMode === 'code' || displayMode === 'edit') && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.wordWrap')}
                    accessibilityState={{ selected: wordWrap }}
                    onPress={onToggleWordWrap}
                    style={[
                        styles.toolIconBtn,
                        wordWrap && { backgroundColor: `${colors.brand}1F` },
                    ]}
                >
                    <Ionicons name="return-down-back-outline" size={16} color={wordWrap ? colors.brandInk : theme.colors.textSecondary} />
                </Pressable>
            )}
            {onCopyPreviewLink && (
                <Pressable
                    testID="file-copy-preview-link"
                    accessibilityRole="button"
                    accessibilityLabel={zh ? '复制预览链接' : 'Copy preview link'}
                    onPress={onCopyPreviewLink}
                    style={styles.toolIconBtn}
                >
                    <Ionicons name="link-outline" size={16} color={theme.colors.textSecondary} />
                </Pressable>
            )}
            {onOpenNewTab && (
                <Pressable
                    testID="file-open-new-tab"
                    accessibilityRole="button"
                    accessibilityLabel={isTauri()
                        ? (zh ? '外部浏览器打开' : 'Open in browser')
                        : (zh ? '新标签页打开' : 'Open in new tab')}
                    onPress={onOpenNewTab}
                    style={styles.toolIconBtn}
                >
                    <Ionicons name="open-outline" size={16} color={theme.colors.textSecondary} />
                </Pressable>
            )}
            {onDownload && (
                <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.files.download')} onPress={onDownload} style={styles.toolIconBtn}>
                    <Ionicons name="download-outline" size={16} color={theme.colors.textSecondary} />
                </Pressable>
            )}
            {isLoaded && onToggleDiff && (
                <Pressable
                    testID="file-show-changes"
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.showChanges')}
                    accessibilityState={{ selected: displayMode === 'diff' }}
                    onPress={onToggleDiff}
                    style={[styles.toolPillBtn, displayMode === 'diff' && { backgroundColor: `${colors.brand}1F` }]}
                >
                    <Ionicons name="git-compare-outline" size={14} color={displayMode === 'diff' ? colors.brandInk : theme.colors.textSecondary} />
                    <Text style={[styles.toolPillText, { color: displayMode === 'diff' ? colors.brandInk : theme.colors.textSecondary }]}>
                        {t('codeReader.showChanges')}
                    </Text>
                </Pressable>
            )}
            {isLoaded && (
                <View style={[styles.toggleRow, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}>
                    {modeTabs.map((tab) => {
                        const active = displayMode === tab.key;
                        return (
                            <Pressable
                                key={tab.key}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                onPress={() => onDisplayModeChange(tab.key)}
                                style={[
                                    styles.toggleButton,
                                    active && { backgroundColor: theme.colors.surface },
                                ]}
                            >
                                <Text style={[
                                    styles.toggleText,
                                    { color: theme.colors.textSecondary },
                                    active && styles.toggleTextActive,
                                    active && { color: theme.colors.text },
                                ]}>
                                    {tab.label}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
            )}
            {canWrite && isLoaded && (displayMode === 'edit' || hasChanges) && (
                <Pressable
                    accessibilityRole="button"
                    onPress={onSave}
                    disabled={!hasChanges || isSaving}
                    style={({ pressed }) => [
                        styles.actionButton,
                        {
                            backgroundColor: hasChanges ? theme.colors.textLink : theme.colors.input.background,
                            opacity: !hasChanges ? 0.4 : isSaving ? 0.6 : pressed ? 0.8 : 1,
                        },
                    ]}
                >
                    <BusySlot busy={isSaving} color="white"><Text style={[
                            hasChanges ? styles.actionButtonText : styles.actionButtonTextSecondary,
                            !hasChanges && { color: theme.colors.textSecondary },
                        ]}>
                            {t('files.saveFile')}
                        </Text></BusySlot>
                </Pressable>
            )}
        </>
    );
});

/**
 * Lazy-loads the CodeEditor (web-only CodeMirror 6 wrapper).
 * On native this renders the fallback stub.
 */
const EditorView = React.memo(function EditorView({
    editorRef,
    value,
    onChange,
    language,
    readOnly,
    wordWrap,
    targetLine,
    targetLineSeq,
    diagnostics,
    onSelectionChange,
    onSymbolClick,
    onSave,
}: {
    editorRef: React.RefObject<CodeEditorHandle | null>;
    value: string;
    onChange: (v: string) => void;
    language: string | null;
    readOnly: boolean;
    wordWrap: boolean;
    targetLine?: number | null;
    targetLineSeq?: number;
    diagnostics?: readonly CodeDiagnostic[];
    onSelectionChange?: (selection: CodeSelectionInfo | null) => void;
    onSymbolClick?: (symbol: string) => void;
    onSave?: () => void;
}) {
    const { theme } = useUnistyles();
    const [EditorComponent, setEditorComponent] = React.useState<React.ComponentType<any> | null>(null);

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        import('@/components/CodeEditor').then((mod) => {
            setEditorComponent(() => mod.CodeEditor);
        });
    }, []);

    if (!EditorComponent) {
        return (
            <View style={styles.centered}>
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
            </View>
        );
    }

    return (
        <View style={{ flex: 1, minHeight: 0 }}>
            <EditorComponent
                ref={editorRef}
                value={value}
                onChange={onChange}
                language={language}
                darkMode={theme.dark}
                readOnly={readOnly}
                wordWrap={wordWrap}
                targetLine={targetLine}
                targetLineSeq={targetLineSeq}
                diagnostics={diagnostics}
                onSelectionChange={onSelectionChange}
                onSymbolClick={onSymbolClick}
                onSave={onSave}
            />
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    outer: {
        flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', backgroundColor: theme.colors.surface,
    },
    bodySplit: {
        flex: 1,
        minHeight: 0,
        flexDirection: 'row',
    },
    reviewToggleRow: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        paddingHorizontal: 12,
        paddingTop: 6,
    },
    selectionBar: {
        position: 'absolute',
        right: 16,
        bottom: 14,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 12,
        zIndex: 20,
    },
    selectionRange: {
        fontSize: 11.5,
        paddingHorizontal: 4,
        ...Typography.mono(),
    },
    selBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 8,
    },
    selBtnText: {
        fontSize: 12,
        ...Typography.default('semiBold'),
    },
    toolIconBtn: {
        width: 28,
        height: 28,
        borderRadius: 7,
        alignItems: 'center',
        justifyContent: 'center',
    },
    toolPillBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        height: 28,
        paddingHorizontal: 8,
        borderRadius: 7,
    },
    toolPillText: {
        fontSize: 11.5,
        ...Typography.default('semiBold'),
    },
    actionButton: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 6,
    },
    actionButtonText: {
        fontSize: 13,
        fontWeight: '600',
        color: 'white',
        ...Typography.default('semiBold'),
    },
    actionButtonTextSecondary: {
        fontSize: 13,
        fontWeight: '600',
        ...Typography.default('semiBold'),
    },
    toggleRow: {
        flexDirection: 'row',
        gap: 2,
        padding: 2,
        borderRadius: 8,
        borderWidth: StyleSheet.hairlineWidth,
        marginRight: 2,
    },
    toggleButton: {
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 6,
    },
    toggleText: {
        fontSize: 12,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    toggleTextActive: {
        fontWeight: '600',
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    warningBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderBottomWidth: 1,
    },
    warningText: {
        fontSize: 13,
        ...Typography.default('semiBold'),
    },
    warningAction: {
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 4,
        borderWidth: 1,
        marginLeft: 4,
    },
    warningActionText: {
        fontSize: 12,
        ...Typography.default('semiBold'),
    },
    conflictHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderBottomWidth: 1,
    },
    conflictTitle: {
        fontSize: 13,
        ...Typography.default(),
        flexShrink: 1,
    },
    centered: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        padding: 20,
    },
}));
