import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { highlightLines } from '@/components/diff/engine/highlight';
import { lmcColors } from '@/components/lmc/lmcColors';
import { uiTones } from '@/components/ui/tokens';
import { parseNotebook, type NotebookCell, type NotebookOutput } from '@/utils/lmc/ipynbPreview';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { EmbeddedImage, MONO_STACK, MutedText, Pill, SandboxedHtml, StatusText, ToolButton, Toolbar, ViewerBody, ViewerShell, copyText, type PreviewTheme } from './viewerParts';
import { SourceFallback } from './SourceFallback';

const PAGE = 50;

/** Jupyter notebook: cells with their saved outputs. Nothing runs. */
export function IpynbPreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const notebook = React.useMemo(() => parseNotebook(text), [text]);
    const [shown, setShown] = React.useState(PAGE);
    if (!notebook) return <SourceFallback text={text} name={name} fill={fill} />;
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <Pill theme={theme} tone="accent">{notebook.language}</Pill>
            <StatusText theme={theme}>{copy.items(notebook.cells.length)}</StatusText>
        </Toolbar>
        <ViewerBody fill={fill} label={name}>
            <div style={{ maxWidth: 960, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14, paddingBottom: 20 }}>
                {notebook.cells.slice(0, shown).map((cell, index) => <Cell key={index} cell={cell} language={notebook.language} theme={theme} />)}
                {shown < notebook.cells.length && <div><ToolButton theme={theme} label={t('lmc.filePreview.showMore')} onClick={() => setShown(value => value + PAGE)} /></div>}
                {notebook.truncated && <MutedText theme={theme}>{copy.truncated}</MutedText>}
            </div>
        </ViewerBody>
    </ViewerShell>;
}

function Cell({ cell, language, theme }: { cell: NotebookCell; language: string; theme: PreviewTheme }) {
    if (cell.type === 'markdown') return <MarkdownView markdown={cell.source} presentation="prose" inferOptions={false} />;
    if (cell.type !== 'code') return <Pre theme={theme}>{cell.source}</Pre>;
    const label = cell.count ?? ' ';
    return <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <span style={{ fontFamily: MONO_STACK, fontSize: 12, color: theme.colors.textLink }}>In [{label}]:</span>
            <span style={{ marginLeft: 'auto' }}><CopyButton text={cell.source} theme={theme} /></span>
        </div>
        <CodeBlock source={cell.source} language={language} theme={theme} />
        {cell.outputs.map((output, index) => <div key={index} style={{ marginTop: 8 }}><Output output={output} count={cell.count} theme={theme} /></div>)}
    </section>;
}

function CopyButton({ text, theme }: { text: string; theme: PreviewTheme }) {
    const [copied, setCopied] = React.useState(false);
    React.useEffect(() => {
        if (!copied) return;
        const timer = setTimeout(() => setCopied(false), 1800);
        return () => clearTimeout(timer);
    }, [copied]);
    return <ToolButton theme={theme} label={t(copied ? 'common.copied' : 'common.copy')} onClick={() => void copyText(text).then(setCopied)} />;
}

function Pre({ children, theme, tone }: { children: React.ReactNode; theme: PreviewTheme; tone?: 'danger' | 'warning' }) {
    const palette = tone ? uiTones(theme)[tone] : null;
    return <pre style={{ margin: 0, padding: '10px 12px', borderRadius: 8, overflow: 'auto', maxHeight: 420, fontFamily: MONO_STACK, fontSize: 13, lineHeight: '20px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: palette?.fg ?? theme.colors.text, background: palette?.bg ?? theme.colors.surfaceHigh }}>{children}</pre>;
}

function CodeBlock({ source, language, theme }: { source: string; language: string; theme: PreviewTheme }) {
    const syntax = theme.colors.diff?.syntax;
    const lines = React.useMemo(() => {
        const runs = highlightLines(source, language);
        return source.split('\n').map((line, i) => {
            let at = 0;
            return (runs[i] ?? []).map(run => ({ kind: run.k, text: line.slice(at, at += run.n) }));
        });
    }, [source, language]);
    return <pre style={{ margin: 0, padding: '10px 12px', borderRadius: 8, border: `1px solid ${lmcColors(theme).border}`, overflowX: 'auto', fontFamily: MONO_STACK, fontSize: 13, lineHeight: '20px', color: theme.colors.text, background: theme.colors.surfaceHigh }}>
        {lines.map((runs, i) => <React.Fragment key={i}>{i > 0 && '\n'}{runs.map((run, j) => <span key={j} style={{ color: syntax?.[run.kind] }}>{run.text}</span>)}</React.Fragment>)}
    </pre>;
}

/** A sandboxed frame cannot report its height, so size it from the rows and blocks in the markup. */
export function estimateHeight(html: string): number {
    const rows = html.match(/<(?:tr|p|li|br|pre|h[1-6])\b/gi)?.length ?? 0;
    return /<(?:img|svg|canvas|video)\b/i.test(html) ? 420 : Math.min(Math.max(rows * 30 + 60, 110), 480);
}

function Output({ output, count, theme }: { output: NotebookOutput; count: number | null; theme: PreviewTheme }) {
    switch (output.type) {
        case 'stream': return <Pre theme={theme} tone={output.stderr ? 'warning' : undefined}>{output.text}</Pre>;
        case 'error': return <Pre theme={theme} tone="danger">{output.traceback || `${output.name}: ${output.message}`}</Pre>;
        case 'image': return <EmbeddedImage image={{ blob: output.blob, mime: output.mime, alt: '' }} fallbackAlt={t('lmc.filePreview.imageAlt')} style={{ background: output.mime === 'image/svg+xml' ? previewPalette.paper : undefined }} />;
        case 'html': return <SandboxedHtml html={output.html} title={`Out [${count ?? ' '}]`} height={`${estimateHeight(output.html)}px`} />;
        default: return <Pre theme={theme}>{output.text}</Pre>;
    }
}
