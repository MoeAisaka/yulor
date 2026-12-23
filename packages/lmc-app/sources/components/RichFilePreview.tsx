import React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import { detectExternalScriptRefs, interactiveHtmlPreview, readTableSample, staticHtmlPreview, type FilePreviewData } from '@/utils/lmc/filePreview';
import type { DocxBlock } from '@/utils/lmc/officePreview';
import { PdfCanvasPreview } from '@/components/preview/PdfCanvasPreview';
import { PptxPreviewView } from '@/components/preview/PptxPreviewView';
import { SpreadsheetPreviewView } from '@/components/preview/SpreadsheetPreviewView';
import { EmbeddedImage, PlainTable as Table, RichText, Segmented, Toolbar, scrollBox, type PreviewTheme } from '@/components/preview/previewChrome';
import { isRichTextKind, type RichTextKind } from '@/utils/lmc/richTextKinds';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';

type Theme = PreviewTheme;

/** Viewers that load when a file of their kind is first opened, so the common formats stay light. */
const ArchivePreviewView = React.lazy(() => import('@/components/preview/ArchivePreviewView').then(m => ({ default: m.ArchivePreviewView })));
const XmindPreviewView = React.lazy(() => import('@/components/preview/XmindPreviewView').then(m => ({ default: m.XmindPreviewView })));
const EpubPreviewView = React.lazy(() => import('@/components/preview/EpubPreviewView').then(m => ({ default: m.EpubPreviewView })));
const LottiePreviewView = React.lazy(() => import('@/components/preview/LottiePreviewView').then(m => ({ default: m.LottiePreviewView })));
const FontPreviewView = React.lazy(() => import('@/components/preview/FontPreviewView').then(m => ({ default: m.FontPreviewView })));
const PsdPreviewView = React.lazy(() => import('@/components/preview/PsdPreviewView').then(m => ({ default: m.PsdPreviewView })));
const TiffPreviewView = React.lazy(() => import('@/components/preview/TiffPreviewView').then(m => ({ default: m.TiffPreviewView })));
const HeicPreviewView = React.lazy(() => import('@/components/preview/HeicPreviewView').then(m => ({ default: m.HeicPreviewView })));
const SqlitePreviewView = React.lazy(() => import('@/components/preview/SqlitePreviewView').then(m => ({ default: m.SqlitePreviewView })));
const ParquetPreviewView = React.lazy(() => import('@/components/preview/ParquetPreviewView').then(m => ({ default: m.ParquetPreviewView })));
const Model3dPreviewView = React.lazy(() => import('@/components/preview/Model3dPreviewView').then(m => ({ default: m.Model3dPreviewView })));
const AiFallbackView = React.lazy(() => import('@/components/preview/AiFallbackView').then(m => ({ default: m.AiFallbackView })));
type TextViewer = React.ComponentType<{ text: string; bytes?: Uint8Array; name: string; fill: boolean }>;
const TEXT_VIEWERS: Record<RichTextKind, React.LazyExoticComponent<TextViewer>> = {
    ipynb: React.lazy(() => import('@/components/preview/IpynbPreviewView').then(m => ({ default: m.IpynbPreviewView }))),
    har: React.lazy(() => import('@/components/preview/HarPreviewView').then(m => ({ default: m.HarPreviewView }))),
    diff: React.lazy(() => import('@/components/preview/UnifiedDiffPreviewView').then(m => ({ default: m.UnifiedDiffPreviewView }))),
    structured: React.lazy(() => import('@/components/preview/StructuredTreePreviewView').then(m => ({ default: m.StructuredTreePreviewView }))),
    log: React.lazy(() => import('@/components/preview/LogPreviewView').then(m => ({ default: m.LogPreviewView }))),
    mermaid: React.lazy(() => import('@/components/preview/MermaidPreviewView').then(m => ({ default: m.MermaidPreviewView }))),
    excalidraw: React.lazy(() => import('@/components/preview/ExcalidrawPreviewView').then(m => ({ default: m.ExcalidrawPreviewView }))),
    drawio: React.lazy(() => import('@/components/preview/DrawioPreviewView').then(m => ({ default: m.DrawioPreviewView }))),
    eml: React.lazy(() => import('@/components/preview/EmlPreviewView').then(m => ({ default: m.EmlPreviewView }))),
    ics: React.lazy(() => import('@/components/preview/IcsPreviewView').then(m => ({ default: m.IcsPreviewView }))),
    vcf: React.lazy(() => import('@/components/preview/VcfPreviewView').then(m => ({ default: m.VcfPreviewView }))),
    subtitle: React.lazy(() => import('@/components/preview/SubtitlePreviewView').then(m => ({ default: m.SubtitlePreviewView }))),
};

