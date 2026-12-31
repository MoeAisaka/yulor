import { GeneratedImageCard } from '@/components/GeneratedImageCard';
import { GalleryPlace, useGalleryImage } from '@/utils/lmc/imageGallery';
import {
    conversationCodeFontSize,
    conversationCodeLineHeight,
    conversationFontSize,
    conversationLineHeight,
} from '@/constants/PersonalizationStyles';
import {
    CalloutKind,
    MarkdownBlock,
    MarkdownListItem,
    MarkdownNumberedListItem,
    MarkdownSpan,
    TableColumnAlignment,
    parseMarkdown,
} from './parseMarkdown';
import { spansLength } from './parseMarkdownSpans';
import { MARKDOWN_TONE_INK } from './markdownTones';
import { computeAdaptiveTableColumnWidths, tableNeedsHorizontalScroll } from './tableLayout';
import * as React from 'react';
import { ActivityIndicator, Image, View, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { HorizontalScrollView } from '../HorizontalScrollView';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '../StyledText';
import { Typography } from '@/constants/Typography';
import { SimpleSyntaxHighlighter } from '../SimpleSyntaxHighlighter';
import { ChatSearchHighlightResetProvider, useChatSearchHighlight } from '../ChatSearchHighlightContext';
import { ChatSearchHighlightText, SearchHighlightParts } from '../ChatSearchHighlightText';
import { highlightTextSegments } from '@/utils/lmc/searchHighlight';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { Modal } from '@/modal';
import { storage, useSetting } from '@/sync/storage';
import { storeTempText } from '@/sync/persistence';
import { useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { MermaidRenderer } from './MermaidRenderer';
import { MathBlock, MathInline } from './MathRenderer';
import { InteractiveBlock } from './InteractiveBlock';
import { MarketplaceRecommendCard } from './MarketplaceRecommendCard';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { MarkdownViewTableOverlay, tableOverlayCopy } from './MarkdownViewTableOverlay';
import { isHttpMarkdownLink, parseFileReference } from './linkUtils';
import { chooseSessionFile } from '@/utils/lmc/sessionFileActions';
import { openFileReference } from '@/utils/lmc/openFileReference';
import { openExternalUrl } from '@/utils/openExternalUrl';
import { inferQuestionOptions } from './inferQuestionOptions';
import { useMarkdownImage } from '@/hooks/useMarkdownImage';
import { openImagePreview } from '../ImagePreviewModal';
import { parseMarkdownImageSource } from '@/utils/markdownImage';
import { canCopyImageToClipboard, copyImageUriToClipboard, useWebCopyableImageUri } from '@/utils/lmc/webImageClipboard';
import { canCopyImage, copyTable, copyTableImage, renderTableImage, saveTableImage } from './tableCopy';
import { splitQuoteMetaCaption, type CopyAction, type QuoteSource } from './quoteCopy';
import { useQuoteActions } from './useQuoteActions';
import { showToast } from '../lmc/Toast';
import { currentSavedFileId } from '@/utils/lmc/savedFileLink';
import { openSavedFile } from '@/components/SavedFileDialog';
import { SavedFileCard } from '@/components/SavedFileCard';
import { extractSavedFilesFromSpans, singleLinkOnlySavedFile, type SavedFileMeta } from '@/utils/lmc/turnSavedFiles';
import { TurnSavedFilesContext, createTurnSavedFiles, useTurnSavedFiles } from './TurnSavedFilesContext';
import { hasActiveStageForSession, openInActiveStage } from '@/components/lmc/stageOpenerBridge';
import { isNewTabGesture } from '@/utils/lmc/openInNewTab';
import { isTauri } from '@/utils/isTauri';
import { canOpenSessionFileExternally, copySessionFilePreviewLink, isHtmlFilePath, openSessionFileInNewTab } from '@/utils/lmc/sessionFileUrl';
import { stripInlineComposerPrediction } from 'lmc-wire';
import { toSessionRelativePath } from '@/utils/lmc/sessionRelativePath';
import { FileLinkContextMenu, type FileLinkContextAction, type FileLinkContextMenuState } from './FileLinkContextMenu';
import { createOptionPressLock, type OptionPressLockState } from './optionPressGuard';

interface MarkdownLinkWebHandlers {
    sessionId?: string;
    onFileLinkClick?: (url: string, event: any) => void;
    onFileLinkContextMenu?: (url: string, event: any) => void;
}

const MarkdownLinkWebContext = React.createContext<MarkdownLinkWebHandlers>({});

// Option type for callback
export type Option = {
    title: string;
    /** Follow-up actions show a short label and send the complete prompt. */
    prompt?: string;
};

export type OptionPressContext = {
    blockId: string;
    onRejected: () => void;
};

export const MarkdownView = React.memo((props: {
    markdown: string;
    /** Static whole-reply export: expand disclosures and omit live embedded apps. */
    imageExport?: boolean;
    onOptionPress?: (option: Option, context?: OptionPressContext) => boolean | void | Promise<boolean | void>;
    /** Recover brief answer lists in assistant prose, never in documents/tool output. */
    inferOptions?: boolean;
    sessionId?: string;
    /** Reading presets apply to replies/documents, while user bubbles stay compact. */
    presentation?: 'prose' | 'plain';
    /**
     * The parent owns long-press copy (see LongPressCopyable). Suppresses native
     * selection and the built-in copy gesture so only one of them fires.
     */
    externalCopyHandler?: boolean;
    /** Set on the body of a quote or callout: only the outermost card offers the copy bar. */
    insideQuoteCard?: boolean;
    /** The chat message this is the text of, if it is one. */
    messageId?: string;
    /** Published files this message refers to: each is drawn once, as a card, where it is first named. */
    savedFiles?: ReadonlyMap<string, SavedFileMeta> | null;
    /** Allow sandboxed `lmc-ui` interactive HTML fences (defaults true; disable in community posts). */
    allowInteractive?: boolean;
    /** Allow inline `yulor-recommend` Capability Marketplace cards (defaults false; opted in on assistant chat replies only). */
    allowRecommendations?: boolean;
    /** Override raw `<img>` parsing (defaults to presentation !== 'plain'). */
    allowHtmlImg?: boolean;
    /** Override semantic tone spans (defaults to presentation !== 'plain'). */
    allowTones?: boolean;
    /** True while the assistant reply is actively streaming so partial hidden tags stay invisible. */
    streaming?: boolean;
}) => {
    const blocks = React.useMemo(() => {
        const displayMarkdown = props.presentation === 'plain'
            ? props.markdown
            : stripInlineComposerPrediction(props.markdown, { streaming: props.streaming });
        const parsed = parseMarkdown(displayMarkdown, {
            followups: props.inferOptions,
            allowHtmlImg: props.allowHtmlImg ?? props.presentation !== 'plain',
            allowTones: props.allowTones ?? props.presentation !== 'plain',
            allowInteractive: props.allowInteractive ?? true,
            allowRecommendations: props.allowRecommendations ?? false,
        });
        return props.inferOptions ? inferQuestionOptions(parsed) : parsed;
    }, [props.markdown, props.streaming, props.inferOptions, props.presentation, props.allowHtmlImg, props.allowTones, props.allowInteractive, props.allowRecommendations]);

    // A message owns one ledger of which file cards are drawn; nested bodies inherit their message's.
    const inheritedSavedFiles = React.useContext(TurnSavedFilesContext);
    const turnSavedFiles = React.useMemo(
        () => (props.savedFiles ? createTurnSavedFiles(props.savedFiles, { sessionId: props.sessionId, messageId: props.messageId }) : inheritedSavedFiles),
        // A new parse may move the first mention, so the ledger starts over with the blocks.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [props.savedFiles, props.sessionId, props.messageId, inheritedSavedFiles, blocks],
    );

    const markdownCopyV2 = useSetting('markdownCopyV2');
    const selectable = Platform.OS === 'web' || !(markdownCopyV2 || props.externalCopyHandler);
    const router = useRouter();
    const [fileLinkMenu, setFileLinkMenu] = React.useState<FileLinkContextMenuState | null>(null);

    const resolveRelPath = React.useCallback((filePath: string) => {
        if (!props.sessionId) return filePath;
        const root = storage?.getState?.()?.sessions?.[props.sessionId]?.metadata?.path;
        return toSessionRelativePath(filePath, root);
    }, [props.sessionId]);

    const handleLinkPress = React.useCallback((url: string, event?: any) => {
        const savedId = currentSavedFileId(url);
        if (savedId) { openSavedFile(savedId); return; }
        if (isHttpMarkdownLink(url)) {
            void openExternalUrl(url);
            return;
        }
        const image = parseMarkdownImageSource(url);
        if (props.sessionId && image?.kind === 'file') {
            void openFileReference(props.sessionId, image.path);
            return;
        }
        const reference = parseFileReference(url);
        if (!reference) return;
        if (props.sessionId) {
            const relPath = resolveRelPath(reference.path);
            if (Platform.OS === 'web' && event && isNewTabGesture(event)) {
                event.preventDefault?.();
                event.stopPropagation?.();
                openSessionFileInNewTab(props.sessionId, relPath, {
                    mode: reference.line ? 'code' : 'preview',
                    line: reference.line,
                });
                return;
            }
            // HTML links open directly in the right-side stage in one click on wide desktop.
            if (Platform.OS === 'web' && isHtmlFilePath(reference.path) && !reference.line) {
                if (openInActiveStage(relPath, props.sessionId)) {
                    return;
                }
            }
            chooseSessionFile({ sessionId: props.sessionId, path: reference.path, line: reference.line });
        } else {
            void openFileReference(undefined, reference.path, reference.line);
        }
    }, [props.sessionId, resolveRelPath]);

    const handleFileLinkContextMenu = React.useCallback((url: string, event: any) => {
        if (Platform.OS !== 'web' || !props.sessionId) return;
        if (currentSavedFileId(url) || isHttpMarkdownLink(url)) return;
        const reference = parseFileReference(url);
        if (!reference) return;
        event?.preventDefault?.();
        event?.stopPropagation?.();
        setFileLinkMenu({
            x: typeof event?.clientX === 'number' ? event.clientX : 120,
            y: typeof event?.clientY === 'number' ? event.clientY : 120,
            path: reference.path,
            line: reference.line,
            isHtml: isHtmlFilePath(reference.path),
        });
    }, [props.sessionId]);

    const linkWebHandlers = React.useMemo<MarkdownLinkWebHandlers>(() => ({
        sessionId: props.sessionId,
        onFileLinkClick: handleLinkPress,
        onFileLinkContextMenu: handleFileLinkContextMenu,
    }), [props.sessionId, handleLinkPress, handleFileLinkContextMenu]);

    const fileLinkMenuActions = React.useMemo<FileLinkContextAction[]>(() => {
        if (!fileLinkMenu || !props.sessionId) return [];
        const zh = isChineseLanguage();
        const sessionId = props.sessionId;
        const relPath = resolveRelPath(fileLinkMenu.path);
        const stageAvailable = hasActiveStageForSession(sessionId);
        const previewMode: 'preview' | 'code' = fileLinkMenu.line ? 'code' : 'preview';
        const actions: FileLinkContextAction[] = [
            {
                key: 'stage-preview',
                icon: stageAvailable ? 'browsers-outline' : 'eye-outline',
                label: stageAvailable
                    ? (fileLinkMenu.isHtml ? (zh ? '右侧直接渲染预览' : 'Render in side stage') : (zh ? '在右侧打开' : 'Open in side stage'))
                    : (zh ? '应用内预览' : 'Preview in app'),
                onPress: () => {
                    if (stageAvailable && !fileLinkMenu.line) {
                        openInActiveStage(relPath, sessionId);
                    } else {
                        void openFileReference(sessionId, fileLinkMenu.path, fileLinkMenu.line);
                    }
                },
            },
        ];
        if (canOpenSessionFileExternally()) {
            const inTauri = isTauri();
            actions.push({
                key: 'new-tab',
                icon: 'open-outline',
                label: inTauri
                    ? (zh ? '在外部浏览器打开预览' : 'Open preview in browser')
                    : (zh ? '新标签页打开预览' : 'Open preview in new tab'),
                onPress: () => {
                    openSessionFileInNewTab(sessionId, relPath, { mode: previewMode, line: fileLinkMenu.line });
                },
            });
        }
        actions.push(
            {
                key: 'copy-preview-link',
                icon: 'link-outline',
                label: zh ? '复制预览链接' : 'Copy preview link',
                onPress: () => {
                    void copySessionFilePreviewLink(sessionId, relPath, { mode: previewMode, line: fileLinkMenu.line }).then((ok) => {
                        if (ok) showToast(zh ? '已复制预览链接' : 'Preview link copied');
                    });
                },
            },
            {
                key: 'copy-path',
                icon: 'copy-outline',
                label: zh ? '复制文件路径' : 'Copy file path',
                onPress: () => {
                    void Clipboard.setStringAsync(fileLinkMenu.path).then(() => {
                        showToast(t('codeReader.copiedPath'));
                    });
                },
            },
            {
                key: 'more',
                icon: 'ellipsis-horizontal-outline',
                label: zh ? '更多操作…' : 'More actions…',
                onPress: () => {
                    chooseSessionFile({ sessionId, path: fileLinkMenu.path, line: fileLinkMenu.line });
                },
            },
        );
        return actions;
    }, [fileLinkMenu, props.sessionId, resolveRelPath]);

    const handleLongPress = React.useCallback(() => {
        try {
            const textId = storeTempText(props.markdown);
            router.push(`/text-selection?textId=${textId}`);
        } catch (error) {
            console.error('Error storing text for selection:', error);
            Modal.alert('Error', 'Failed to open text selection. Please try again.');
        }
    }, [props.markdown, router]);

    const renderContent = () => {
        return (
            <TurnSavedFilesContext.Provider value={turnSavedFiles}>
            <MarkdownLinkWebContext.Provider value={linkWebHandlers}>
            <View {...{ dataSet: { lmcProse: props.presentation ?? 'prose' } }} style={{ width: '100%', minWidth: 0 }}>
                {blocks.map((block, index) => {
                    const first = index === 0;
                    const last = index === blocks.length - 1;
                    if (block.type === 'text') {
                        return <RenderTextBlock spans={block.content} key={index} first={first} last={last} selectable={selectable} onLinkPress={handleLinkPress} />;
                    } else if (block.type === 'header') {
                        return <RenderHeaderBlock level={block.level} spans={block.content} key={index} first={first} last={last} selectable={selectable} onLinkPress={handleLinkPress} />;
                    } else if (block.type === 'horizontal-rule') {
                        return <View {...{ dataSet: { lmcBlock: 'rule' } }} style={[style.horizontalRule, first && style.first, last && style.last]} key={index} />;
                    } else if (block.type === 'quote') {
                        return <RenderQuoteCard key={index} first={first} last={last} source={{ kind: 'quote', content: block.content }}
                            sessionId={props.sessionId} presentation={props.presentation} imageExport={props.imageExport} nested={props.insideQuoteCard} externalCopyHandler={props.externalCopyHandler || markdownCopyV2}
                            allowInteractive={props.allowInteractive} allowRecommendations={props.allowRecommendations} allowHtmlImg={props.allowHtmlImg} allowTones={props.allowTones} />;
                    } else if (block.type === 'callout') {
                        return <RenderQuoteCard key={index} first={first} last={last}
                            source={{ kind: 'callout', callout: block.kind, title: block.title, label: block.title || CALLOUT_PALETTE[block.kind].defaultLabel, content: block.content }}
                            sessionId={props.sessionId} presentation={props.presentation} imageExport={props.imageExport} nested={props.insideQuoteCard} externalCopyHandler={props.externalCopyHandler || markdownCopyV2}
                            allowInteractive={props.allowInteractive} allowRecommendations={props.allowRecommendations} allowHtmlImg={props.allowHtmlImg} allowTones={props.allowTones} />;
                    } else if (block.type === 'list') {
                        return <RenderListBlock items={block.items} sessionId={props.sessionId} key={index} first={first} last={last} selectable={selectable} onLinkPress={handleLinkPress} />;
                    } else if (block.type === 'numbered-list') {
                        return <RenderNumberedListBlock items={block.items} sessionId={props.sessionId} key={index} first={first} last={last} selectable={selectable} onLinkPress={handleLinkPress} />;
                    } else if (block.type === 'code-block') {
                        return <RenderCodeBlock content={block.content} language={block.language} key={index} first={first} last={last} selectable={selectable} />;
                    } else if (block.type === 'mermaid') {
                        return <MermaidRenderer content={block.content} key={index} />;
                    } else if (block.type === 'math') {
                        return <MathBlock content={block.content} first={first} last={last} selectable={selectable} imageExport={props.imageExport} key={index} />;
                    } else if (block.type === 'interactive') {
                        return props.imageExport ? <Text key={index} style={style.text}>{t('lmc.savedFiles.interactiveInOriginal')}</Text> : <InteractiveBlock block={block} sessionId={props.sessionId} key={index} />;
                    } else if (block.type === 'marketplace-recommend') {
                        return <MarketplaceRecommendCard key={index} items={block.items} imageExport={props.imageExport} />;
                    } else if (block.type === 'options' || block.type === 'followups') {
                        return <RenderOptionsBlock items={block.items} key={index} first={first} last={last} selectable={selectable} onOptionPress={props.onOptionPress} />;
                    } else if (block.type === 'table') {
                        return <RenderTableBlock headers={block.headers} rows={block.rows} alignments={block.alignments} onLinkPress={handleLinkPress} selectable={selectable} key={index} first={first} last={last} />;
                    } else if (block.type === 'image') {
                        return <RenderImageBlock url={block.url} alt={block.alt} fromLink={block.fromLink} selectable={selectable} onLinkPress={handleLinkPress} sessionId={props.sessionId} key={index} first={first} last={last} />;
                    } else if (block.type === 'details') {
                        return <RenderDetailsBlock block={block} forceExpanded={props.imageExport} key={index} first={first} last={last} selectable={selectable} onLinkPress={handleLinkPress}>
                            <MarkdownView imageExport={props.imageExport} markdown={block.content} sessionId={props.sessionId} presentation={props.presentation} inferOptions={props.inferOptions} onOptionPress={props.onOptionPress} externalCopyHandler={props.externalCopyHandler || markdownCopyV2} insideQuoteCard={props.insideQuoteCard} allowInteractive={props.allowInteractive} allowRecommendations={props.allowRecommendations} allowHtmlImg={props.allowHtmlImg} allowTones={props.allowTones} />
                        </RenderDetailsBlock>;
                    } else {
                        return null;
                    }
                }).map((block, index) => <GalleryPlace key={index} at={index}>{block}</GalleryPlace>)}
            </View>
            {Platform.OS === 'web' && !props.imageExport ? (
                <FileLinkContextMenu
                    state={fileLinkMenu}
                    actions={fileLinkMenuActions}
                    onClose={() => setFileLinkMenu(null)}
                />
            ) : null}
            </MarkdownLinkWebContext.Provider>
            </TurnSavedFilesContext.Provider>
        );
    };

    if (props.imageExport) {
        return <ChatSearchHighlightResetProvider>{renderContent()}</ChatSearchHighlightResetProvider>;
    }

    if (props.externalCopyHandler || !markdownCopyV2 || Platform.OS === 'web') {
        return renderContent();
    }

    const longPressGesture = Gesture.LongPress()
        .minDuration(500)
        .onStart(() => {
            handleLongPress();
        })
        .runOnJS(true);

    return (
        <GestureDetector gesture={longPressGesture}>
            <View style={{ width: '100%' }}>
                {renderContent()}
            </View>
        </GestureDetector>
    );
});

type RenderSpanProps = {
    spans: MarkdownSpan[];
    baseStyle?: any;
    selectable: boolean;
    onLinkPress: (url: string) => void;
};

const CALLOUT_PALETTE: Record<CalloutKind, {
    icon: keyof typeof Ionicons.glyphMap;
    defaultLabel: string;
    lightColor: string;
    darkColor: string;
    lightBg: string;
    darkBg: string;
}> = {
    note: {
        icon: 'information-circle-outline',
        defaultLabel: 'Note',
        lightColor: '#2563EB',
        darkColor: '#60A5FA',
        lightBg: 'rgba(37, 99, 235, 0.06)',
        darkBg: 'rgba(96, 165, 250, 0.1)',
    },
    tip: {
        icon: 'bulb-outline',
        defaultLabel: 'Tip',
        lightColor: '#059669',
        darkColor: '#34D399',
        lightBg: 'rgba(5, 150, 105, 0.06)',
        darkBg: 'rgba(52, 211, 153, 0.1)',
    },
    important: {
        icon: 'sparkles-outline',
        defaultLabel: 'Important',
        lightColor: '#7C3AED',
        darkColor: '#A78BFA',
        lightBg: 'rgba(124, 58, 237, 0.06)',
        darkBg: 'rgba(167, 139, 250, 0.1)',
    },
    warning: {
        icon: 'warning-outline',
        defaultLabel: 'Warning',
        lightColor: '#D97706',
        darkColor: '#FBBF24',
        lightBg: 'rgba(217, 119, 6, 0.07)',
        darkBg: 'rgba(251, 191, 36, 0.1)',
    },
    caution: {
        icon: 'alert-circle-outline',
        defaultLabel: 'Caution',
        lightColor: '#DC2626',
        darkColor: '#F87171',
        lightBg: 'rgba(220, 38, 38, 0.06)',
        darkBg: 'rgba(248, 113, 113, 0.1)',
    },
};

/**
 * A quote or callout. The wrapper carries the block's margins and the copy bar, so the bar can hang
 * above the card; the card inside has none and is what an exported picture shows.
 */
function RenderQuoteCard(props: {
    source: QuoteSource;
    first: boolean;
    last: boolean;
    sessionId?: string;
    presentation?: 'prose' | 'plain';
    imageExport?: boolean;
    /** Inside another card, whose bar already covers this one. */
    nested?: boolean;
    externalCopyHandler?: boolean;
    allowInteractive?: boolean;
    allowRecommendations?: boolean;
    allowHtmlImg?: boolean;
    allowTones?: boolean;
}) {
    const { source, sessionId, presentation } = props;
    const split = React.useMemo(
        () => (source.kind === 'quote' ? splitQuoteMetaCaption(source.content) : { caption: null, body: source.content }),
        [source],
    );
    const card = (imageExport: boolean) => {
        const body = split.body ? (
            <MarkdownView
                insideQuoteCard
                imageExport={imageExport}
                markdown={split.body}
                sessionId={sessionId}
                presentation={presentation}
                externalCopyHandler={props.externalCopyHandler}
                allowInteractive={props.allowInteractive}
                allowRecommendations={props.allowRecommendations}
                allowHtmlImg={props.allowHtmlImg}
                allowTones={props.allowTones}
            />
        ) : null;
        return source.kind === 'quote'
            ? (
                <View {...{ dataSet: { lmcBlock: 'quote' } }} style={style.quote}>
                    {split.caption && !imageExport ? (
                        <View testID="quote-meta-caption" style={style.quoteMetaCaptionRow}>
                            <Text selectable={false} style={style.quoteMetaCaptionText}>
                                {split.caption}
                            </Text>
                        </View>
                    ) : null}
                    {body}
                </View>
            )
            : <CalloutCard kind={source.callout} label={source.label}>{body}</CalloutCard>;
    };
    // The picture is drawn inside the same prose scope, so it follows the reader's reading style.
    const actions = useQuoteActions(source, !props.imageExport && !props.nested, () => (
        <ChatSearchHighlightResetProvider>
            <View {...{ dataSet: { lmcProse: presentation ?? 'prose' } }}>
                <View {...{ dataSet: { lmcQuoteWrap: source.kind } }}>{card(true)}</View>
            </View>
        </ChatSearchHighlightResetProvider>
    ));
    const [width, setWidth] = React.useState(0);
    return (
        <View
            ref={actions.ref}
            onLayout={(event) => {
                const next = Math.floor(event.nativeEvent.layout.width);
                if (next > 0) setWidth((prev) => (Math.abs(prev - next) >= 1 ? next : prev));
            }}
            {...{ dataSet: { lmcQuoteWrap: source.kind } }}
            style={[style.quoteWrap, props.first && style.first, props.last && style.last]}
            {...actions.wrapProps}
        >
            {card(Boolean(props.imageExport))}
            {actions.shown && <CopyActionBar items={actions.items} touch={actions.touch} containerWidth={width} wrap />}
            {actions.portal}
        </View>
    );
}

function CalloutCard(props: { kind: CalloutKind; label: string; children: React.ReactNode }) {
    const { theme } = useUnistyles();
    const spec = CALLOUT_PALETTE[props.kind];
    const accent = theme.dark ? spec.darkColor : spec.lightColor;
    const bg = theme.dark ? spec.darkBg : spec.lightBg;
    return (
        <View
            {...{ dataSet: { lmcBlock: 'callout', lmcCallout: props.kind } }}
            style={[
                style.callout,
                { borderColor: `${accent}33`, backgroundColor: bg },
            ]}
        >
            <View style={style.calloutHeader}>
                <Ionicons accessible={false} name={spec.icon} size={17} color={accent} />
                <Text style={[style.calloutTitle, { color: accent }]}><ChatSearchHighlightText text={props.label} /></Text>
            </View>
            {props.children ? <View style={style.calloutBody}>{props.children}</View> : null}
        </View>
    );
}

function RenderDetailsBlock({ block, children, forceExpanded, first, last, selectable, onLinkPress }: {
    forceExpanded?: boolean;
    block: Extract<MarkdownBlock, { type: 'details' }>;
    first: boolean;
    last: boolean;
    selectable: boolean;
    onLinkPress: (url: string) => void;
    children: React.ReactNode;
}) {
    const [userExpanded, setExpanded] = React.useState(block.open);
    const expanded = forceExpanded || userExpanded;
    const { theme } = useUnistyles();
    const label = block.summary.map(span => span.text).join('') || t('profile.details');
    return (
        <View style={[style.details, first && style.first, last && style.last]}>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ expanded }}
                aria-expanded={expanded}
                onPress={() => setExpanded(value => !value)}
                style={({ pressed }) => [
                    style.detailsSummary,
                    expanded
                        ? { borderTopLeftRadius: 9, borderTopRightRadius: 9, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
                        : { borderRadius: 9 },
                    pressed && { opacity: 0.7 },
                ]}
            >
                <SmoothChevron expanded={expanded} mode="forward-down" size={16} color={theme.colors.textSecondary} />
                <Text style={style.detailsTitle}>
                    {block.summary.length ? (
                        <RenderSpans spans={block.summary} baseStyle={style.detailsTitle} selectable={selectable} onLinkPress={onLinkPress} />
                    ) : label}
                </Text>
            </Pressable>
            <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                <View style={style.detailsBody}>{children}</View>
            </SmoothCollapsible>
        </View>
    );
}

/** The cards for published files a block names for the first time in its message. `row` tells apart rows of one list. */
function PromotedSavedFiles({ files, row = 0 }: { files: SavedFileMeta[]; row?: number }) {
    const { source } = useTurnSavedFiles();
    if (files.length === 0) return null;
    return <>{files.map((file, index) => <GalleryPlace key={file.id} at={[row, 0, index]}><SavedFileCard inline id={file.id} name={file.name} size={file.size} {...source} /></GalleryPlace>)}</>;
}

function RenderTextBlock(props: { spans: MarkdownSpan[], first: boolean, last: boolean, selectable: boolean, onLinkPress: (url: string) => void }) {
    const saved = useTurnSavedFiles();
    // A line that is only a link to a published file becomes that file's card, once.
    const only = singleLinkOnlySavedFile(props.spans, saved.files);
    if (only && saved.claim(only.id)) {
        return <PromotedSavedFiles files={[only]} />;
    }
    const promoted = only ? [] : extractSavedFilesFromSpans(props.spans, saved.files).filter((file) => saved.claim(file.id));
    return (
        <>
            <Text
                {...{ dataSet: { lmcBlock: 'paragraph' } }}
                selectable={props.selectable}
                style={[style.text, props.first && style.first, props.last && style.last]}
            >
                <RenderSpans spans={props.spans} baseStyle={style.text} selectable={props.selectable} onLinkPress={props.onLinkPress} />
            </Text>
            <PromotedSavedFiles files={promoted} />
        </>
    );
}

function RenderHeaderBlock(props: { level: 1 | 2 | 3 | 4 | 5 | 6, spans: MarkdownSpan[], first: boolean, last: boolean, selectable: boolean, onLinkPress: (url: string) => void }) {
    const s = (style as any)[`header${props.level}`];
    const headerStyle = [style.header, s, props.first && style.first, props.last && style.last];
    const saved = useTurnSavedFiles();
    const promoted = extractSavedFilesFromSpans(props.spans, saved.files).filter((file) => saved.claim(file.id));
    return (
        <>
        <Text
            accessibilityRole="header"
            aria-level={props.level}
            {...{ dataSet: { lmcHeading: String(props.level) } }}
            selectable={props.selectable}
            style={headerStyle}
        >
            <RenderSpans spans={props.spans} baseStyle={headerStyle} selectable={props.selectable} onLinkPress={props.onLinkPress} />
        </Text>
        <PromotedSavedFiles files={promoted} />
        </>
    );
}

const BULLETS = ['•', '◦', '▪'] as const;

function RenderTaskMarker(props: { checked: boolean }) {
    const { theme } = useUnistyles();
    return (
        <View style={style.taskMarkerWrap}>
            <Ionicons
                accessible={false}
                name={props.checked ? 'checkbox' : 'square-outline'}
                size={17}
                color={props.checked ? theme.colors.success : theme.colors.textSecondary}
            />
        </View>
    );
}

/**
 * For each list row: the file cards it draws, whether a card stands in for a bare link, and which
 * of its link previews would only repeat a card.
 */
function useListSavedFilePlans(items: Array<{ spans: MarkdownSpan[] }>) {
    const saved = useTurnSavedFiles();
    return items.map((item, index) => {
        const only = singleLinkOnlySavedFile(item.spans, saved.files);
        const promoted = only
            ? (saved.claim(only.id, index) ? [only] : [])
            : extractSavedFilesFromSpans(item.spans, saved.files).filter((file) => saved.claim(file.id, index));
        const named = new Set(extractSavedFilesFromSpans(item.spans, saved.files).map((file) => file.id));
        return {
            promoted,
            // The card replaces the bare link; a file whose card is already above keeps its quiet link.
            cardOnly: Boolean(only) && promoted.length > 0,
            skipImage: (url: string) => {
                const id = currentSavedFileId(url);
                return Boolean(id && named.has(id));
            },
        };
    });
}

function RenderListBlock(props: { items: MarkdownListItem[], sessionId?: string, first: boolean, last: boolean, selectable: boolean, onLinkPress: (url: string) => void }) {
    const listStyle = [style.text, style.list];
    const plans = useListSavedFilePlans(props.items);
    return (
        <View {...{ dataSet: { lmcBlock: 'list' } }} style={[style.listContainer, props.first && style.first, props.last && style.last]}>
            {props.items.map((item, index) => (
                <View
                    key={index}
                    {...{
                        dataSet: {
                            lmcListItem: 'true',
                            lmcListDepth: String(item.depth),
                            lmcListKind: item.checked !== undefined
                                ? (item.checked ? 'task-checked' : 'task-unchecked')
                                : (item.number !== undefined ? 'ol' : 'ul'),
                        },
                    }}
                    style={[style.listRow, { paddingLeft: item.depth * 20 }]}
                >
                    {item.checked !== undefined ? (
                        <RenderTaskMarker checked={item.checked} />
                    ) : item.number !== undefined ? (
                        <Text {...{ dataSet: { lmcListText: 'marker' } }} selectable={false} style={[listStyle, style.listMarkerNumber]}>{item.number}.</Text>
                    ) : (
                        <Text {...{ dataSet: { lmcListText: 'marker' } }} selectable={false} style={[listStyle, style.listMarkerBullet]}>{BULLETS[Math.min(item.depth, BULLETS.length - 1)]}</Text>
                    )}
                    <View style={style.listContentCol}>
                        {item.spans.length > 0 && !plans[index].cardOnly && (
                            <Text
                                {...{ dataSet: { lmcListText: 'body' } }}
                                selectable={props.selectable}
                                style={[listStyle, style.listBody, item.checked && style.taskCheckedBody]}
                            >
                                <RenderSpans spans={item.spans} baseStyle={listStyle} selectable={props.selectable} onLinkPress={props.onLinkPress} />
                            </Text>
                        )}
                        <PromotedSavedFiles files={plans[index].promoted} row={index} />
                        {item.images && item.images.length > 0 && item.images.map((img, imgIndex) => plans[index].skipImage(img.url) ? null : (
                            <GalleryPlace key={`li-img-${imgIndex}`} at={[index, 1, imgIndex]}>
                                <RenderImageBlock
                                    url={img.url}
                                    alt={img.alt}
                                    fromLink={img.fromLink}
                                    selectable={props.selectable}
                                    onLinkPress={props.onLinkPress}
                                    sessionId={props.sessionId}
                                    first={item.spans.length === 0 && imgIndex === 0}
                                    last={imgIndex === item.images!.length - 1}
                                    compact
                                />
                            </GalleryPlace>
                        ))}
                    </View>
                </View>
            ))}
        </View>
    );
}

function RenderNumberedListBlock(props: { items: MarkdownNumberedListItem[], sessionId?: string, first: boolean, last: boolean, selectable: boolean, onLinkPress: (url: string) => void }) {
    const listStyle = [style.text, style.list];
    const plans = useListSavedFilePlans(props.items);
    return (
        <View {...{ dataSet: { lmcBlock: 'list' } }} style={[style.listContainer, props.first && style.first, props.last && style.last]}>
            {props.items.map((item, index) => (
                <View
                    key={index}
                    {...{
                        dataSet: {
                            lmcListItem: 'true',
                            lmcListDepth: String(item.depth),
                            lmcListKind: item.checked !== undefined
                                ? (item.checked ? 'task-checked' : 'task-unchecked')
                                : (item.bullet ? 'ul' : 'ol'),
                        },
                    }}
                    style={[style.listRow, { paddingLeft: item.depth * 20 }]}
                >
                    {item.checked !== undefined ? (
                        <RenderTaskMarker checked={item.checked} />
                    ) : item.bullet ? (
                        <Text {...{ dataSet: { lmcListText: 'marker' } }} selectable={false} style={[listStyle, style.listMarkerBullet]}>{BULLETS[Math.min(item.depth, BULLETS.length - 1)]}</Text>
                    ) : (
                        <Text {...{ dataSet: { lmcListText: 'marker' } }} selectable={false} style={[listStyle, style.listMarkerNumber]}>{item.number}.</Text>
                    )}
                    <View style={style.listContentCol}>
                        {item.spans.length > 0 && !plans[index].cardOnly && (
                            <Text
                                {...{ dataSet: { lmcListText: 'body' } }}
                                selectable={props.selectable}
                                style={[listStyle, style.listBody, item.checked && style.taskCheckedBody]}
                            >
                                <RenderSpans spans={item.spans} baseStyle={listStyle} selectable={props.selectable} onLinkPress={props.onLinkPress} />
                            </Text>
                        )}
                        <PromotedSavedFiles files={plans[index].promoted} row={index} />
                        {item.images && item.images.length > 0 && item.images.map((img, imgIndex) => plans[index].skipImage(img.url) ? null : (
                            <GalleryPlace key={`oli-img-${imgIndex}`} at={[index, 1, imgIndex]}>
                                <RenderImageBlock
                                    url={img.url}
                                    alt={img.alt}
                                    fromLink={img.fromLink}
                                    selectable={props.selectable}
                                    onLinkPress={props.onLinkPress}
                                    sessionId={props.sessionId}
                                    first={item.spans.length === 0 && imgIndex === 0}
                                    last={imgIndex === item.images!.length - 1}
                                    compact
                                />
                            </GalleryPlace>
                        ))}
                    </View>
                </View>
            ))}
        </View>
    );
}

function RenderCodeBlock(props: { content: string, language: string | null, first: boolean, last: boolean, selectable: boolean }) {
    const [copied, setCopied] = React.useState(false);
    const [wrap, setWrap] = React.useState(false);
    const zh = isChineseLanguage(getCurrentLanguage());
    const wrapLabel = zh ? '自动换行' : 'Wrap lines';
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const { theme } = useUnistyles();

    React.useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current);
    }, []);

    const copyCode = React.useCallback(async () => {
        try {
            await Clipboard.setStringAsync(props.content);
            setCopied(true);
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => setCopied(false), 1600);
        } catch (error) {
            console.error('Failed to copy code:', error);
            Modal.alert(t('common.error'), t('markdown.copyFailed'), [{ text: t('common.ok'), style: 'cancel' }]);
        }
    }, [props.content]);

    return (
        <View
            {...{ dataSet: { lmcBlock: 'code', lmcCodeLang: props.language ? props.language.toLowerCase() : '' } }}
            style={[style.codeBlock, props.first && style.first, props.last && style.last]}
        >
            <View {...{ dataSet: { lmcCodeHeader: 'true' } }} style={style.codeHeader}>
                <View style={style.codeTitle}>
                    <Ionicons accessible={false} name="code-slash-outline" size={14} color={theme.colors.textSecondary} />
                    <Text selectable={false} numberOfLines={1} style={style.codeLanguage}>
                        {props.language ? props.language.toLowerCase() : zh ? '纯文本' : 'Plain text'}
                    </Text>
                </View>
                <View {...{ dataSet: { imageExportIgnore: 'true' } }} style={style.codeActions}>
                    <Pressable
                        testID="markdown-code-wrap"
                        accessibilityRole="button"
                        accessibilityLabel={wrapLabel}
                        accessibilityState={{ selected: wrap }}
                        style={({ pressed }) => [style.copyButton, wrap && style.wrapButtonOn, pressed && { opacity: 0.72 }]}
                        onPress={() => setWrap((value) => !value)}
                    >
                        <Ionicons accessible={false} name="return-down-back-outline" size={14} color={wrap ? theme.colors.text : theme.colors.textSecondary} />
                    </Pressable>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('common.copy')}
                        style={({ pressed }) => [style.copyButton, copied && style.copyButtonDone, pressed && { opacity: 0.72 }]}
                        onPress={copyCode}
                    >
                        <View key={copied ? 'done' : 'copy'} {...(Platform.OS === 'web' && copied ? { dataSet: { yulorGlyphIn: 'check' } } : {})}>
                            <Ionicons
                                accessible={false}
                                name={copied ? 'checkmark' : 'copy-outline'}
                                size={13}
                                color={copied ? theme.colors.success : theme.colors.textSecondary}
                            />
                        </View>
                        <Text selectable={false} style={[style.copyButtonText, copied && { color: theme.colors.success }]}>
                            {copied ? t('markdown.copiedMark') : t('common.copy')}
                        </Text>
                    </Pressable>
                </View>
            </View>
            {wrap ? (
                <View testID="markdown-code-wrapped" {...{ dataSet: { lmcCodeBody: 'true' } }} style={style.codeWrapped}>
                    <SimpleSyntaxHighlighter code={props.content} language={props.language} selectable={props.selectable} />
                </View>
            ) : (
                <HorizontalScrollView
                    contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 14 }}
                >
                    <View {...{ dataSet: { lmcCodeBody: 'true' } }}>
                        <SimpleSyntaxHighlighter
                            code={props.content}
                            language={props.language}
                            selectable={props.selectable}
                        />
                    </View>
                </HorizontalScrollView>
            )}
        </View>
    );
}

