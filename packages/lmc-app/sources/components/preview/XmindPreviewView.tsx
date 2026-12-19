import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/lmc/lmcColors';
import { layoutMindmap, type MindTopic, type XmindPreview } from '@/utils/lmc/xmindPreview';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { DrawingCanvas, MutedText, Pill, Segmented, ToolButton, Toolbar, ViewerBody, ViewerShell, type PreviewTheme } from './viewerParts';

function parentIds(root: MindTopic, fromDepth: number): string[] {
    const out: string[] = [];
    const walk = (topic: MindTopic, depth: number) => {
        if (!topic.children.length) return;
        if (depth >= fromDepth) out.push(topic.id);
        topic.children.forEach(child => walk(child, depth + 1));
    };
    walk(root, 0);
    return out;
}

/** Mind map viewer: a drawn map or an outline, sharing what is folded. */
export function XmindPreviewView({ file, name, fill }: { file: XmindPreview; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const [index, setIndex] = React.useState(0);
    const [mode, setMode] = React.useState<'map' | 'outline'>('map');
    const sheet = file.sheets[index];
    // A large map opens folded past its third level, so the first view is readable and quick.
    const initial = React.useCallback((root: MindTopic) => new Set(parentIds(root, 0).length > 150 ? parentIds(root, 2) : []), []);
    const [collapsed, setCollapsed] = React.useState<ReadonlySet<string>>(() => initial(sheet.root));
    const toggle = (id: string) => setCollapsed(previous => {
        const next = new Set(previous);
        if (!next.delete(id)) next.add(id);
        return next;
    });
    const [selected, setSelected] = React.useState<MindTopic | null>(null);
    const layout = React.useMemo(() => layoutMindmap(sheet.root, collapsed), [sheet, collapsed]);

    return <ViewerShell fill={fill}>
        {file.sheets.length > 1 && <div role="tablist" aria-label={copy.sheets} style={{ display: 'flex', gap: 4, overflowX: 'auto', paddingTop: 8, flexShrink: 0 }}>
            {file.sheets.map((item, i) => <button key={i} type="button" role="tab" aria-selected={i === index} onClick={() => { setIndex(i); setSelected(null); setCollapsed(initial(item.root)); }} style={{
                flexShrink: 0, minHeight: 32, padding: '4px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit',
                border: `1px solid ${i === index ? colors.brandBorder : colors.border}`, background: i === index ? colors.brandSoft : theme.colors.surface, color: i === index ? colors.brandInk : theme.colors.textSecondary,
            }}>{item.title || i + 1}</button>)}
        </div>}
        <Toolbar theme={theme}>
            <Segmented theme={theme} label={t('lmc.filePreview.viewMode')} value={mode} onChange={setMode} options={[{ id: 'map', label: t('lmc.filePreview.mindmap') }, { id: 'outline', label: t('lmc.filePreview.outline') }]} />
            <ToolButton theme={theme} label={copy.expandAll} onClick={() => setCollapsed(new Set())} />
            <ToolButton theme={theme} label={copy.collapseAll} onClick={() => setCollapsed(new Set(parentIds(sheet.root, 1)))} />
        </Toolbar>
        {mode === 'outline'
            ? <ViewerBody fill={fill} label={name}><Outline topic={sheet.root} depth={0} collapsed={collapsed} onToggle={toggle} theme={theme} /></ViewerBody>
            : <DrawingCanvas key={index} theme={theme} fill={fill} label={name} bounds={{ x: -16, y: -16, width: layout.width + 48, height: layout.height + 32 }}>
                {layout.edges.map(({ from, to }) => {
                    const x1 = from.x + from.width;
                    const y1 = from.y + from.height / 2;
                    const y2 = to.y + to.height / 2;
                    const middle = (x1 + to.x) / 2;
                    return <path key={to.topic.id} d={`M${x1} ${y1}C${middle} ${y1} ${middle} ${y2} ${to.x} ${y2}`} fill="none" stroke={colors.idle} strokeWidth={1.5} />;
                })}
                {layout.nodes.map(node => {
                    const { topic, lines } = node;
                    const main = node.depth === 0;
                    return <g key={topic.id}>
                        <g onClick={() => setSelected(topic)} style={{ cursor: topic.notes || topic.href ? 'pointer' : undefined }}>
                            <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={8} fill={main ? colors.brand : theme.colors.surface} stroke={selected === topic ? colors.brandInk : main ? colors.brand : colors.border} strokeWidth={selected === topic ? 2 : 1} />
                            {lines.map((line, i) => <text key={i} x={node.x + 12} y={node.y + 20 + i * 18} fontSize={13} fontWeight={node.depth < 2 ? 600 : 400} fill={main ? colors.onBrand : theme.colors.text}>{line}</text>)}
                            {topic.labels && <text x={node.x + 12} y={node.y + node.height - 8} fontSize={11} fill={main ? colors.onBrand : theme.colors.textSecondary}>{topic.labels.join('  ')}</text>}
                            {topic.notes && <circle cx={node.x + node.width - 6} cy={node.y + 6} r={4} fill={colors.attention}><title>{topic.notes}</title></circle>}
                        </g>
                        {topic.children.length > 0 && !main && <g role="button" aria-label={`${node.collapsed ? copy.expandAll : copy.collapseAll} ${topic.title}`} onClick={() => toggle(topic.id)} style={{ cursor: 'pointer' }}>
                            <circle cx={node.x + node.width + 8} cy={node.y + node.height / 2} r={8} fill={theme.colors.surface} stroke={colors.idle} />
                            <text x={node.x + node.width + 8} y={node.y + node.height / 2 + 4} fontSize={11} textAnchor="middle" fill={theme.colors.textSecondary}>{node.collapsed ? topic.children.length : '−'}</text>
                        </g>}
                    </g>;
                })}
            </DrawingCanvas>}
        {mode === 'map' && selected && (selected.notes || selected.href) && <aside style={{ position: 'relative', maxHeight: 180, overflow: 'auto', flexShrink: 0, marginTop: 8, padding: '10px 14px', borderRadius: 8, background: theme.colors.surfaceHigh, color: theme.colors.text, fontSize: 13, lineHeight: 1.6 }}>
            <strong>{selected.title}</strong>
            <TopicDetails topic={selected} theme={theme} />
        </aside>}
        {file.truncated && <MutedText theme={theme}>{copy.truncated}</MutedText>}
    </ViewerShell>;
}

function TopicDetails({ topic, theme }: { topic: MindTopic; theme: PreviewTheme }) {
    return <>
        {topic.href && <div><a href={topic.href} target="_blank" rel="noopener noreferrer nofollow" style={{ color: theme.colors.textLink, overflowWrap: 'anywhere' }}>{topic.href}</a></div>}
        {topic.notes && <div style={{ color: theme.colors.textSecondary, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{topic.notes}</div>}
    </>;
}

function Outline({ topic, depth, collapsed, onToggle, theme }: { topic: MindTopic; depth: number; collapsed: ReadonlySet<string>; onToggle: (id: string) => void; theme: PreviewTheme }) {
    const open = !collapsed.has(topic.id);
    return <div style={{ paddingLeft: depth ? 18 : 0, color: theme.colors.text, fontSize: depth ? 14 : 16, lineHeight: 1.6 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', padding: '3px 0' }}>
            {topic.children.length
                ? <button type="button" aria-expanded={open} aria-label={topic.title} onClick={() => onToggle(topic.id)} style={{ width: 24, height: 24, flexShrink: 0, border: 0, padding: 0, background: 'transparent', color: theme.colors.textSecondary, cursor: 'pointer', fontSize: 13 }}>{open ? '▾' : '▸'}</button>
                : <span aria-hidden style={{ width: 24, flexShrink: 0, textAlign: 'center', color: theme.colors.textSecondary }}>•</span>}
            <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <span style={{ fontWeight: depth < 2 ? 600 : 400, whiteSpace: 'pre-wrap' }}>{topic.title}</span>
                {topic.labels?.map((label, i) => <span key={i} style={{ marginLeft: 6 }}><Pill theme={theme} tone="accent">{label}</Pill></span>)}
                <div style={{ fontSize: 13 }}><TopicDetails topic={topic} theme={theme} /></div>
            </div>
        </div>
        {open && topic.children.map(child => <Outline key={child.id} topic={child} depth={depth + 1} collapsed={collapsed} onToggle={onToggle} theme={theme} />)}
    </div>;
}
