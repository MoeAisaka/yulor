import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/lmc/lmcColors';
import { parseDrawio, type DrawioEdge, type DrawioNode, type DrawioPage } from '@/utils/lmc/drawioPreview';
import { textWidth } from '@/utils/lmc/xmindPreview';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { ArrowHead } from './ExcalidrawPreviewView';
import { DrawingCanvas, Highlight, MutedText, SearchInput, ViewerShell } from './viewerParts';
import { SourceFallback } from './SourceFallback';

/** Static draw.io pages: shapes, labels and connectors as plain SVG elements. */
export function DrawioPreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const [pages, setPages] = React.useState<DrawioPage[] | 'failed' | null>(null);
    const [index, setIndex] = React.useState(0);
    const [query, setQuery] = React.useState('');
    const [selected, setSelected] = React.useState<string | null>(null);
    React.useEffect(() => {
        let active = true;
        parseDrawio(text).then(value => { if (active) setPages(value); }, () => { if (active) setPages('failed'); });
        return () => { active = false; };
    }, [text]);
    if (pages === 'failed') return <SourceFallback text={text} name={name} fill={fill} />;
    const page = pages?.[Math.min(index, pages.length - 1)];
    if (!page) return <MutedText theme={theme}>{t('lmc.filePreview.loadingDocument')}</MutedText>;
    const needle = query.trim().toLowerCase();
    const found = needle ? page.nodes.filter(node => node.lines.join(' ').toLowerCase().includes(needle)).slice(0, 100) : [];
    return <ViewerShell fill={fill}>
        {pages!.length > 1 && <div role="tablist" aria-label={t('lmc.filePreview.pages')} style={{ display: 'flex', gap: 4, overflowX: 'auto', paddingTop: 8, flexShrink: 0 }}>
            {pages!.map((item, i) => <button key={i} type="button" role="tab" aria-selected={item === page} onClick={() => { setIndex(i); setSelected(null); }} style={{
                flexShrink: 0, minHeight: 32, padding: '4px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit',
                border: `1px solid ${item === page ? colors.brandBorder : colors.border}`, background: item === page ? colors.brandSoft : theme.colors.surface, color: item === page ? colors.brandInk : theme.colors.textSecondary,
            }}>{item.name || i + 1}</button>)}
        </div>}
        <DrawingCanvas key={index} theme={theme} fill={fill} bounds={page.bounds} label={page.name || name} background={previewPalette.paper}
            toolbar={<SearchInput theme={theme} label={t('lmc.filePreview.searchShapes')} value={query} onChange={setQuery} />}>
            {page.nodes.map(node => <Node key={node.id} node={node} marked={node.id === selected || found.includes(node)} accent={colors.attention} />)}
            {page.edges.map(edge => <Edge key={edge.id} edge={edge} />)}
        </DrawingCanvas>
        {needle && <div style={{ maxHeight: 160, overflow: 'auto', flexShrink: 0, paddingTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {found.map(node => <button key={node.id} type="button" aria-pressed={node.id === selected} onClick={() => setSelected(node.id)} style={{
                minHeight: 32, padding: '4px 10px', borderRadius: 8, border: `1px solid ${node.id === selected ? colors.brandBorder : colors.border}`, background: theme.colors.surface, color: theme.colors.text, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', textAlign: 'left', overflowWrap: 'anywhere',
            }}><Highlight text={node.lines.join(' ')} query={query} /></button>)}
            {!found.length && <MutedText theme={theme}>{t('lmc.filePreview.noMatches')}</MutedText>}
        </div>}
        {page.truncated && <MutedText theme={theme}>{copy.truncated}</MutedText>}
    </ViewerShell>;
}

function Node({ node, marked, accent }: { node: DrawioNode; marked: boolean; accent: string }) {
    const { x, y, width: w, height: h, fill, stroke } = node;
    const line = { fill, stroke, strokeWidth: 1, strokeDasharray: node.dashed ? '4 3' : undefined };
    const polygon = (points: [number, number][]) => <polygon points={points.map(point => point.join(',')).join(' ')} {...line} />;
    const inset = Math.min(w * 0.2, 20);
    let shape: React.ReactNode;
    switch (node.shape) {
        case 'ellipse': shape = <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...line} />; break;
        case 'diamond': shape = polygon([[x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2]]); break;
        case 'triangle': shape = polygon([[x, y], [x + w, y + h / 2], [x, y + h]]); break;
        case 'hexagon': shape = polygon([[x + inset, y], [x + w - inset, y], [x + w, y + h / 2], [x + w - inset, y + h], [x + inset, y + h], [x, y + h / 2]]); break;
        case 'parallelogram': shape = polygon([[x + inset, y], [x + w, y], [x + w - inset, y + h], [x, y + h]]); break;
        case 'cylinder': {
            const cap = Math.min(h / 5, 12);
            shape = <>
                <path d={`M${x} ${y + cap}A${w / 2} ${cap} 0 0 1 ${x + w} ${y + cap}V${y + h - cap}A${w / 2} ${cap} 0 0 1 ${x} ${y + h - cap}Z`} {...line} />
                <path d={`M${x} ${y + cap}A${w / 2} ${cap} 0 0 0 ${x + w} ${y + cap}`} {...line} fill="none" />
            </>;
            break;
        }
        case 'swimlane': shape = <>
            <rect x={x} y={y} width={w} height={h} {...line} fill="none" />
            <rect x={x} y={y} width={w} height={Math.min(node.headerSize, h)} {...line} />
        </>; break;
        default: shape = <rect x={x} y={y} width={w} height={h} rx={node.shape === 'rounded' ? Math.min(w, h) * 0.15 : 0} {...line} />;
    }
    const lineHeight = node.fontSize * 1.2;
    const block = node.lines.length * lineHeight;
    const area = node.shape === 'swimlane' ? Math.min(node.headerSize, h) : h;
    const top = node.verticalAlign === 'top' ? y + 4 : node.verticalAlign === 'bottom' ? y + area - block - 4 : y + (area - block) / 2;
    const anchor = node.align === 'middle' ? x + w / 2 : node.align === 'end' ? x + w - 4 : x + 4;
    return <g>
        {shape}
        {marked && <rect x={x - 4} y={y - 4} width={w + 8} height={h + 8} rx={6} fill="none" stroke={accent} strokeWidth={3} />}
        {node.lines.map((text, i) => <text key={i} x={anchor} y={top + i * lineHeight + node.fontSize * 0.95} fontSize={node.fontSize} fontWeight={node.bold ? 600 : 400} textAnchor={node.align} fill={node.fontColor ?? previewPalette.matchInk}>{text}</text>)}
    </g>;
}