type RenderImageBlockProps = { url: string, alt: string, sessionId?: string, first: boolean, last: boolean, compact?: boolean, fromLink?: boolean, selectable?: boolean, onLinkPress?: (url: string) => void };

/** A published file of this message is drawn as its one card, not as a second, separate picture. */
function RenderImageBlock(props: RenderImageBlockProps) {
    const saved = useTurnSavedFiles();
    const savedId = saved.files ? currentSavedFileId(props.url) : null;
    const file = savedId ? saved.files?.get(savedId) : undefined;
    if (file) {
        return saved.claim(file.id) ? <SavedFileCard inline id={file.id} name={file.name} size={file.size} {...saved.source} /> : null;
    }
    return <RenderMarkdownImage {...props} />;
}

function RenderMarkdownImage(props: RenderImageBlockProps) {
    const accessibleLabel = props.alt || 'Markdown image';
    const image = useMarkdownImage(props.url, props.sessionId);
    const displayUri = useWebCopyableImageUri(image.uri);
    const gallery = useGalleryImage(props.sessionId, image.uri, accessibleLabel);
    const savedId = React.useMemo(() => currentSavedFileId(props.url), [props.url]);
    const isWebReady = Platform.OS === 'web' && Boolean(image.uri) && image.status === 'ready';
    const showCopyOverlay = isWebReady && canCopyImageToClipboard();
    const [copied, setCopied] = React.useState(false);
    const copyResetRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    React.useEffect(() => () => {
        if (copyResetRef.current) clearTimeout(copyResetRef.current);
    }, []);

    const handleCopyImage = React.useCallback(() => {
        if (!image.uri) return;
        void copyImageUriToClipboard(image.uri).then(
            () => {
                setCopied(true);
                showToast(t('markdown.tableImageCopied'));
                if (copyResetRef.current) clearTimeout(copyResetRef.current);
                copyResetRef.current = setTimeout(() => setCopied(false), 1800);
            },
            () => {
                showToast(t('markdown.copyFailed'), 'error');
            },
        );
    }, [image.uri]);

    // Link-promoted previews are progressive enhancements:
    // - Inside list items (`compact`), the clickable link is already rendered above, so omit
    //   broken/unsupported/loading placeholder boxes instead of cluttering prose with error cards.
    // - For standalone link lines, fall back cleanly to a clickable link when previewing fails.
    if (props.fromLink && props.compact && (image.status !== 'ready' || !image.uri)) {
        return null;
    }
    if (props.fromLink && !props.compact && (image.status === 'unsupported' || image.status === 'failed')) {
        return (
            <RenderTextBlock
                spans={[{ styles: [], text: props.alt || props.url, url: props.url }]}
                first={props.first}
                last={props.last}
                selectable={props.selectable ?? true}
                onLinkPress={props.onLinkPress ?? (() => {})}
            />
        );
    }

    return (
        <View style={[style.imageBlock, props.compact && style.imageBlockCompact, props.first && style.first, props.last && style.last]}>
            <View
                {...(showCopyOverlay ? { dataSet: { yulorActionHost: 'true' } } : {})}
                style={[style.image, { height: 'auto', minHeight: 0 }]}
            >
                {(image.uri || image.status === 'loading') && <GeneratedImageCard uri={displayUri ?? image.uri} maxHeight={props.compact ? 280 : 420}>
                {image.uri && <Pressable accessibilityRole="button" accessibilityLabel={accessibleLabel}
                    onPress={() => openImagePreview(image.uri!, accessibleLabel, ...gallery())}
                    style={{ borderRadius: 12, width: '100%', height: '100%' }}>
                    {Platform.OS === 'web' ? (
                        // Native <img> with a ref-counted blob: URL avoids RNW <Image>'s duplicate
                        // CSS background-image copy and lets right-click "Copy image" paste cleanly
                        // into desktop chat apps instead of saving a raw data-URI .txt file.
                        <img
                            src={displayUri ?? image.uri}
                            alt={accessibleLabel}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            onError={image.onError}
                            style={{
                                maxWidth: '100%',
                                maxHeight: props.compact ? 280 : 420,
                                width: '100%',
                                height: '100%',
                                objectFit: 'contain',
                                display: 'block',
                                borderRadius: 11,
                            }}
                        />
                    ) : (
                        <Image
                            source={{ uri: image.uri }}
                            style={{ width: '100%', height: '100%' }}
                            accessibilityLabel={accessibleLabel}
                            resizeMode="contain"
                            onError={image.onError}
                        />
                    )}
                </Pressable>}
                </GeneratedImageCard>}
                {showCopyOverlay && (
                    <View
                        {...{ dataSet: { yulorActionReveal: 'true', imageExportIgnore: 'true', lmcCopyIgnore: 'true' } }}
                        style={style.imageCopyOverlay}
                    >
                        <Pressable
                            testID="markdown-image-copy"
                            accessibilityRole="button"
                            accessibilityLabel={copied ? t('markdown.tableImageCopied') : t('markdown.copyImage')}
                            onPress={handleCopyImage}
                            style={({ pressed }) => [style.imageCopyButton, pressed && style.imageCopyButtonPressed]}
                        >
                            <Ionicons name={copied ? 'checkmark-outline' : 'copy-outline'} size={13} color="#ffffff" />
                            <Text style={style.imageCopyButtonText}>{copied ? t('markdown.tableImageCopied') : t('markdown.copyImage')}</Text>
                        </Pressable>
                    </View>
                )}
                {image.status === 'loading' && <ActivityIndicator style={{ position: 'absolute' }} accessibilityLabel={t('common.loading')} />}
                {image.status === 'failed' && <Pressable accessibilityRole="button" onPress={image.retry} style={{ borderRadius: 8, padding: 12 }}>
                    <Text style={style.imageCaption}>{t('common.retry')}</Text>
                </Pressable>}
                {image.status === 'unsupported' && (savedId
                    ? <Pressable accessibilityRole="button" onPress={() => openSavedFile(savedId)} style={{ borderRadius: 8, padding: 16 }}>
                        <Text style={[style.imageCaption, style.link]}>{t('lmc.savedFiles.notAnImageViewSaved')}</Text>
                    </Pressable>
                    : <Text style={[style.imageCaption, { padding: 16 }]}>{t('lmc.resources.unsupported')}</Text>)}
            </View>
            {props.alt ? (
                <Text style={style.imageCaption}><ChatSearchHighlightText text={props.alt} /></Text>
            ) : null}
        </View>
    );
}

