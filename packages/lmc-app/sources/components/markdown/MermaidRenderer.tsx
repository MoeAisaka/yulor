import { Text } from '@/components/StyledText';
import * as React from 'react';
import { scriptJson } from './scriptJson';
import { View, Platform } from 'react-native';
import { WebView } from 'react-native-webview';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Typography } from '@/constants/Typography';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Modal } from '@/modal';
import { t } from '@/text';
import { createRenderGeneration, MERMAID_UPDATE_DEBOUNCE_MS, renderMermaidSerialized } from './mermaidQueue';
import { openMermaidPreview } from './MermaidPreviewModal';

// Tall diagrams scroll inside a capped container instead of taking over the chat
const MAX_DIAGRAM_HEIGHT = 600;

const MERMAID_VENDOR_URL = '/vendor/mermaid-11.min.js';
const MERMAID_CDN_FALLBACK_URL = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js';

let webMermaidPromise: Promise<any> | null = null;

function injectScriptOnce(src: string): Promise<any> {
    return new Promise((resolve, reject) => {
        if (typeof window === 'undefined' || typeof document === 'undefined') {
            reject(new Error('Mermaid web loader requires a DOM environment'));
            return;
        }
        if ((window as any).mermaid) {
            resolve((window as any).mermaid);
            return;
        }
        const existing = document.querySelector(`script[data-yulor-mermaid-src="${src}"]`) as HTMLScriptElement | null;
        if (existing) {
            existing.addEventListener('load', () => resolve((window as any).mermaid), { once: true });
            existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
            return;
        }
        const script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.dataset.yulorMermaidSrc = src;
        script.onload = () => {
            if ((window as any).mermaid) {
                resolve((window as any).mermaid);
            } else {
                reject(new Error(`Mermaid global missing after loading ${src}`));
            }
        };
        script.onerror = () => {
            script.remove();
            reject(new Error(`Failed to load ${src}`));
        };
        document.head.appendChild(script);
    });
}

/**
 * Load self-hosted Mermaid UMD bundle on demand when a Mermaid diagram actually
 * renders, keeping 3MB+ of Cytoscape/D3/Mermaid out of Metro's eager web bundle.
 */
function loadWebMermaid(): Promise<any> {
    if (typeof window !== 'undefined' && (window as any).mermaid) {
        return Promise.resolve((window as any).mermaid);
    }
    if (!webMermaidPromise) {
        webMermaidPromise = injectScriptOnce(MERMAID_VENDOR_URL)
            .catch(() => injectScriptOnce(MERMAID_CDN_FALLBACK_URL))
            .catch((err) => {
                webMermaidPromise = null;
                throw err;
            });
    }
    return webMermaidPromise;
}

import { sanitizeMermaidSvg } from './sanitizeMermaidSvg';
export { sanitizeMermaidSvg };

type MermaidToolbarButtonProps = { testID: string; icon: React.ComponentProps<typeof Ionicons>['name']; label: string; onPress: () => void };

function MermaidToolbarButton({ testID, icon, label, onPress }: MermaidToolbarButtonProps) {
    const { theme } = useUnistyles();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={onPress}
            style={({ pressed }: { pressed: boolean }) => [style.toolbarButton, { backgroundColor: pressed ? theme.colors.surfacePressed : 'transparent' }]}
        >
            <Ionicons name={icon} size={14} color={theme.colors.textSecondary} />
            <Text selectable={false} style={style.toolbarButtonText}>{label}</Text>
        </Pressable>
    );
}

function useCopySource(content: string) {
    const [copied, setCopied] = React.useState(false);
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    React.useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current);
    }, []);
    const copy = React.useCallback(async () => {
        try {
            await Clipboard.setStringAsync(content);
            setCopied(true);
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => setCopied(false), 1600);
        } catch {
            Modal.alert(t('common.error'), t('markdown.copyFailed'));
        }
    }, [content]);
    return [copied, copy] as const;
}

/**
 * Web renderer: every render is serialized through one module-level queue with a
 * monotonic id; a per-component generation discards stale results, and content
 * updates after the first render are debounced so streaming partial diagrams
 * never overwrite a finished one with a transient parse error.
 */