function Edge({ edge }: { edge: DrawioEdge }) {
    const { points, stroke } = edge;
    // The label sits halfway along the longest stretch, where there is room for it.
    let longest = 1;
    for (let i = 1; i < points.length; i += 1) if (length(points, i) > length(points, longest)) longest = i;
    const [a, b] = [points[longest - 1], points[longest]];
    const labelWidth = Math.max(0, ...edge.lines.map(line => textWidth(line, 11))) + 6;
    const labelHeight = edge.lines.length * 13 + 2;
    return <g>
        <polyline points={points.map(point => point.join(',')).join(' ')} fill="none" stroke={stroke} strokeWidth={1} strokeDasharray={edge.dashed ? '4 3' : undefined} />
        {edge.endArrow && <ArrowHead tip={points[points.length - 1]} from={points[points.length - 2]} stroke={stroke} width={1} filled />}
        {edge.startArrow && <ArrowHead tip={points[0]} from={points[1]} stroke={stroke} width={1} filled />}
        {edge.lines.length > 0 && <rect x={(a[0] + b[0] - labelWidth) / 2} y={(a[1] + b[1] - labelHeight) / 2} width={labelWidth} height={labelHeight} fill={previewPalette.paper} />}
        {edge.lines.map((text, i) => <text key={i} x={(a[0] + b[0]) / 2} y={(a[1] + b[1]) / 2 + 4 + (i - (edge.lines.length - 1) / 2) * 13} fontSize={11} textAnchor="middle" fill={previewPalette.matchInk}>{text}</text>)}
    </g>;
}

const length = (points: [number, number][], i: number) => Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