let nextOptionBlockSeq = 0;

function RenderOptionsBlock(props: {
    items: (string | Option)[],
    first: boolean,
    last: boolean,
    selectable: boolean,
    onOptionPress?: (option: Option, context?: OptionPressContext) => boolean | void | Promise<boolean | void>
}) {
    const blockIdRef = React.useRef<string | null>(null);
    if (!blockIdRef.current) {
        nextOptionBlockSeq += 1;
        blockIdRef.current = `opt-${nextOptionBlockSeq}`;
    }
    const [lockState, setLockState] = React.useState<OptionPressLockState>({ selectedIndex: null, inFlight: false });
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const lockRef = React.useRef<ReturnType<typeof createOptionPressLock> | null>(null);
    if (!lockRef.current) {
        lockRef.current = createOptionPressLock((next) => {
            if (mountedRef.current) {
                setLockState(next);
            }
        });
    }
    const isLocked = lockState.inFlight || lockState.selectedIndex !== null;

    return (
        <View style={[style.optionsContainer, props.first && style.first, props.last && style.last]}>
            {props.items.map((item, index) => {
                const option = typeof item === 'string' ? { title: item } : item;
                if (props.onOptionPress) {
                    const isSelected = lockState.selectedIndex === index;
                    const isDimmed = isLocked && !isSelected;
                    return (
                        <Pressable
                            key={index}
                            accessibilityRole="button"
                            accessibilityLabel={option.title}
                            accessibilityHint={option.prompt}
                            accessibilityState={{ disabled: isLocked, selected: isSelected }}
                            disabled={isLocked}
                            style={({ pressed }) => [
                                style.optionPressable,
                                style.optionButton,
                                pressed && !isLocked && style.optionButtonPressed,
                                isSelected && style.optionButtonSelected,
                                isDimmed && style.optionButtonDimmed,
                            ]}
                            onPress={() => {
                                const handler = props.onOptionPress;
                                if (!handler) return;
                                const blockId = blockIdRef.current!;
                                void lockRef.current?.tryTrigger(index, ({ unlock }) =>
                                    handler(option, { blockId, onRejected: unlock }),
                                );
                            }}
                        >
                            <Text selectable={props.selectable} style={style.optionButtonText}><ChatSearchHighlightText text={option.title} selectable={props.selectable} /></Text>
                            {option.prompt && <Text selectable={props.selectable} style={style.optionDescription}><ChatSearchHighlightText text={option.prompt} selectable={props.selectable} /></Text>}
                        </Pressable>
                    );
                } else {
                    return (
                        <View key={index} style={style.optionItem}>
                            <Text selectable={props.selectable} style={style.optionText}><ChatSearchHighlightText text={option.title} selectable={props.selectable} /></Text>
                            {option.prompt && <Text selectable={props.selectable} style={style.optionDescription}><ChatSearchHighlightText text={option.prompt} selectable={props.selectable} /></Text>}
                        </View>
                    );
                }
            })}
        </View>
    );
}

