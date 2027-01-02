import * as React from 'react';
import { View, ScrollView, ActivityIndicator, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/StyledText';
import { SimpleSyntaxHighlighter } from '@/components/SimpleSyntaxHighlighter';
import { FileViewPanel, type FileDisplayMode } from '@/components/FileViewPanel';
import { Typography } from '@/constants/Typography';
import { sessionReadFile, sessionBash } from '@/sync/ops';
import { storage, useSession, useSessionFileCache } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { apiSocket } from '@/sync/apiSocket';
import { Modal } from '@/modal';
import { useUnistyles, StyleSheet } from 'react-native-unistyles';
import { layout } from '@/components/layout';
import { getCurrentLanguage, t } from '@/text';
import { FileIcon } from '@/components/FileIcon';
import { resolveSessionFilePath } from '@/utils/sessionFileLinks';
import { MobileGlassSurface } from '@/components/MobileGlass';
import {
    buildSessionFilePreviewPath,
    decodeSessionFilePathParam,
    isHtmlFilePath,
    isStandaloneFilePreviewParams,
} from '@/utils/lmc/sessionFileUrl';
import { toSessionRelativePath } from '@/utils/lmc/sessionRelativePath';

interface FileContent {
    content: string;
    encoding: 'utf8' | 'base64';
    isBinary: boolean;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function decodeUtf8Bytes(bytes: Uint8Array): string {
    return new TextDecoder().decode(bytes);
}

// Diff display component
const DiffDisplay: React.FC<{ diffContent: string }> = ({ diffContent }) => {
    const { theme } = useUnistyles();
    const lines = diffContent.split('\n');

    return (
        <View>
            {lines.map((line, index) => {
                const baseStyle = { ...Typography.mono(), fontSize: 14, lineHeight: 20 };
                let lineStyle: any = baseStyle;
                let backgroundColor = 'transparent';

                if (line.startsWith('+') && !line.startsWith('+++')) {
                    lineStyle = { ...baseStyle, color: theme.colors.diff.addedText };
                    backgroundColor = theme.colors.diff.addedBg;
                } else if (line.startsWith('-') && !line.startsWith('---')) {
                    lineStyle = { ...baseStyle, color: theme.colors.diff.removedText };
                    backgroundColor = theme.colors.diff.removedBg;
                } else if (line.startsWith('@@')) {
                    lineStyle = { ...baseStyle, color: theme.colors.diff.hunkHeaderText, fontWeight: '600' };
                    backgroundColor = theme.colors.diff.hunkHeaderBg;
                } else if (line.startsWith('+++') || line.startsWith('---')) {
                    lineStyle = { ...baseStyle, color: theme.colors.text, fontWeight: '600' };
                } else {
                    lineStyle = { ...baseStyle, color: theme.colors.diff.contextText };
                }

                return (
                    <View
                        key={index}
                        style={{
                            backgroundColor,
                            paddingHorizontal: 8,
                            paddingVertical: 1,
                            borderLeftWidth: line.startsWith('+') && !line.startsWith('+++') ? 3 :
                                           line.startsWith('-') && !line.startsWith('---') ? 3 : 0,
                            borderLeftColor: line.startsWith('+') && !line.startsWith('+++') ? theme.colors.diff.addedBorder : theme.colors.diff.removedBorder
                        }}
                    >
                        <Text style={lineStyle}>
                            {line || ' '}
                        </Text>
                    </View>
                );
            })}
        </View>
    );
};

export default React.memo(function FileScreen() {
    const { theme } = useUnistyles();
    const router = useRouter();
    const { id: sessionId } = useLocalSearchParams<{ id: string }>();
    const searchParams = useLocalSearchParams();
    const encodedPath = searchParams.path as string;
    const modeParam = typeof searchParams.mode === 'string' ? searchParams.mode : undefined;
    const standaloneParam = typeof searchParams.standalone === 'string' ? searchParams.standalone : undefined;
    const lineParam = searchParams.line as string | undefined;
    const columnParam = searchParams.column as string | undefined;
    const requestedLine = lineParam ? Number.parseInt(lineParam, 10) : null;
    const requestedColumn = columnParam ? Number.parseInt(columnParam, 10) : null;
    const liveSession = useSession(sessionId ?? '');
    const session = liveSession ?? storage.getState().sessions[sessionId!];
    const sessionPath = session?.metadata?.path ?? null;
    const rawPath = decodeSessionFilePathParam(encodedPath);
    const resolvedPath = resolveSessionFilePath(rawPath, sessionPath);
    const filePath = resolvedPath?.absolutePath ?? rawPath;
    const gitDiffPath = resolvedPath?.withinSessionRoot ? resolvedPath.relativePath : null;
    const [webControls, setWebControls] = React.useState<React.ReactNode>(null);
    const [retrySeq, setRetrySeq] = React.useState(0);
    const isStandaloneHtml = Platform.OS === 'web'
        && isStandaloneFilePreviewParams(
            sessionId ? `/session/${encodeURIComponent(sessionId)}/file` : '',
            { path: encodedPath, mode: modeParam, standalone: standaloneParam },
            typeof window !== 'undefined' ? window.location.search : undefined,
        )
        && isHtmlFilePath(filePath || rawPath);

    const hasImmediateSessionReady = Boolean(
        sessionId
        && session
        && sync.encryption?.getSessionEncryption(sessionId)
        && apiSocket.isConnected(),
    );
    const [webSessionReady, setWebSessionReady] = React.useState<'ready' | 'loading' | 'not-found' | 'offline'>(() =>
        Platform.OS !== 'web' ? 'ready' : (hasImmediateSessionReady ? 'ready' : 'loading'),
    );

    React.useEffect(() => {
        if (Platform.OS !== 'web' || !sessionId) return;
        if (
            storage.getState().sessions[sessionId]
            && sync.encryption?.getSessionEncryption(sessionId)
            && apiSocket.isConnected()
        ) {
            setWebSessionReady('ready');
            return;
        }
        const controller = new AbortController();
        setWebSessionReady('loading');
        void sync.ensureSessionReady(sessionId, {
            requireSocket: true,
            timeoutMs: 12_000,
            signal: controller.signal,
            forceRefresh: retrySeq > 0,
        }).then((outcome) => {
            if (!controller.signal.aborted) {
                setWebSessionReady(outcome);
            }
        });
        return () => {
            controller.abort();
        };
    }, [sessionId, retrySeq]);

    if (Platform.OS === 'web' && sessionId && filePath) {
        const zh = getCurrentLanguage().toLowerCase().startsWith('zh');
        const displayPath = toSessionRelativePath(filePath, sessionPath);
        const leafName = displayPath.split(/[\\/]/).filter(Boolean).pop() ?? displayPath;
        const initialMode: FileDisplayMode | undefined = isStandaloneHtml
            ? 'preview'
            : (modeParam === 'code' ? 'code' : modeParam === 'preview' ? 'preview' : undefined);

        if (webSessionReady !== 'ready') {
            const isLoadingSession = webSessionReady === 'loading';
            const errorText = webSessionReady === 'not-found'
                ? (zh ? '未找到该会话或当前账号无权访问此文件。' : 'Session not found or inaccessible for this account.')
                : (zh ? '未能连接到会话服务，请检查网络后重试。' : 'Unable to connect to the session service. Please try again.');
            return (
                <View
                    testID={isStandaloneHtml ? 'standalone-file-hydrating-screen' : 'standalone-file-preview-screen'}
                    style={[styles.container, { backgroundColor: theme.colors.surface, justifyContent: 'center', alignItems: 'center', padding: 24 }]}
                >
                    {isLoadingSession ? (
                        <>
                            <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                            <Text style={{ marginTop: 12, fontSize: 14, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? `正在连接会话并加载 ${leafName}…` : `Connecting to session and loading ${leafName}…`}
                            </Text>
                        </>
                    ) : (
                        <View style={{ alignItems: 'center', maxWidth: 420, gap: 12 }}>
                            <Ionicons name="alert-circle-outline" size={32} color={theme.colors.textDestructive} />
                            <Text style={{ fontSize: 14, textAlign: 'center', color: theme.colors.textSecondary, ...Typography.default() }}>
                                {errorText}
                            </Text>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 }}>
                                <Pressable
                                    testID="standalone-file-retry"
                                    accessibilityRole="button"
                                    onPress={() => setRetrySeq((v) => v + 1)}
                                    style={({ pressed }) => ({
                                        height: 32,
                                        paddingHorizontal: 14,
                                        borderRadius: 8,
                                        backgroundColor: theme.colors.textLink,
                                        justifyContent: 'center',
                                        opacity: pressed ? 0.78 : 1,
                                    })}
                                >
                                    <Text style={{ fontSize: 13, color: '#FFFFFF', ...Typography.default('semiBold') }}>
                                        {zh ? '重试' : 'Retry'}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="standalone-file-go-home"
                                    accessibilityRole="button"
                                    onPress={() => router.replace('/' as any)}
                                    style={({ pressed }) => ({
                                        height: 32,
                                        paddingHorizontal: 14,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                        backgroundColor: theme.colors.surfaceHigh,
                                        justifyContent: 'center',
                                        opacity: pressed ? 0.78 : 1,
                                    })}
                                >
                                    <Text style={{ fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {zh ? '返回 Yulor' : 'Back to Yulor'}
                                    </Text>
                                </Pressable>
                            </View>
                        </View>
                    )}
                </View>
            );
        }

        if (isStandaloneHtml) {
            return (
                <View testID="standalone-html-preview-screen" style={[styles.container, { backgroundColor: theme.colors.surface }]}>
                    <FileViewPanel
                        key={`${sessionId}:${filePath}:standalone`}
                        sessionId={sessionId}
                        filePath={filePath}
                        targetLine={requestedLine}
                        initialMode="preview"
                        hideNewTabAction
                        standaloneHtml
                        standaloneDisplayPath={displayPath}
                        onStandaloneViewSource={() => {
                            router.replace(buildSessionFilePreviewPath(sessionId, rawPath || filePath, {
                                mode: 'code',
                                standalone: false,
                            }) as any);
                        }}
                        onStandaloneBackToSession={() => {
                            router.push(`/session/${encodeURIComponent(sessionId)}` as any);
                        }}
                    />
                </View>
            );
        }

        return (
            <View testID="standalone-file-preview-screen" style={[styles.container, { backgroundColor: theme.colors.surface }]}>
                <View style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 8,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.colors.divider,
                    backgroundColor: theme.colors.surfaceHigh,
                }}>
                    <Pressable
                        testID="standalone-file-back-session"
                        accessibilityRole="button"
                        accessibilityLabel={zh ? '返回会话' : 'Back to session'}
                        onPress={() => router.push(`/session/${encodeURIComponent(sessionId)}` as any)}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            height: 30,
                            paddingHorizontal: 9,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            backgroundColor: theme.colors.surface,
                            opacity: pressed ? 0.72 : 1,
                        })}
                    >
                        <Ionicons name="arrow-back" size={14} color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {zh ? '返回会话' : 'Session'}
                        </Text>
                    </Pressable>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 160 }}>
                        <FileIcon fileName={leafName} size={18} />
                        <Text numberOfLines={1} style={{ fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {leafName}
                        </Text>
                        <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, minWidth: 0, fontSize: 12, color: theme.colors.textSecondary, ...Typography.mono() }}>
                            {displayPath}
                        </Text>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        {webControls}
                    </View>
                </View>
                <View style={{ flex: 1, minHeight: 0 }}>
                    <FileViewPanel
                        key={`${sessionId}:${filePath}`}
                        sessionId={sessionId}
                        filePath={filePath}
                        targetLine={requestedLine}
                        initialMode={initialMode}
                        hideNewTabAction
                        onHeaderRightSlotChange={setWebControls}
                    />
                </View>
            </View>
        );
    }

    // Read from Zustand cache for instant rendering on revisit
    const cached = useSessionFileCache(sessionId!, filePath);

    const [fileContent, setFileContent] = React.useState<FileContent | null>(() => {
        if (!cached) return null;
        return { content: cached.content ?? '', encoding: 'utf8', isBinary: cached.isBinary };
    });
    const [diffTruncated, setDiffTruncated] = React.useState(false);
    const [diffContent, setDiffContent] = React.useState<string | null>(() => cached?.diff ?? null);
    const [displayMode, setDisplayMode] = React.useState<'file' | 'diff'>('diff');
    const [isLoading, setIsLoading] = React.useState(!cached);
    const [error, setError] = React.useState<string | null>(null);
    const scrollViewRef = React.useRef<ScrollView | null>(null);

    // Determine file language from extension
    const getFileLanguage = React.useCallback((path: string): string | null => {
        const ext = path.split('.').pop()?.toLowerCase();
        switch (ext) {
            case 'js':
            case 'jsx':
                return 'javascript';
            case 'ts':
            case 'tsx':
                return 'typescript';
            case 'py':
                return 'python';
            case 'html':
            case 'htm':
                return 'html';
            case 'css':
                return 'css';
            case 'json':
                return 'json';
            case 'md':
                return 'markdown';
            case 'xml':
                return 'xml';
            case 'yaml':
            case 'yml':
                return 'yaml';
            case 'sh':
            case 'bash':
                return 'bash';
            case 'sql':
                return 'sql';
            case 'go':
                return 'go';
            case 'rust':
            case 'rs':
                return 'rust';
            case 'java':
                return 'java';
            case 'c':
                return 'c';
            case 'cpp':
            case 'cc':
            case 'cxx':
                return 'cpp';
            case 'php':
                return 'php';
            case 'rb':
                return 'ruby';
            case 'swift':
                return 'swift';
            case 'kt':
                return 'kotlin';
            default:
                return null;
        }
    }, []);

    // Check if file is likely binary based on extension
    const isBinaryFile = React.useCallback((path: string): boolean => {
        const ext = path.split('.').pop()?.toLowerCase();
        const binaryExtensions = [
            'png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'ico',
            'mp4', 'avi', 'mov', 'wmv', 'flv', 'webm',
            'mp3', 'wav', 'flac', 'aac', 'ogg',
            'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
            'zip', 'tar', 'gz', 'rar', '7z',
            'exe', 'dmg', 'deb', 'rpm',
            'woff', 'woff2', 'ttf', 'otf',
            'db', 'sqlite', 'sqlite3'
        ];
        return ext ? binaryExtensions.includes(ext) : false;
    }, []);

    // Load file content (fetches in background even if cache exists)
    React.useEffect(() => {
        let isCancelled = false;

        const loadFile = async () => {
            try {
                // Only show loading spinner if no cache
                if (!cached) {
                    setIsLoading(true);
                }
                setError(null);
                setDiffTruncated(false);

                if (isBinaryFile(filePath)) {
                    if (!isCancelled) {
                        setFileContent({ content: '', encoding: 'base64', isBinary: true });
                        storage.getState().applyFileCache(sessionId!, filePath, '', null, true);
                        setIsLoading(false);
                    }
                    return;
                }

                let fetchedDiff: string | null = null;

                // Fetch git diff for the file (if in git repo)
                if (sessionPath && sessionId && gitDiffPath && gitDiffPath !== '.') {
                    try {
                        const diffResponse = await sessionBash(sessionId, {
                            command: `git diff --no-ext-diff -- "${gitDiffPath}"`,
                            cwd: sessionPath,
                            timeout: 5000
                        });

                        if (!isCancelled && diffResponse.truncated) {
                            setDiffContent(null);
                            setDiffTruncated(true);
                        } else if (!isCancelled && diffResponse.success && diffResponse.stdout.trim()) {
                            fetchedDiff = diffResponse.stdout;
                            setDiffContent(fetchedDiff);
                        }
                    } catch (diffError) {
                        console.log('Could not fetch git diff:', diffError);
                    }
                }

                const response = await sessionReadFile(sessionId, filePath);

                if (!isCancelled) {
                    if (response.success && response.content) {
                        let rawBytes: Uint8Array;
                        let decodedContent: string;
                        try {
                            rawBytes = decodeBase64ToBytes(response.content);
                            decodedContent = decodeUtf8Bytes(rawBytes);
                        } catch (decodeError) {
                            setFileContent({ content: '', encoding: 'base64', isBinary: true });
                            storage.getState().applyFileCache(sessionId!, filePath, '', fetchedDiff, true);
                            return;
                        }

                        const hasNullBytes = rawBytes.some((byte) => byte === 0);
                        const nonPrintableCount = decodedContent.split('').filter(char => {
                            const code = char.charCodeAt(0);
                            return code < 32 && code !== 9 && code !== 10 && code !== 13;
                        }).length;
                        const isBinary = hasNullBytes || (nonPrintableCount / decodedContent.length > 0.1);

                        const content = isBinary ? '' : decodedContent;
                        setFileContent({ content, encoding: 'utf8', isBinary });
                        storage.getState().applyFileCache(sessionId!, filePath, content, fetchedDiff, isBinary);
                    } else {
                        setError(response.error || 'Failed to read file');
                    }
                }
            } catch (error) {
                console.error('Failed to load file:', error);
                if (!isCancelled) {
                    setError('Failed to load file');
                }
            } finally {
                if (!isCancelled) {
                    setIsLoading(false);
                }
            }
        };

        loadFile();

        return () => {
            isCancelled = true;
        };
    }, [filePath, gitDiffPath, isBinaryFile, sessionId, sessionPath]);

    // Show error modal if there's an error
    React.useEffect(() => {
        if (error) {
            Modal.alert(t('common.error'), error);
        }
    }, [error]);

    // Set default display mode based on diff availability
    React.useEffect(() => {
        if (requestedLine !== null && requestedLine > 0) {
            setDisplayMode('file');
        } else if (diffContent) {
            setDisplayMode('diff');
        } else if (fileContent) {
            setDisplayMode('file');
        }
    }, [diffContent, fileContent, requestedLine]);

    React.useEffect(() => {
        if (!fileContent?.content || displayMode !== 'file' || requestedLine === null || requestedLine <= 0) {
            return;
        }
        const offset = Math.max(0, ((requestedLine - 1) * 20) - 40);
        requestAnimationFrame(() => {
            scrollViewRef.current?.scrollTo({ y: offset, animated: false });
        });
    }, [displayMode, fileContent?.content, requestedLine]);

    const fileName = filePath.split('/').pop() || filePath;
    const language = getFileLanguage(filePath);

    if (isLoading) {
        return (
            <View style={{
                flex: 1,
                backgroundColor: Platform.select({ web: theme.colors.surface, default: 'transparent' }),
                justifyContent: 'center',
                alignItems: 'center'
            }}>
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                <Text style={{
                    marginTop: 16,
                    fontSize: 16,
                    color: theme.colors.textSecondary,
                    ...Typography.default()
                }}>
                    {t('files.loadingFile', { fileName })}
                </Text>
            </View>
        );
    }

    if (error) {
        return (
            <View style={{
                flex: 1,
                backgroundColor: Platform.select({ web: theme.colors.surface, default: 'transparent' }),
                justifyContent: 'center',
                alignItems: 'center',
                padding: 20
            }}>
                <Text style={{
                    fontSize: 18,
                    fontWeight: 'bold',
                    color: theme.colors.textDestructive,
                    marginBottom: 8,
                    ...Typography.default('semiBold')
                }}>
                    {t('common.error')}
                </Text>
                <Text style={{
                    fontSize: 16,
                    color: theme.colors.textSecondary,
                    textAlign: 'center',
                    ...Typography.default()
                }}>
                    {error}
                </Text>
            </View>
        );
    }

    if (fileContent?.isBinary) {
        return (
            <View style={{
                flex: 1,
                backgroundColor: Platform.select({ web: theme.colors.surface, default: 'transparent' }),
                justifyContent: 'center',
                alignItems: 'center',
                padding: 20
            }}>
                <Text style={{
                    fontSize: 18,
                    fontWeight: 'bold',
                    color: theme.colors.textSecondary,
                    marginBottom: 8,
                    ...Typography.default('semiBold')
                }}>
                    {t('files.binaryFile')}
                </Text>
                <Text style={{
                    fontSize: 16,
                    color: theme.colors.textSecondary,
                    textAlign: 'center',
                    ...Typography.default()
                }}>
                    {t('files.cannotDisplayBinary')}
                </Text>
                <Text style={{
                    fontSize: 14,
                    color: '#999',
                    textAlign: 'center',
                    marginTop: 8,
                    ...Typography.default()
                }}>
                    {fileName}
                </Text>
            </View>
        );
    }

    return (
        <View style={styles.container}>

            {/* File path header */}
            <MobileGlassSurface enabled={Platform.OS !== 'web'} intensity={62} style={{
                padding: 16,
                borderBottomWidth: Platform.select({ web: 1, default: 0.5 }),
                borderBottomColor: Platform.select({ web: theme.colors.divider, default: theme.colors.glass.border }),
                backgroundColor: Platform.select({ web: theme.colors.surfaceHigh, android: theme.colors.glass.backgroundStrong, default: 'transparent' }),
                flexDirection: 'row',
                alignItems: 'center'
            }}>
                <FileIcon fileName={fileName} size={20} />
                <Text
                    numberOfLines={2}
                    ellipsizeMode="middle"
                    style={{
                        fontSize: 14,
                        color: theme.colors.textSecondary,
                        marginLeft: 8,
                        flex: 1,
                        minWidth: 0,
                        flexShrink: 1,
                        ...Typography.mono(),
                        ...(Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as any) : {}),
                    }}
                >
                    {requestedLine !== null && requestedLine > 0
                        ? `${filePath}:${requestedLine}${requestedColumn !== null && requestedColumn > 0 ? `:${requestedColumn}` : ''}`
                        : filePath}
                </Text>
            </MobileGlassSurface>

            {diffTruncated && <Text style={{ color: theme.colors.textSecondary, padding: 12 }}>{t('codeReader.resultsTruncated')}</Text>}
            {/* Toggle buttons for File/Diff view */}
            {diffContent && (
                <MobileGlassSurface enabled={Platform.OS !== 'web'} intensity={56} style={{
                    flexDirection: 'row',
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    borderBottomWidth: Platform.select({ web: 1, default: 0.5 }),
                    borderBottomColor: Platform.select({ web: theme.colors.divider, default: theme.colors.glass.border }),
                    backgroundColor: Platform.select({ web: theme.colors.surface, android: theme.colors.glass.backgroundStrong, default: 'transparent' })
                }}>
                    <Pressable
                        onPress={() => setDisplayMode('diff')}
                        style={{
                            paddingHorizontal: 16,
                            paddingVertical: 8,
                            borderRadius: 8,
                            backgroundColor: displayMode === 'diff'
                                ? Platform.select({ web: theme.colors.textLink, default: `${theme.colors.textLink}66` })
                                : Platform.select({ web: theme.colors.input.background, default: theme.colors.glass.backgroundSubtle }),
                            marginRight: 8
                        }}
                    >
                        <Text style={{
                            fontSize: 14,
                            fontWeight: '600',
                            color: displayMode === 'diff' ? 'white' : theme.colors.textSecondary,
                            ...Typography.default()
                        }}>
                            {t('files.diff')}
                        </Text>
                    </Pressable>

                    <Pressable
                        onPress={() => setDisplayMode('file')}
                        style={{
                            paddingHorizontal: 16,
                            paddingVertical: 8,
                            borderRadius: 8,
                            backgroundColor: displayMode === 'file'
                                ? Platform.select({ web: theme.colors.textLink, default: `${theme.colors.textLink}66` })
                                : Platform.select({ web: theme.colors.input.background, default: theme.colors.glass.backgroundSubtle })
                        }}
                    >
                        <Text style={{
                            fontSize: 14,
                            fontWeight: '600',
                            color: displayMode === 'file' ? 'white' : theme.colors.textSecondary,
                            ...Typography.default()
                        }}>
                            {t('files.file')}
                        </Text>
                    </Pressable>
                </MobileGlassSurface>
            )}

            {/* Content display */}
            <ScrollView
                ref={scrollViewRef}
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 16, maxWidth: layout.maxWidth, alignSelf: 'center', width: '100%' }}
                showsVerticalScrollIndicator={true}
            >
                {displayMode === 'diff' && diffContent ? (
                    <DiffDisplay diffContent={diffContent} />
                ) : displayMode === 'file' && fileContent?.content ? (
                    <SimpleSyntaxHighlighter
                        code={fileContent.content}
                        language={language}
                        selectable={true}
                    />
                ) : displayMode === 'file' && fileContent && !fileContent.content ? (
                    <Text style={{
                        fontSize: 16,
                        color: theme.colors.textSecondary,
                        fontStyle: 'italic',
                        ...Typography.default()
                    }}>
                        {t('files.fileEmpty')}
                    </Text>
                ) : !diffContent && !fileContent?.content ? (
                    <Text style={{
                        fontSize: 16,
                        color: theme.colors.textSecondary,
                        fontStyle: 'italic',
                        ...Typography.default()
                    }}>
                        {t('files.noChanges')}
                    </Text>
                ) : null}
            </ScrollView>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
        // Header (file path + toggle) spans the full screen width;
        // the code/diff body is bounded by layout.maxWidth on the ScrollView's
        // contentContainerStyle so it lines up with the chat / changes views.
        flex: 1,
        backgroundColor: Platform.select({ web: theme.colors.surface, default: 'transparent' }),
    }
}));
