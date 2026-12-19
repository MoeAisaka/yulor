import * as React from 'react';
import { uiTones, type UiTone } from '@/components/ui/tokens';
import { staticHtmlPreview } from '@/utils/lmc/filePreview';
import { previewPalette } from '@/utils/lmc/previewPalette';
import type { Bounds } from '@/utils/lmc/svgSafety';
import { t } from '@/text';
import { StatusText, ToolButton, Toolbar, type PreviewTheme } from './previewChrome';

/** Larger pieces for the viewers that load on demand; `previewChrome` holds what every preview needs. */
export * from './previewChrome';

/** Column that fills the workspace panel, or grows with its content on a page. */
export function ViewerShell({ fill, children, onKeyDown }: { fill: boolean; children: React.ReactNode; onKeyDown?: React.KeyboardEventHandler }) {
    return <div onKeyDown={onKeyDown} style={{ display: 'flex', flexDirection: 'column', height: fill ? '100%' : undefined, minHeight: 0, minWidth: 0, boxSizing: 'border-box', padding: fill ? '0 12px' : undefined }}>{children}</div>;
}

/** Scrolling body of a viewer. */
export function ViewerBody({ fill, label, children, style, scrollRef }: { fill: boolean; label?: string; children: React.ReactNode; style?: React.CSSProperties; scrollRef?: React.Ref<HTMLDivElement> }) {
    return <div ref={scrollRef} tabIndex={0} role="region" aria-label={label} style={{ overflow: 'auto', minWidth: 0, minHeight: 0, maxHeight: fill ? undefined : 'min(65vh, 640px)', flex: fill ? 1 : undefined, ...style }}>{children}</div>;
}

export function Pill({ theme, tone = 'neutral', children, title }: { theme: PreviewTheme; tone?: UiTone; children: React.ReactNode; title?: string }) {
    const palette = uiTones(theme)[tone];
    return <span title={title} style={{ display: 'inline-block', padding: '1px 8px', borderRadius: 999, fontSize: 11, lineHeight: '18px', whiteSpace: 'nowrap', color: palette.fg, background: palette.bg }}>{children}</span>;
}

export function MutedText({ theme, children }: { theme: PreviewTheme; children: React.ReactNode }) {
    return <div style={{ fontSize: 13, lineHeight: 1.5, color: theme.colors.textSecondary, padding: '8px 0' }}>{children}</div>;
}

/** Text with each case-insensitive hit marked. */
export function Highlight({ text, query }: { text: string; query: string }) {
    const needle = query.trim().toLowerCase();
    const source = text.toLowerCase();
    // Lower-casing changes the length of a few letters; offsets would then be wrong.
    if (!needle || source.length !== text.length) return <>{text}</>;
    const parts: React.ReactNode[] = [];
    let from = 0;
    for (let at = source.indexOf(needle); at >= 0 && parts.length < 400; at = source.indexOf(needle, from)) {
        parts.push(text.slice(from, at), <mark key={at} style={{ background: previewPalette.matchFill, color: previewPalette.matchInk }}>{text.slice(at, at + needle.length)}</mark>);
        from = at + needle.length;
    }
    return <>{parts}{text.slice(from)}</>;
}

/** Saves bytes from inside a document. Always a plain download, whatever the file claims to be. */
export function downloadBytes(name: string, bytes: Uint8Array) {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    // Entry names come from the file: keep the last segment, without control characters.
    // eslint-disable-next-line no-control-regex
    link.download = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '') || 'download';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const READING_STYLE = 'body{margin:0;padding:16px 20px;font:16px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Noto Sans SC",sans-serif;overflow-wrap:anywhere}img,table{max-width:100%;height:auto}pre{white-space:pre-wrap}';

/**
 * HTML from inside a file (mail, book chapter, notebook output). The empty
 * sandbox gives it an opaque origin without scripts, forms or navigation, and
 * the document's own policy blocks every network request.
 */
export function SandboxedHtml({ html, title, dark = false, height, fill = false, maxWidth }: { html: string; title: string; dark?: boolean; height?: string; fill?: boolean; maxWidth?: number }) {
    const doc = React.useMemo(() => {
        const column = maxWidth ? `body{max-width:${maxWidth}px;margin:0 auto}` : '';
        const ground = dark ? `:root{color-scheme:dark}html,body{background:${previewPalette.backdrop.dark};color:${previewPalette.darkInk}}` : '';
        // Placed before the document's own styles, which may override the typography but never the policy.
        return staticHtmlPreview(html).replace('</head>', () => `<style>${READING_STYLE}${column}${ground}</style></head>`);
    }, [html, dark, maxWidth]);
    return <iframe srcDoc={doc} title={title} sandbox="" referrerPolicy="no-referrer" style={{
        display: 'block', width: '100%', height: height ?? (fill ? '100%' : 'min(60vh, 560px)'), border: 0, borderRadius: 8, background: dark ? previewPalette.backdrop.dark : previewPalette.paper,
    }} />;
}

export type Backdrop = keyof typeof previewPalette.backdrop;

const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

/** A drawing with zoom controls. It starts fitted to the width; zooming scrolls inside the frame. */
export function DrawingCanvas({ theme, fill, bounds, label, toolbar, background, filter, children }: {
    theme: PreviewTheme; fill: boolean; bounds: Bounds; label: string; toolbar?: React.ReactNode; background?: string; filter?: string; children: React.ReactNode;
}) {
    const frame = React.useRef<HTMLDivElement | null>(null);
    const drawing = React.useRef<SVGSVGElement | null>(null);
    const [zoom, setZoom] = React.useState<number | null>(null);
    const step = (direction: 1 | -1) => {
        // From "fit", continue from the size that is on screen.
        const current = zoom ?? ((drawing.current?.getBoundingClientRect().width || bounds.width) / bounds.width);
        const next = direction > 0 ? ZOOM_STEPS.find(value => value > current * 1.01) : [...ZOOM_STEPS].reverse().find(value => value < current * 0.99);
        if (next) setZoom(next);
    };
    return <>
        <Toolbar theme={theme}>
            <ToolButton theme={theme} label={t('lmc.filePreview.zoomOut')} onClick={() => step(-1)}>−</ToolButton>
            {zoom !== null && <StatusText theme={theme}>{Math.round(zoom * 100)}%</StatusText>}
            <ToolButton theme={theme} label={t('lmc.filePreview.zoomIn')} onClick={() => step(1)}>+</ToolButton>
            <ToolButton theme={theme} label={t('lmc.filePreview.fitWidth')} pressed={zoom === null} onClick={() => setZoom(null)} />
            {toolbar}
        </Toolbar>
        <ViewerBody fill={fill} label={label} scrollRef={frame} style={{ background: background ?? theme.colors.surfaceHigh, borderRadius: 8, textAlign: 'center' }}>
            <svg ref={drawing} role="img" aria-label={label} xmlns="http://www.w3.org/2000/svg" viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} style={{
                display: 'inline-block', filter, height: 'auto',
                // A small drawing is not blown up past its natural size just to fill the frame.
                ...(zoom === null ? { width: '100%', maxWidth: Math.max(bounds.width * 1.5, 320) } : { width: bounds.width * zoom, maxWidth: 'none' }),
            }}>{children}</svg>
        </ViewerBody>
    </>;
}