const TONE_STYLE = { accent: 'toneAccent', success: 'toneSuccess', warning: 'toneWarning', danger: 'toneDanger', muted: 'toneMuted' } as const;

function RenderSpans(props: RenderSpanProps) {
    const linkWeb = React.useContext(MarkdownLinkWebContext);
    const savedFiles = React.useContext(TurnSavedFilesContext).files;
    const { query, activeRow } = useChatSearchHighlight();
    const highlighted = query
        ? highlightTextSegments(props.spans.map((span) => ({ text: span.text, searchable: !span.math })), query)
        : null;
    return (<>
        {props.spans.map((span, index) => {
            const isCode = span.styles.includes('code');
            const isBold = span.styles.includes('bold') || span.styles.includes('semibold');
            const isItalic = span.styles.includes('italic');
            const isStrike = span.styles.includes('strikethrough');
            const isUnderline = span.styles.includes('underline');
            const isSmall = span.styles.includes('small');
            const isMark = span.styles.includes('mark');
            const isSup = span.styles.includes('sup');
            const isSub = span.styles.includes('sub');
            const resolvedSpanStyles = [
                ...span.styles.map(s => style[s]),
                ...(isSmall && isCode ? [style.smallCode] : []),
                // Last, so a tone also colours bold, small and code inside it.
                ...(span.tone ? [style[TONE_STYLE[span.tone]]] : []),
            ];
            const baseWebDataSet = {
                ...(isCode ? { lmcInlineCode: 'true' } : {}),
                ...(isBold ? { lmcBold: 'true' } : {}),
                ...(isItalic ? { lmcItalic: 'true' } : {}),
                ...(isStrike ? { lmcStrike: 'true' } : {}),
                ...(isUnderline ? { lmcUnderline: 'true' } : {}),
                ...(isSmall ? { lmcSmall: 'true' } : {}),
                ...(isMark ? { lmcMark: 'true' } : {}),
                ...(isSup ? { lmcSup: 'true' } : {}),
                ...(isSub ? { lmcSub: 'true' } : {}),
            };
            const text = highlighted?.[index].some((part) => part.match)
                ? <SearchHighlightParts parts={highlighted[index]} activeRow={activeRow} selectable={props.selectable} />
                : span.text;
            const contentNode = span.math ? (
                <MathInline
                    content={span.text}
                    displayMode={span.math === 'display'}
                    baseStyle={Platform.OS !== 'web' ? props.baseStyle : undefined}
                    extraStyles={resolvedSpanStyles}
                    selectable={props.selectable}
                />
            ) : text;

            if (span.url) {
                const imageSource = parseMarkdownImageSource(span.url);
                const fileRef = parseFileReference(span.url);
                const isWorkspaceFile = Boolean(
                    linkWeb.sessionId && fileRef !== null && !isHttpMarkdownLink(span.url) && !currentSavedFileId(span.url),
                );
                const followable = isHttpMarkdownLink(span.url) || fileRef !== null
                    || imageSource?.kind === 'file' || imageSource?.kind === 'saved-file';
                // A published file of this message has its card nearby; its name in prose stays a quiet reference.
                const savedRefId = savedFiles ? currentSavedFileId(span.url) : null;
                const isSavedRef = Boolean(savedRefId && savedFiles?.has(savedRefId));
                const webDataSet = {
                    ...baseWebDataSet,
                    ...(isSavedRef ? { lmcSavedFileRef: 'true' } : followable ? { lmcLink: 'true' } : {}),
                    ...(isHttpMarkdownLink(span.url) ? { lmcHref: span.url } : {}),
                };
                const webHandlers = followable && Platform.OS === 'web' ? ({
                    onClick: (e: any) => {
                        if (linkWeb.onFileLinkClick) linkWeb.onFileLinkClick(span.url!, e);
                        else props.onLinkPress(span.url!);
                    },
                    ...(isWorkspaceFile ? {
                        onContextMenu: (e: any) => linkWeb.onFileLinkContextMenu?.(span.url!, e),
                        onMouseDown: (e: any) => {
                            if (e?.button === 1) e.preventDefault?.();
                        },
                        onAuxClick: (e: any) => {
                            if (e?.button === 1) {
                                e.preventDefault?.();
                                if (linkWeb.onFileLinkClick) linkWeb.onFileLinkClick(span.url!, e);
                            }
                        },
                    } : {}),
                } as any) : {};
                return (
                    <Text
                        key={index}
                        {...(Object.keys(webDataSet).length ? { dataSet: webDataSet } : {})}
                        selectable={props.selectable}
                        accessibilityRole={followable ? 'link' : undefined}
                        style={[Platform.OS !== 'web' && props.baseStyle, isSavedRef ? style.savedFileRef : followable && style.link, resolvedSpanStyles]}
                        {...webHandlers}
                        onPress={followable && Platform.OS !== 'web'
                            ? () => props.onLinkPress(span.url!)
                            : undefined}
                    >
                        {contentNode}
                    </Text>
                );
            } else if (span.math) {
                return (
                    <MathInline
                        key={index}
                        content={span.text}
                        displayMode={span.math === 'display'}
                        baseStyle={Platform.OS !== 'web' ? props.baseStyle : undefined}
                        extraStyles={resolvedSpanStyles}
                        selectable={props.selectable}
                    />
                );
            } else {
                return (
                    <Text
                        key={index}
                        {...(Object.keys(baseWebDataSet).length ? { dataSet: baseWebDataSet } : {})}
                        selectable={props.selectable}
                        style={[Platform.OS !== 'web' && props.baseStyle, resolvedSpanStyles]}
                    >
                        {text}
                    </Text>
                );
            }
        })}
    </>);
}