/** Keeps a viewer that fails to load or to draw from taking the surrounding screen with it. */
class ViewerBoundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

// ------------------------------------------------------------------ JSON tree

function JsonNode({ name, value, depth, openAll, theme }: { name?: string; value: unknown; depth: number; openAll: number; theme: Theme }) {
    const isObject = value !== null && typeof value === 'object';
    const [open, setOpen] = React.useState(depth < 2);
    React.useEffect(() => { if (openAll !== 0) setOpen(openAll > 0); }, [openAll]);
    const copy = getV280CopyA(getCurrentLanguage());
    const key = name !== undefined ? <span style={{ color: lmcColors(theme).brandInk }}>{JSON.stringify(name)}: </span> : null;
    if (!isObject) {
        const color = typeof value === 'string' ? theme.colors.text : theme.colors.textSecondary;
        return <div style={{ paddingLeft: depth ? 16 : 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{key}<span style={{ color }}>{JSON.stringify(value)}</span></div>;
    }
    const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item] as const) : Object.entries(value as Record<string, unknown>);
    const shown = entries.slice(0, 500);
    const brackets = Array.isArray(value) ? ['[', ']'] : ['{', '}'];
    return <div style={{ paddingLeft: depth ? 16 : 0 }}>
        <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)} style={{ border: 0, background: 'transparent', padding: 0, cursor: 'pointer', font: 'inherit', color: theme.colors.text, textAlign: 'left' }}>
            <span aria-hidden style={{ display: 'inline-block', width: 14, color: theme.colors.textSecondary }}>{open ? '▾' : '▸'}</span>
            {key}{brackets[0]}{!open && <span style={{ color: theme.colors.textSecondary }}> {copy.preview.items(entries.length)} {brackets[1]}</span>}
        </button>
        {open && <>
            {shown.map(([childName, child]) => <JsonNode key={childName} name={Array.isArray(value) ? undefined : childName} value={child} depth={depth + 1} openAll={openAll} theme={theme} />)}
            {entries.length > shown.length && <div style={{ paddingLeft: 16, color: theme.colors.textSecondary }}>{copy.preview.truncated}</div>}
            <div>{brackets[1]}</div>
        </>}
    </div>;
}

function JsonPreview({ file, theme, fill }: { file: Extract<FilePreviewData, { kind: 'json' }>; theme: Theme; fill: boolean }) {
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const [mode, setMode] = React.useState<'tree' | 'raw'>(file.valid ? 'tree' : 'raw');
    const [openAll, setOpenAll] = React.useState(0);
    const mono: React.CSSProperties = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, lineHeight: '19px', color: theme.colors.text };
    const button = (label: string, onClick: () => void) => <button type="button" onClick={onClick} style={{ minHeight: 28, padding: '3px 10px', borderRadius: 8, border: `1px solid ${lmcColors(theme).border}`, background: theme.colors.surface, color: theme.colors.textSecondary, cursor: 'pointer', fontSize: 12.5, fontFamily: 'inherit' }}>{label}</button>;
    return <div style={{ display: 'flex', flexDirection: 'column', height: fill ? '100%' : undefined, minHeight: 0 }}>
        {file.valid && <Toolbar theme={theme}>
            <Segmented theme={theme} label={copy.jsonTree} value={mode} onChange={setMode} options={[{ id: 'tree', label: copy.jsonTree }, { id: 'raw', label: copy.jsonRaw }]} />
            {mode === 'tree' && button(copy.expandAll, () => setOpenAll(v => Math.abs(v) + 1))}
            {mode === 'tree' && button(copy.collapseAll, () => setOpenAll(v => -(Math.abs(v) + 1)))}
        </Toolbar>}
        <div style={{ ...scrollBox(fill), ...mono, flex: fill ? 1 : undefined }}>
            {mode === 'tree' && file.valid
                ? <JsonNode value={file.value} depth={0} openAll={openAll} theme={theme} />
                : <Text selectable style={{ ...Typography.mono(), color: theme.colors.text, fontSize: 12.5, lineHeight: 19 }}>{file.text}</Text>}
        </div>
    </div>;
}

// ------------------------------------------------------------------- Office