function MermaidWebRenderer({ content }: { content: string }) {
    const { theme } = useUnistyles();
    const [svgContent, setSvgContent] = React.useState<string | null>(null);
    const [hasError, setHasError] = React.useState(false);
    const [showSource, setShowSource] = React.useState(false);
    // The finished diagram fades in; after that, Diagram <-> Source cross-slides like any tab.
    const [toggled, setToggled] = React.useState(false);
    const [retryNonce, setRetryNonce] = React.useState(0);
    const renderGenRef = React.useRef(createRenderGeneration());
    const renderedOnceRef = React.useRef(false);
    const [copied, copySource] = useCopySource(content);
    const dark = Boolean(theme.dark);

    React.useEffect(() => {
        const generations = renderGenRef.current;
        const generation = generations.next();
        const run = () => {
            loadWebMermaid()
                .then((mermaid) => renderMermaidSerialized(mermaid, content, dark))
                .then((svg) => {
                    if (!generations.isCurrent(generation)) return;
                    setSvgContent(sanitizeMermaidSvg(svg));
                    setHasError(false);
                })
                .catch((error) => {
                    if (!generations.isCurrent(generation)) return;
                    console.warn(`[Mermaid] ${t('markdown.mermaidRenderFailed')}: ${error instanceof Error ? error.message : String(error)}`);
                    setHasError(true);
                });
        };
        if (!renderedOnceRef.current) {
            renderedOnceRef.current = true;
            run();
            return () => generations.invalidate();
        }
        const timer = setTimeout(run, MERMAID_UPDATE_DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            generations.invalidate();
        };
    }, [content, dark, retryNonce]);

    const openPreview = React.useCallback(() => {
        if (svgContent) openMermaidPreview(svgContent, content, dark);
    }, [svgContent, content, dark]);

    if (hasError) {
        return (
            <View testID="mermaid-error" style={[style.container, style.errorContainer]}>
                <View style={style.errorContent}>
                    <View style={style.errorHeader}>
                        <Text style={style.errorText}>{t('markdown.mermaidRenderFailed')}</Text>
                        <MermaidToolbarButton testID="mermaid-retry" icon="refresh-outline" label={t('markdown.mermaidRetry')} onPress={() => setRetryNonce((n) => n + 1)} />
                        <MermaidToolbarButton testID="mermaid-copy-source" icon={copied ? 'checkmark' : 'copy-outline'} label={copied ? t('markdown.mermaidSourceCopied') : t('markdown.mermaidCopySource')} onPress={copySource} />
                    </View>
                    <View style={style.codeBlock}>
                        <Text selectable style={style.codeText}>{content}</Text>
                    </View>
                </View>
            </View>
        );
    }

    if (!svgContent) {
        return (
            <View style={[style.container, style.loadingContainer]}>
                <View style={style.loadingPlaceholder} />
            </View>
        );
    }

    return (
        <View testID="mermaid-card" style={[style.container, style.card]}>
            <View style={style.toolbar}>
                <Text selectable={false} style={style.toolbarCaption}>Mermaid</Text>
                <MermaidToolbarButton testID="mermaid-zoom" icon="expand-outline" label={t('markdown.mermaidZoom')} onPress={openPreview} />
                <MermaidToolbarButton
                    testID="mermaid-source-toggle"
                    icon={showSource ? 'git-network-outline' : 'code-slash-outline'}
                    label={showSource ? t('markdown.mermaidDiagram') : t('markdown.mermaidSource')}
                    onPress={() => { setToggled(true); setShowSource((v) => !v); }}
                />
                <MermaidToolbarButton testID="mermaid-copy" icon={copied ? 'checkmark' : 'copy-outline'} label={copied ? t('markdown.mermaidSourceCopied') : t('common.copy')} onPress={copySource} />
            </View>
            {showSource ? (
                <View testID="mermaid-source" {...({ dataSet: { yulorTabPanel: 'true', dir: 'right' } } as object)} style={style.sourceBlock}>
                    <Text selectable style={style.codeText}>{content}</Text>
                </View>
            ) : (
                // @ts-ignore - Web only
                <div
                    data-testid="mermaid-diagram"
                    {...(toggled ? { 'data-yulor-tab-panel': 'true', 'data-dir': 'left' } : { 'data-yulor-mermaid-in': 'true' })}
                    role="button"
                    tabIndex={0}
                    aria-label={t('markdown.mermaidZoom')}
                    title={t('markdown.mermaidZoom')}
                    onClick={openPreview}
                    onKeyDown={(event: any) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault?.();
                            openPreview();
                        }
                    }}
                    style={{
                        backgroundColor: theme.colors.surfaceHighest,
                        padding: 16,
                        overflow: 'auto',
                        maxHeight: MAX_DIAGRAM_HEIGHT,
                        cursor: 'zoom-in',
                    }}
                    dangerouslySetInnerHTML={{ __html: sanitizeMermaidSvg(svgContent) }}
                />
            )}
        </View>
    );
}

// Mermaid render component that works on all platforms
export const MermaidRenderer = React.memo((props: {
    content: string;
}) => {
    if (Platform.OS === 'web') {
        return <MermaidWebRenderer content={props.content} />;
    }
    return <MermaidNativeRenderer content={props.content} />;
});