function alignItemsForColumn(align: TableColumnAlignment | undefined): 'flex-start' | 'center' | 'flex-end' {
    if (align === 'center') return 'center';
    if (align === 'right') return 'flex-end';
    return 'flex-start';
}

function textAlignForColumn(align: TableColumnAlignment | undefined): 'left' | 'center' | 'right' {
    return align ?? 'left';
}

function TableGrid(props: {
    headers: MarkdownSpan[][],
    rows: MarkdownSpan[][][],
    alignments?: TableColumnAlignment[],
    onLinkPress: (url: string) => void,
    selectable: boolean,
    columnWidths: number[],
}) {
    const { columnWidths } = props;
    const isLastRow = (rowIndex: number) => rowIndex === props.rows.length - 1;
    return (
    <View>
        <View {...{ dataSet: { lmcTableRow: 'header' } }} style={[style.tableRow, style.tableHeaderRow]}>
            {props.headers.map((header, colIndex) => {
                const colAlign = props.alignments?.[colIndex];
                return (
                    <View
                        key={`header-${colIndex}`}
                        {...{ dataSet: { lmcTableCell: 'th' } }}
                        style={[
                            style.tableCell,
                            style.tableHeaderCell,
                            { width: columnWidths[colIndex], alignItems: alignItemsForColumn(colAlign) },
                        ]}
                    >
                        <Text style={[style.tableHeaderText, { textAlign: textAlignForColumn(colAlign) }]}>
                            <RenderSpans spans={header} baseStyle={style.tableHeaderText} onLinkPress={props.onLinkPress} selectable={props.selectable} />
                        </Text>
                    </View>
                );
            })}
        </View>
        {props.rows.map((row, rowIndex) => (
            <View
                key={`row-${rowIndex}`}
                {...{ dataSet: { lmcTableRow: rowIndex % 2 === 1 ? 'odd' : 'even' } }}
                style={[style.tableRow, !isLastRow(rowIndex) && style.tableRowBorderBottom]}
            >
                {props.headers.map((_, colIndex) => {
                    const colAlign = props.alignments?.[colIndex];
                    return (
                        <View
                            key={`cell-${rowIndex}-${colIndex}`}
                            {...{ dataSet: { lmcTableCell: 'td' } }}
                            style={[
                                style.tableCell,
                                { width: columnWidths[colIndex], alignItems: alignItemsForColumn(colAlign) },
                                ]}
                        >
                            <Text style={[style.tableCellText, { textAlign: textAlignForColumn(colAlign) }]}>
                                <RenderSpans spans={row[colIndex] ?? []} baseStyle={style.tableCellText} onLinkPress={props.onLinkPress} selectable={props.selectable} />
                            </Text>
                        </View>
                    );
                })}
            </View>
        ))}
    </View>
    );
}