function DocxBlockView({ block, theme, name }: { block: DocxBlock; theme: Theme; name: string }) {
    const text: React.CSSProperties = { margin: '0 0 10px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: theme.colors.text };
    if (block.type === 'heading') {
        const size = [0, 22, 19, 17, 15.5, 15, 14.5][block.level] ?? 15;
        return <div role="heading" aria-level={block.level} style={{ ...text, fontSize: size, fontWeight: 600, lineHeight: 1.35, marginTop: 14 }}><RichText text={block.text} runs={block.runs} theme={theme} /></div>;
    }
    if (block.type === 'listItem') {
        return <div style={{ ...text, display: 'flex', gap: 8, paddingLeft: 4 + block.level * 18, marginBottom: 4, fontSize: 15, lineHeight: 1.6 }}>
            <span aria-hidden style={{ color: theme.colors.textSecondary }}>{'•'}</span><span style={{ minWidth: 0 }}><RichText text={block.text} runs={block.runs} theme={theme} /></span>
        </div>;
    }
    if (block.type === 'table') return <div style={{ overflowX: 'auto', maxWidth: '100%', margin: '6px 0 12px' }}><Table rows={block.rows} theme={theme} label={name} /></div>;
    if (block.type === 'image') return <EmbeddedImage image={block.image} fallbackAlt={t('lmc.filePreview.imageAlt')} style={{ margin: '8px 0 14px', borderRadius: 6 }} />;
    return <p style={{ ...text, fontSize: 15, lineHeight: 1.6 }}><RichText text={block.text} runs={block.runs} theme={theme} /></p>;
}

function DocxPreviewView({ file, theme, fill, name }: { file: Extract<FilePreviewData, { kind: 'docx' }>; theme: Theme; fill: boolean; name: string }) {
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    return <div style={{ ...scrollBox(fill), background: theme.colors.surface }}>
        <article aria-label={name} style={{ maxWidth: 760, margin: '0 auto', padding: '12px 16px' }}>
            {file.blocks.length ? file.blocks.map((block, index) => <DocxBlockView key={index} block={block} theme={theme} name={name} />)
                : <Text style={{ color: theme.colors.textSecondary }}>{copy.emptyDocument}</Text>}
            {file.truncated && <Text style={{ color: theme.colors.textSecondary }}>{copy.truncated}</Text>}
        </article>
    </div>;
}

// ---------------------------------------------------------------- SVG / HTML

const ZOOMS = ['fit', '50', '100', '150', '200'] as const;

function SvgPreview({ url, name, theme, fill, onError }: { url: string; name: string; theme: Theme; fill: boolean; onError: () => void }) {
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const [zoom, setZoom] = React.useState<(typeof ZOOMS)[number]>('fit');
    const [backdrop, setBackdrop] = React.useState<'light' | 'dark' | 'neutral'>('light');
    // The light canvas stays light in dark theme too: most line art is drawn with dark strokes.
    // The checkerboard carries its own white base for the same reason.
    const background = backdrop === 'light' ? '#F8FAFC' : backdrop === 'dark' ? '#111111'
        : 'repeating-conic-gradient(rgba(128,128,128,0.18) 0% 25%, #FFFFFF 0% 50%) 50% / 16px 16px';
    const fit = zoom === 'fit';
    return <div style={{ display: 'flex', flexDirection: 'column', height: fill ? '100%' : undefined, minHeight: 0, fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' }}>
        <Toolbar theme={theme}>
            <Segmented theme={theme} label={copy.zoom} value={zoom} onChange={setZoom} options={ZOOMS.map(id => ({ id, label: id === 'fit' ? copy.zoomFit : `${id}%` }))} />
            <Segmented theme={theme} label={copy.backdropNeutral} value={backdrop} onChange={setBackdrop} options={[
                { id: 'light', label: copy.backdropLight }, { id: 'dark', label: copy.backdropDark }, { id: 'neutral', label: copy.backdropNeutral },
            ]} />
        </Toolbar>
        <div data-testid="svg-canvas" data-backdrop={backdrop} style={{
            ...scrollBox(fill), flex: fill ? 1 : undefined, minHeight: 0, background, borderRadius: 8, padding: 12, textAlign: 'center',
            ...(fit ? { display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', height: fill ? undefined : 'min(60vh, 560px)' } : null),
        }}>
            {/* Fit fills the canvas and lets object-fit centre the drawing, so a small or huge viewBox is shown whole. */}
            <img src={url} alt={name} onError={onError} data-zoom={zoom} style={fit
                ? { width: '100%', height: '100%', minWidth: 0, minHeight: 0, objectFit: 'contain', display: 'block' }
                : { width: `${zoom}%`, maxWidth: 'none', height: 'auto', display: 'inline-block' }} />
        </div>
    </div>;
}

/** Interactive/static preview copy (zh / en; other locales fall back to en). */
function htmlModeCopy() {
    const zh = getCurrentLanguage().toLowerCase().startsWith('zh');
    return zh
        ? { mode: '预览模式', interactive: '交互', static: '静态', externalHint: '安全沙箱已启用本地交互脚本，外部远程脚本请求已默认拦截。' }
        : { mode: 'Preview mode', interactive: 'Interactive', static: 'Static', externalHint: 'Local interactive scripts are active in an isolated sandbox; external script requests are blocked.' };
}

function HtmlPreview({ source, name, theme, fill, notice, actions }: { source: string; name: string; theme: Theme; fill: boolean; notice?: string | null; actions?: React.ReactNode }) {
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const modeCopy = htmlModeCopy();
    const [mode, setMode] = React.useState<'interactive' | 'static'>('interactive');
    const [canvas, setCanvas] = React.useState<'light' | 'dark'>('light');
    const [viewport, setViewport] = React.useState<'desktop' | 'mobile'>('desktop');
    const interactive = mode === 'interactive';
    const doc = React.useMemo(() => {
        if (interactive) return interactiveHtmlPreview(source, { dark: canvas === 'dark' });
        const page = staticHtmlPreview(source);
        if (canvas === 'light') return page;
        // Inline style is allowed by the preview CSP; scripts and network stay blocked.
        return page.replace('</head>', '<style>:root{color-scheme:dark}html,body{background:#111111;color:#EDEDED}</style></head>');
    }, [source, canvas, interactive]);
    const showExternalHint = React.useMemo(() => interactive && !notice && detectExternalScriptRefs(source), [interactive, notice, source]);
    const dark = canvas === 'dark';
    return <div style={{ display: 'flex', flexDirection: 'column', height: fill ? '100%' : undefined, minHeight: 0 }}>
        <Toolbar theme={theme}>
            <Segmented theme={theme} label={modeCopy.mode} value={mode} onChange={setMode} options={[{ id: 'interactive', label: modeCopy.interactive }, { id: 'static', label: modeCopy.static }]} />
            <Segmented theme={theme} label={copy.canvasLight} value={canvas} onChange={setCanvas} options={[{ id: 'light', label: copy.canvasLight }, { id: 'dark', label: copy.canvasDark }]} />
            <Segmented theme={theme} label={copy.viewportDesktop} value={viewport} onChange={setViewport} options={[{ id: 'desktop', label: copy.viewportDesktop }, { id: 'mobile', label: copy.viewportMobile }]} />
            {actions ? <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>{actions}</div> : null}
        </Toolbar>
        {(notice || showExternalHint) && <div role="note" data-testid="html-preview-external-hint" style={{ fontSize: 12, lineHeight: '17px', color: theme.colors.textSecondary, padding: '0 2px 8px' }}>{notice || modeCopy.externalHint}</div>}
        <div style={{ flex: fill ? 1 : undefined, minHeight: 0, overflowX: 'auto', maxWidth: '100%' }}>
            {/* Never add allow-same-origin / allow-top-navigation / allow-popups: scripts must stay in an opaque origin. */}
            <iframe key={mode} srcDoc={doc} title={name} sandbox={interactive ? 'allow-scripts allow-forms' : ''} referrerPolicy="no-referrer" style={{
                display: 'block', border: viewport === 'mobile' ? `1px solid ${lmcColors(theme).border}` : 0, borderRadius: viewport === 'mobile' ? 12 : 0,
                width: viewport === 'mobile' ? 390 : '100%', maxWidth: viewport === 'mobile' ? 'none' : '100%', margin: '0 auto',
                height: fill ? '100%' : 'min(68vh, 620px)', background: dark ? '#111111' : 'white',
            }} />
        </div>
    </div>;
}

export function RichFilePreview({ file, name, fill = false, htmlNotice, htmlActions }: { file: FilePreviewData; name: string; fill?: boolean; htmlNotice?: string | null; htmlActions?: React.ReactNode }) {
    const { theme } = useUnistyles();
    const [mediaFailed, setMediaFailed] = React.useState(false);
    const table = React.useMemo(() => (file.kind === 'csv' || file.kind === 'tsv')
        ? readTableSample(file.text, file.kind === 'csv' ? ',' : '\t') : null, [file]);
    const unsupported = (message = t('lmc.savedFiles.previewUnsupported')) => <Text style={{ color: theme.colors.textSecondary }}>{message}</Text>;
    const v280 = getV280CopyA(getCurrentLanguage()).preview;
    const lazily = (viewer: React.ReactNode) => <ViewerBoundary fallback={unsupported()}>
        <React.Suspense fallback={unsupported(t('lmc.filePreview.loadingDocument'))}>{viewer}</React.Suspense>
    </ViewerBoundary>;

    if (isRichTextKind(file.kind)) {
        const { kind, text, bytes } = file as Extract<FilePreviewData, { kind: RichTextKind }>;
        const Viewer = TEXT_VIEWERS[kind];
        return lazily(<Viewer text={text} bytes={bytes} name={name} fill={fill} />);
    }
    switch (file.kind) {
        case 'archive':
            return lazily(<ArchivePreviewView file={file} name={name} fill={fill} />);
        case 'xmind':
            return lazily(<XmindPreviewView file={file} name={name} fill={fill} />);
        case 'epub':
            return lazily(<EpubPreviewView file={file} name={name} fill={fill} />);
        case 'lottie':
            return lazily(<LottiePreviewView data={file.data} name={name} fill={fill} />);
        case 'font':
            return lazily(<FontPreviewView data={file.data} name={name} fill={fill} />);
        case 'psd':
            return lazily(<PsdPreviewView data={file.data} name={name} fill={fill} thumbnailOnly={file.thumbnailOnly} />);
        case 'tiff':
            return lazily(<TiffPreviewView data={file.data} name={name} fill={fill} />);
        case 'heic':
            return lazily(<HeicPreviewView data={file.data} blobUrl={file.blobUrl} name={name} fill={fill} />);
        case 'sqlite':
            return lazily(<SqlitePreviewView data={file.data} name={name} fill={fill} />);
        case 'parquet':
            return lazily(<ParquetPreviewView data={file.data} name={name} fill={fill} />);
        case 'model3d':
            return lazily(<Model3dPreviewView data={file.data} format={file.format} name={name} fill={fill} />);
        case 'ai-fallback':
            return lazily(<AiFallbackView name={file.name} fileSizeBytes={file.fileSizeBytes} fill={fill} />);
        case 'image':
            return mediaFailed ? unsupported() : <img src={file.url} alt={name} onError={() => setMediaFailed(true)}
                style={{ width: '100%', height: fill ? '100%' : undefined, maxHeight: fill ? undefined : 600, objectFit: 'contain' }} />;
        case 'svg':
            return mediaFailed ? unsupported() : <SvgPreview url={file.url} name={name} theme={theme} fill={fill} onError={() => setMediaFailed(true)} />;
        case 'audio':
            return mediaFailed ? unsupported(v280.mediaUnsupported) : <div style={{ padding: '16px 0' }}>
                <audio controls preload="metadata" src={file.url} aria-label={name} onError={() => setMediaFailed(true)} style={{ width: '100%' }} />
            </div>;
        case 'video':
            return mediaFailed ? unsupported(v280.mediaUnsupported) : <video controls playsInline preload="metadata" src={file.url} aria-label={name} onError={() => setMediaFailed(true)}
                style={{ display: 'block', width: '100%', height: fill ? '100%' : undefined, maxHeight: fill ? undefined : 'min(60vh, 560px)', background: '#000000', borderRadius: 8 }} />;
        case 'pdf':
            return <PdfCanvasPreview url={file.url} blob={file.blob} name={name} fill={fill} />;
        case 'html':
            return <HtmlPreview source={file.text} name={name} theme={theme} fill={fill} notice={htmlNotice} actions={htmlActions} />;
        case 'json':
            return <JsonPreview file={file} theme={theme} fill={fill} />;
        case 'xlsx':
            return <SpreadsheetPreviewView file={file} fill={fill} name={name} />;
        case 'pptx':
            return <PptxPreviewView file={file} fill={fill} name={name} />;
        case 'docx':
            return <DocxPreviewView file={file} theme={theme} fill={fill} name={name} />;
        case 'csv':
        case 'tsv':
            if (!table) return null;
            return <div style={scrollBox(fill)}>
                <Table rows={table.rows} theme={theme} label={name} />
                {table.truncated && <Text style={{ color: theme.colors.textSecondary }}>{t('lmc.savedFiles.previewTableSample')}</Text>}
            </div>;
        default:
            return null;
    }
}