function MermaidNativeRenderer(props: { content: string }) {
    const { theme } = useUnistyles();
    const [dimensions, setDimensions] = React.useState({ width: 0, height: 200 });

    const onLayout = React.useCallback((event: any) => {
        const { width } = event.nativeEvent.layout;
        setDimensions(prev => ({ ...prev, width }));
    }, []);

    // For iOS/Android, use WebView
    // Pass mermaid content via JSON to prevent XSS from HTML interpolation
    const mermaidContent = scriptJson(props.content);
    const html = `
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>
            <style>
                body {
                    margin: 0;
                    padding: 16px;
                    background-color: ${theme.colors.surfaceHighest};
                }
                #mermaid-container {
                    display: flex;
                    justify-content: center;
                    align-items: center;
                    width: 100%;
                }
                #mermaid-container svg {
                    max-width: 100%;
                    height: auto;
                }
                .error {
                    color: #ff6b6b;
                    font-family: monospace;
                    white-space: pre-wrap;
                }
            </style>
        </head>
        <body>
            <div id="mermaid-container"></div>
            <script>
                function reportHeight() {
                    const height = Math.max(
                        document.body.scrollHeight,
                        document.documentElement.scrollHeight
                    );
                    if (window.ReactNativeWebView) {
                        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'dimensions', height: height }));
                    }
                }

                (async function() {
                    const content = ${mermaidContent};
                    const container = document.getElementById('mermaid-container');

                    try {
                        mermaid.initialize({
                            startOnLoad: false,
                            securityLevel: 'strict',
                            maxTextSize: 50000,
                            maxEdges: 500,
                            secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges'],
                            theme: '${theme.dark ? 'dark' : 'default'}'
                        });

                        const { svg } = await mermaid.render('mermaid-diagram', content);
                        container.innerHTML = svg;
                        container.querySelectorAll('script,iframe,object,embed,base,meta,link').forEach(function(n){ n.remove(); });
                    } catch (error) {
                        container.innerHTML = '<div class="error">Diagram error: ' +
                            (error.message || String(error)).replace(/</g, '&lt;').replace(/>/g, '&gt;') +
                            '</div>';
                    }

                    // SVG sizing can settle asynchronously, so report again after a delay
                    requestAnimationFrame(() => {
                        reportHeight();
                        setTimeout(reportHeight, 200);
                    });
                })();
            </script>
        </body>
        </html>
    `;

    return (
        <View style={style.container} onLayout={onLayout}>
            <View style={[style.innerContainer, { height: Math.min(dimensions.height, MAX_DIAGRAM_HEIGHT) }]}>
                <WebView
                    source={{ html }}
                    onShouldStartLoadWithRequest={request => request.url === 'about:blank'}
                    style={{ flex: 1 }}
                    scrollEnabled={true}
                    onMessage={(event) => {
                        let data;
                        try { data = JSON.parse(event.nativeEvent.data); } catch { return; }
                        if (data?.type === 'dimensions' && typeof data.height === 'number' && Number.isFinite(data.height) && data.height > 0) {
                            setDimensions(prev => ({
                                ...prev,
                                height: Math.max(prev.height, data.height)
                            }));
                        }
                    }}
                />
            </View>
        </View>
    );
}

const style = StyleSheet.create((theme) => ({
    container: {
        marginVertical: 8,
        width: '100%',
    },
    innerContainer: {
        width: '100%',
        backgroundColor: theme.colors.surfaceHighest,
        borderRadius: 8,
    },
    loadingContainer: {
        justifyContent: 'center',
        alignItems: 'center',
        height: 100,
    },
    loadingPlaceholder: {
        width: 200,
        height: 20,
        backgroundColor: theme.colors.divider,
        borderRadius: 4,
    },
    errorContainer: {
        backgroundColor: theme.colors.surfaceHighest,
        borderRadius: 8,
        padding: 16,
    },
    errorContent: {
        flexDirection: 'column',
        gap: 12,
    },
    errorHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 4,
    },
    errorText: {
        ...Typography.default('semiBold'),
        color: theme.colors.textSecondary,
        fontSize: 14,
        flex: 1,
        minWidth: 160,
    },
    card: {
        backgroundColor: theme.colors.surfaceHighest,
        borderRadius: 8,
        overflow: 'hidden',
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.divider,
    },
    toolbar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        paddingLeft: 12,
        paddingRight: 4,
        minHeight: 34,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.divider,
    },
    toolbarCaption: {
        ...Typography.default(),
        flex: 1,
        fontSize: 12,
        color: theme.colors.textSecondary,
    },
    toolbarButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        minHeight: 28,
        paddingHorizontal: 8,
        borderRadius: 6,
    },
    toolbarButtonText: {
        ...Typography.default(),
        fontSize: 12,
        color: theme.colors.textSecondary,
    },
    sourceBlock: {
        padding: 12,
        maxHeight: MAX_DIAGRAM_HEIGHT,
    },
    codeBlock: {
        backgroundColor: theme.colors.surfaceHigh,
        borderRadius: 4,
        padding: 12,
    },
    codeText: {
        ...Typography.mono(),
        color: theme.colors.text,
        fontSize: 14,
        lineHeight: 20,
    },
}));