const TABLE_OVERLAY_MIN_COLUMN = 112;

function tableCharLengths(headers: MarkdownSpan[][], rows: MarkdownSpan[][][]): number[] {
    return headers.map((header, c) => rows.reduce((width, row) => Math.max(width, spansLength(row[c] ?? [])), spansLength(header ?? [])));
}

function RenderTableBlock(props: {
    headers: MarkdownSpan[][],
    rows: MarkdownSpan[][][],
    alignments?: TableColumnAlignment[],
    onLinkPress: (url: string) => void,
    selectable: boolean,
    first: boolean,
    last: boolean
}) {
    const [containerWidth, setContainerWidth] = React.useState(0);
    const [expanded, setExpanded] = React.useState(false);

    const charLengths = React.useMemo(() => tableCharLengths(props.headers, props.rows), [props.headers, props.rows]);

    const columnWidths = React.useMemo(
        () => computeAdaptiveTableColumnWidths(charLengths, containerWidth),
        [charLengths, containerWidth],
    );
    const needsHorizontalScroll = tableNeedsHorizontalScroll(columnWidths, containerWidth);

    const handleWrapLayout = React.useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
        // Never round up: a column set half a pixel too wide is a scrollbar.
        const nextWidth = Math.floor(event.nativeEvent.layout.width);
        if (nextWidth > 0) {
            setContainerWidth((prev) => (Math.abs(prev - nextWidth) >= 1 ? nextWidth : prev));
        }
    }, []);

    const actions = useTableActions(props.headers, props.rows);
    const items: CopyAction[] = Platform.OS === 'web'
        ? [...actions.items, { key: 'expand', label: tableOverlayCopy().expand, state: null, run: () => setExpanded(true) }]
        : actions.items;
    const close = React.useCallback(() => setExpanded(false), []);

    return (
        <View
            ref={actions.ref}
            onLayout={handleWrapLayout}
            style={[style.tableWrap, props.first && style.first, props.last && style.last]}
            {...actions.wrapProps}
        >
        <View {...{ dataSet: { lmcBlock: 'table' } }} style={style.tableContainer}>
            <HorizontalScrollView
                showsHorizontalScrollIndicator={needsHorizontalScroll}
                style={[{ flexGrow: 0 }, Platform.OS === 'web' && ({ overflowX: needsHorizontalScroll ? 'auto' : 'hidden' } as any)]}
            >
                <TableGrid {...props} columnWidths={columnWidths} />
            </HorizontalScrollView>
        </View>
        {actions.shown && <CopyActionBar items={items} touch={actions.touch} />}
        {expanded && (
            <MarkdownViewTableOverlay onClose={close} copy={actions.items[0]}>
                {(width) => {
                    // Scroll sideways before squeezing columns until short words break.
                    const widths = computeAdaptiveTableColumnWidths(charLengths, width).map((column) => Math.max(column, TABLE_OVERLAY_MIN_COLUMN));
                    return (
                        <View style={style.tableContainer}>
                            <HorizontalScrollView
                                showsHorizontalScrollIndicator={tableNeedsHorizontalScroll(widths, width)}
                                style={[{ flexGrow: 0 }, Platform.OS === 'web' && ({ overflowX: 'auto' } as any)]}
                            >
                                <TableGrid {...props} columnWidths={widths} />
                            </HorizontalScrollView>
                        </View>
                    );
                }}
            </MarkdownViewTableOverlay>
        )}
        </View>
    );
}

/** Below this a quote card cannot hold its four labels in one row. */
const COPY_GRID_BELOW = 460;

/** The floating copy bar of a table, quote or callout. Neither a text selection nor an exported picture may pick it up. */
function CopyActionBar({ items, touch, wrap, containerWidth = 0 }: { items: CopyAction[]; touch: boolean; wrap?: boolean; containerWidth?: number }) {
    // Quote and callout cards on a phone or in a narrow column: a flush two-column grid, never a ragged wrap.
    const grid = Boolean(wrap) && items.length >= 3 && (touch || (containerWidth > 0 && containerWidth < COPY_GRID_BELOW));
    const ignore = Platform.OS === 'web' ? { dataSet: { lmcCopyIgnore: 'true', imageExportIgnore: 'true' } } : {};
    return (
        <>
            {/* A pointer crossing the gap under the grid must not count as leaving the card. */}
            {grid && !touch ? <View {...ignore} style={style.tableActionsBridge} /> : null}
            <View
                {...ignore}
                testID={grid ? 'copy-action-grid' : 'copy-action-bar'}
                style={grid ? style.tableActionsGrid : [style.tableActions, touch && style.tableActionsTouch, wrap && style.tableActionsWrap]}
            >
                {items.map((item, index) => (
                    <React.Fragment key={item.key}>
                        {/* A bar that wraps would leave a divider dangling at the end of a row. */}
                        {index > 0 && !grid && !(wrap && touch) && <View style={style.tableActionDivider} />}
                        <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ busy: item.state === 'busy' }}
                            disabled={item.state === 'busy'}
                            onPress={item.run}
                            style={[
                                style.tableAction,
                                touch && style.tableActionTouch,
                                grid && style.tableActionCell,
                                grid && index % 2 === 0 && index < items.length - 1 && style.tableActionCellLeft,
                                grid && index < items.length - (items.length % 2 || 2) && style.tableActionCellUpper,
                                grid && items.length % 2 === 1 && index === items.length - 1 && style.tableActionCellFull,
                                item.state === 'done' && style.tableActionDone,
                                item.state === 'busy' && style.tableActionBusy,
                            ]}
                        >
                            <Text selectable={false} numberOfLines={grid ? 1 : undefined} style={[style.tableActionText, touch && style.tableActionTextTouch, grid && style.tableActionTextCell, item.state === 'done' && style.tableActionTextDone, item.state === 'failed' && style.tableActionTextFailed]}>{item.label}</Text>
                        </Pressable>
                    </React.Fragment>
                ))}
            </View>
        </>
    );
}

type TableActionKey = 'table' | 'image';

function useTableActions(headers: MarkdownSpan[][], rows: MarkdownSpan[][][]) {
    const web = Platform.OS === 'web' && typeof document !== 'undefined';
    const touch = React.useMemo(() => web && !!window.matchMedia?.('(hover: none)').matches, [web]);
    const imageToClipboard = React.useMemo(() => web && canCopyImage(), [web]);
    const ref = React.useRef<View>(null);
    const [shown, setShown] = React.useState(false);
    const [result, setResult] = React.useState<{ key: TableActionKey; state: 'done' | 'failed' } | null>(null);
    const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    React.useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    React.useEffect(() => {
        if (!shown || !touch) return;
        const close = (event: Event) => {
            const node = ref.current as unknown as HTMLElement | null;
            if (node && !node.contains(event.target as Node)) setShown(false);
        };
        document.addEventListener('pointerdown', close, true);
        return () => document.removeEventListener('pointerdown', close, true);
    }, [shown, touch]);

    const report = React.useCallback((key: TableActionKey, ok: boolean, message: string) => {
        if (touch) {
            showToast(ok ? message : t('markdown.copyFailed'), ok ? 'info' : 'error');
            setShown(false);
            return;
        }
        setResult({ key, state: ok ? 'done' : 'failed' });
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setResult(null), 1500);
    }, [touch]);

    const image = React.useCallback(() => {
        const node = ref.current as unknown as HTMLElement;
        const resolve = (family: string) => {
            const probe = document.createElement('span');
            probe.style.fontFamily = family;
            node.appendChild(probe);
            const resolved = getComputedStyle(probe).fontFamily;
            probe.remove();
            return resolved || 'sans-serif';
        };
        const family = (variant?: 'italic' | 'semiBold') => resolve(Typography.default(variant).fontFamily as string);
        return renderTableImage(headers, rows, { regular: family(), semiBold: family('semiBold'), italic: family('italic'), mono: resolve(Typography.mono().fontFamily as string) });
    }, [headers, rows]);

    const items = [
        {
            key: 'table' as const,
            label: t('markdown.copyTable'),
            run: () => { copyTable(headers, rows).then(() => report('table', true, t('markdown.tableCopied')), () => report('table', false, '')); },
        },
        imageToClipboard ? {
            key: 'image' as const,
            label: t('markdown.copyTableImage'),
            run: () => { copyTableImage(image()).then(() => report('image', true, t('markdown.tableImageCopied')), () => report('image', false, '')); },
        } : {
            key: 'image' as const,
            label: t('markdown.saveTableImage'),
            run: () => { saveTableImage(image()).then(() => { if (touch) setShown(false); }, () => report('image', false, '')); },
        },
    ].map((item) => {
        const state: CopyAction['state'] = result?.key === item.key ? result.state : null;
        return { ...item, state, label: state === 'done' ? t('markdown.copiedMark') : state === 'failed' ? t('markdown.copyFailed') : item.label };
    });

    const wrapProps = !web ? {} : touch
        ? { onClick: (event: { target: unknown }) => {
            const node = ref.current as unknown as HTMLElement | null;
            const table = node?.firstElementChild;
            if (table && table.contains(event.target as Node)) setShown((value) => !value);
        } }
        : { onMouseEnter: () => setShown(true), onMouseLeave: () => setShown(false) };

    return { ref, shown: web && shown, touch, items, wrapProps: wrapProps as object };
}

const style = StyleSheet.create((theme) => ({
    text: {
        ...Typography.default(),
        fontSize: conversationFontSize(16),
        lineHeight: conversationLineHeight(28),
        marginTop: 7,
        marginBottom: 11,
        color: theme.colors.text,
        fontWeight: '400',
    },

    italic: {
        fontStyle: 'italic',
    },
    bold: {
        ...Typography.default('semiBold'),
        fontWeight: '700',
    },
    semibold: {
        ...Typography.default('semiBold'),
        fontWeight: '600',
    },
    strikethrough: {
        textDecorationLine: 'line-through',
        opacity: 0.72,
    },
    underline: {
        textDecorationLine: 'underline',
    },
    toneAccent: { color: MARKDOWN_TONE_INK[theme.dark ? 'dark' : 'light'].accent },
    toneSuccess: { color: MARKDOWN_TONE_INK[theme.dark ? 'dark' : 'light'].success },
    toneWarning: { color: MARKDOWN_TONE_INK[theme.dark ? 'dark' : 'light'].warning },
    toneDanger: { color: MARKDOWN_TONE_INK[theme.dark ? 'dark' : 'light'].danger },
    toneMuted: { color: MARKDOWN_TONE_INK[theme.dark ? 'dark' : 'light'].muted },
    small: {
        fontSize: conversationFontSize(13),
        lineHeight: conversationLineHeight(21),
        color: theme.colors.textSecondary,
    },
    smallCode: {
        fontSize: conversationFontSize(12),
        lineHeight: conversationLineHeight(19),
        color: theme.colors.textSecondary,
    },
    sup: {
        fontSize: conversationFontSize(11),
        lineHeight: conversationLineHeight(14),
    },
    sub: {
        fontSize: conversationFontSize(11),
        lineHeight: conversationLineHeight(14),
    },
    mark: {
        ...(Platform.OS !== 'web' ? {
            backgroundColor: theme.dark ? 'rgba(250, 204, 21, 0.22)' : 'rgba(250, 204, 21, 0.3)',
            borderRadius: 3,
        } : {}),
    },
    code: {
        ...Typography.mono(),
        fontSize: conversationCodeFontSize(14),
        lineHeight: conversationCodeLineHeight(22),
        color: theme.colors.text,
        ...(Platform.OS !== 'web' ? {
            backgroundColor: theme.colors.surfaceHighest,
            paddingHorizontal: 5,
            borderRadius: 4,
        } : {}),
    },
    link: {
        ...Typography.default(),
        color: Platform.select({ web: theme.colors.text, default: theme.colors.textLink }),
        fontWeight: '400',
        textDecorationLine: 'underline',
        cursor: 'pointer',
    },
    savedFileRef: {
        ...Typography.default(),
        color: theme.colors.text,
        backgroundColor: theme.colors.surfaceHigh,
        borderRadius: 6,
        paddingHorizontal: 5,
        paddingVertical: 1,
        fontWeight: '500',
        textDecorationLine: 'none',
        cursor: 'pointer',
    },

    // Headers
    header: {
        ...Typography.default('semiBold'),
        color: theme.colors.text,
    },
    header1: {
        fontSize: conversationFontSize(23),
        lineHeight: conversationLineHeight(34),
        fontWeight: '700',
        marginTop: 28,
        marginBottom: 10,
    },
    header2: {
        fontSize: conversationFontSize(20),
        lineHeight: conversationLineHeight(30),
        fontWeight: '700',
        marginTop: 26,
        marginBottom: 6,
    },
    header3: {
        fontSize: conversationFontSize(17),
        lineHeight: conversationLineHeight(27),
        fontWeight: '600',
        marginTop: 20,
        marginBottom: 4,
    },
    header4: {
        fontSize: conversationFontSize(16),
        lineHeight: conversationLineHeight(26),
        fontWeight: '600',
        marginTop: 12,
        marginBottom: 6,
    },
    header5: {
        fontSize: conversationFontSize(15),
        lineHeight: conversationLineHeight(24),
        fontWeight: '600',
        marginTop: 10,
        marginBottom: 4,
    },
    header6: {
        fontSize: conversationFontSize(14),
        lineHeight: conversationLineHeight(22),
        fontWeight: '600',
        color: theme.colors.textSecondary,
        marginTop: 10,
        marginBottom: 4,
    },

    // Lists
    list: {
        ...Typography.default(),
        color: theme.colors.text,
        marginTop: 0,
        marginBottom: 0,
    },
    listContainer: {
        flexDirection: 'column',
        marginTop: 6,
        marginBottom: 12,
        gap: 7,
    },
    listRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
    },
    listMarkerBullet: {
        minWidth: 16,
        marginRight: 6,
        color: theme.colors.textSecondary,
    },
    listMarkerNumber: {
        minWidth: 22,
        marginRight: 6,
        color: theme.colors.textSecondary,
        fontVariant: ['tabular-nums'],
    },
    listBody: {
        flex: 1,
        minWidth: 0,
    },
    taskMarkerWrap: {
        marginRight: 8,
        paddingTop: 5,
    },
    taskCheckedBody: {
        opacity: 0.78,
    },

    // Quotes & Callouts
    quoteWrap: {
        marginVertical: 12,
        width: '100%',
        maxWidth: '100%',
    },
    quote: {
        borderLeftWidth: 2,
        borderLeftColor: theme.colors.divider,
        paddingLeft: 16,
        paddingVertical: 2,
        marginVertical: 0,
    },
    quoteMetaCaptionRow: {
        paddingBottom: 6,
        marginBottom: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
        ...(Platform.OS === 'web' ? ({ userSelect: 'none' } as any) : null),
    },
    quoteMetaCaptionText: {
        ...Typography.default('semiBold'),
        fontSize: conversationFontSize(12),
        lineHeight: conversationLineHeight(17),
        color: theme.colors.textSecondary,
        ...(Platform.OS === 'web' ? ({ userSelect: 'none' } as any) : null),
    },
    callout: {
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 16,
        paddingVertical: 12,
        marginVertical: 0,
        gap: 6,
    },
    calloutHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
    },
    calloutTitle: {
        ...Typography.default('semiBold'),
        fontSize: conversationFontSize(14.5),
        lineHeight: conversationLineHeight(21),
        fontWeight: '600',
    },
    calloutBody: {
        minWidth: 0,
    },

    // Edge trims
    first: {
        marginTop: 0,
    },
    last: {
        marginBottom: 0,
    },

    // Details & Code Block
    details: {
        marginVertical: 10,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        borderRadius: 10,
        overflow: 'hidden',
        backgroundColor: theme.colors.surfaceHigh,
    },
    detailsSummary: {
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 42,
        paddingHorizontal: 14,
        paddingVertical: 8,
        gap: 8,
    },
    detailsTitle: {
        ...Typography.default('semiBold'),
        fontSize: conversationFontSize(15),
        lineHeight: conversationLineHeight(22.5),
        color: theme.colors.text,
        flex: 1,
        minWidth: 0,
    },
    detailsBody: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.divider,
        padding: 14,
        backgroundColor: theme.colors.surface,
    },
    // One calm surface, header included: the hairline alone splits it.
    codeBlock: {
        backgroundColor: theme.colors.surfaceHigh,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        marginVertical: 12,
        overflow: 'hidden',
        width: '100%',
    },
    codeHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingLeft: 16,
        paddingRight: 8,
        paddingVertical: 5,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.divider,
    },
    codeTitle: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        flexShrink: 1,
        minWidth: 0,
    },
    codeActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        flexShrink: 0,
    },
    codeWrapped: {
        paddingHorizontal: 16,
        paddingVertical: 14,
    },
    wrapButtonOn: {
        backgroundColor: theme.colors.surfaceHighest,
    },
    codeLanguage: {
        ...Typography.mono(),
        color: theme.colors.textSecondary,
        fontSize: conversationCodeFontSize(12),
        lineHeight: conversationCodeLineHeight(18),
    },
    codeText: {
        ...Typography.mono(),
        color: theme.colors.text,
        fontSize: conversationCodeFontSize(14),
        lineHeight: conversationCodeLineHeight(21),
    },
    copyButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        cursor: 'pointer',
    },
    copyButtonDone: {
        backgroundColor: theme.colors.surfaceHighest,
    },
    copyButtonText: {
        ...Typography.default(),
        color: theme.colors.textSecondary,
        fontSize: conversationFontSize(12),
        lineHeight: conversationLineHeight(16),
    },
    horizontalRule: {
        height: 1,
        backgroundColor: theme.colors.divider,
        marginTop: 24,
        marginBottom: 24,
    },
    imageBlock: {
        width: '100%',
        maxWidth: 560,
        marginVertical: 10,
        alignSelf: 'flex-start',
        gap: 6,
    },
    imageBlockCompact: {
        maxWidth: 460,
        marginVertical: 6,
    },
    image: {
        position: 'relative',
        width: '100%',
        minHeight: 160,
        height: 240,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHighest,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
    },
    imageCopyOverlay: {
        position: 'absolute',
        top: 8,
        right: 8,
        zIndex: 2,
    },
    imageCopyButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: 'rgba(17, 24, 39, 0.74)',
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.16)',
        ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(6px)', WebkitBackdropFilter: 'blur(6px)', cursor: 'pointer' } as any) : {}),
    },
    imageCopyButtonPressed: {
        opacity: 0.78,
    },
    imageCopyButtonText: {
        ...Typography.default('semiBold'),
        color: '#ffffff',
        fontSize: 12,
        lineHeight: 16,
    },
    imageCompactPlaceholder: {
        minHeight: 120,
        height: 180,
    },
    imageWebReady: {
        width: 'auto' as any,
        minHeight: 0,
        height: 'auto' as any,
        alignSelf: 'flex-start',
        backgroundColor: theme.colors.surface,
    },
    listContentCol: {
        flex: 1,
        minWidth: 0,
    },
    imageCaption: {
        ...Typography.default(),
        fontSize: conversationFontSize(14),
        lineHeight: conversationLineHeight(21),
        color: theme.colors.textSecondary,
    },

    // Options Block
    optionsContainer: {
        flexDirection: 'column',
        gap: 8,
        marginVertical: 10,
    },
    optionPressable: {
        borderRadius: Platform.select({ web: 10, default: 18 }),
    },
    optionItem: {
        backgroundColor: Platform.select({ web: theme.colors.surfaceHighest, default: theme.colors.surface }),
        borderRadius: Platform.select({ web: 10, default: 18 }),
        paddingHorizontal: 16,
        paddingVertical: Platform.select({ web: 12, default: 14 }),
        borderWidth: Platform.select({ web: 1, default: StyleSheet.hairlineWidth }),
        borderColor: theme.colors.divider,
        overflow: 'hidden',
    },
    optionItemPressed: {
        backgroundColor: Platform.select({ web: theme.colors.surfaceHigh, default: theme.colors.surfacePressed }),
        opacity: Platform.select({ web: 0.7, default: 1 }),
    },
    optionText: {
        ...Typography.default(),
        fontSize: conversationFontSize(16),
        lineHeight: conversationLineHeight(28),
        color: theme.colors.text,
    },
    optionDescription: {
        ...Typography.default(),
        color: theme.colors.textSecondary,
        fontSize: conversationFontSize(14),
        lineHeight: conversationLineHeight(22),
        marginTop: 4,
    },
    optionButton: {
        backgroundColor: theme.colors.surfaceHighest,
        borderRadius: 12,
        paddingHorizontal: 14,
        paddingVertical: 9,
        overflow: 'hidden',
    },
    optionButtonPressed: {
        opacity: 0.7,
    },
    optionButtonSelected: {
        borderWidth: 1,
        borderColor: theme.colors.textLink,
        opacity: 0.9,
    },
    optionButtonDimmed: {
        opacity: 0.45,
    },
    optionButtonText: {
        ...Typography.default(),
        fontSize: conversationFontSize(16),
        lineHeight: conversationLineHeight(28),
        color: theme.colors.text,
    },

    // Table
    tableWrap: {
        marginVertical: 12,
        width: '100%',
        maxWidth: '100%',
    },
    tableActions: {
        position: 'absolute',
        right: 8,
        bottom: '100%',
        marginBottom: -6,
        zIndex: 10,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        padding: 2,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surface,
        boxShadow: '0 2px 6px rgba(0, 0, 0, 0.08)',
    },
    tableActionsTouch: {
        padding: 3,
        borderRadius: 8,
    },
    // Kept inside the card: the bar is offset from the right edge, so its width is too.
    tableActionsWrap: {
        maxWidth: Platform.OS === 'web' ? ('calc(100% - 16px)' as any) : '96%',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
    },
    tableActionsGrid: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: '100%',
        marginBottom: 6,
        zIndex: 10,
        flexDirection: 'row',
        flexWrap: 'wrap',
        overflow: 'hidden',
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surface,
        boxShadow: '0 2px 6px rgba(0, 0, 0, 0.08)',
    },
    tableActionsBridge: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: '100%',
        height: 6,
    },
    tableActionCell: {
        width: '50%',
        minHeight: 40,
        paddingHorizontal: 6,
        borderRadius: 0,
        alignItems: 'center',
        justifyContent: 'center',
    },
    tableActionCellLeft: {
        borderRightWidth: 1,
        borderRightColor: theme.colors.divider,
    },
    tableActionCellUpper: {
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
    },
    tableActionCellFull: {
        width: '100%',
    },
    tableActionTextCell: {
        textAlign: 'center',
    },
    tableActionBusy: {
        opacity: 0.5,
    },
    tableAction: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 4,
        cursor: 'pointer',
    },
    tableActionTouch: {
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 5,
    },
    tableActionDone: {
        backgroundColor: theme.colors.surfaceHighest,
    },
    tableActionDivider: {
        width: 1,
        height: 14,
        backgroundColor: theme.colors.divider,
    },
    tableActionText: {
        ...Typography.default('semiBold'),
        color: theme.colors.text,
        fontSize: 12,
        lineHeight: 18,
    },
    tableActionTextTouch: {
        fontSize: 13,
        lineHeight: 20,
    },
    tableActionTextDone: {
        color: theme.colors.success,
    },
    tableActionTextFailed: {
        color: theme.colors.textDestructive,
    },
    tableContainer: {
        borderWidth: 1,
        borderColor: theme.colors.divider,
        borderRadius: 10,
        overflow: 'hidden',
        alignSelf: 'flex-start',
        maxWidth: '100%',
    },
    tableRow: {
        flexDirection: 'row',
        alignItems: 'stretch',
    },
    tableRowBorderBottom: {
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
    },
    tableHeaderRow: {
        backgroundColor: theme.colors.surfaceHigh,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
    },
    tableCell: {
        paddingHorizontal: 14,
        paddingVertical: 8,
        alignItems: 'flex-start',
        flexShrink: 0,
        overflow: 'hidden',
    },
    tableHeaderCell: {
        paddingVertical: 7,
        justifyContent: 'center',
    },
    tableHeaderText: {
        ...(Platform.OS === 'web' ? ({ wordBreak: 'break-word' } as object) : {}),
        ...Typography.default('semiBold'),
        color: theme.colors.textSecondary,
        fontSize: conversationFontSize(13),
        lineHeight: conversationLineHeight(20),
    },
    tableCellText: {
        ...(Platform.OS === 'web' ? ({ wordBreak: 'break-word' } as object) : {}),
        ...Typography.default(),
        color: theme.colors.text,
        fontSize: conversationFontSize(15),
        lineHeight: conversationLineHeight(26.25),
    },

    ...(Platform.OS === 'web' ? {
        _____web_global_styles: {}
    } : {}),
}));
