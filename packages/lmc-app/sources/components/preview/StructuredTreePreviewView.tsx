import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { parseStructured, visibleTreeRows, type TreeNode } from '@/utils/lmc/structuredTreePreview';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { CodeTextPreview } from './CodeTextPreview';
import { Highlight, MONO_STACK, MutedText, SearchInput, Segmented, StatusText, ToolButton, Toolbar, ViewerBody, ViewerShell } from './viewerParts';

const PAGE = 1000;
const KINDS: Record<TreeNode['type'], 'string' | 'number' | 'keyword' | 'comment'> = { map: 'comment', list: 'comment', element: 'string', string: 'string', number: 'number', date: 'number', boolean: 'keyword', null: 'keyword' };

/** YAML, TOML, XML and property lists: a collapsible tree beside the source. */
export function StructuredTreePreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const syntax = theme.colors.diff?.syntax;
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const root = React.useMemo(() => parseStructured(text, name), [text, name]);
    const [mode, setMode] = React.useState<'tree' | 'source'>('tree');
    const [query, setQuery] = React.useState('');
    const [limit, setLimit] = React.useState(PAGE);
    /** Every node is open or shut by depth, except the ones the reader has flipped. */
    const [depth, setDepth] = React.useState(2);
    const [flipped, setFlipped] = React.useState<ReadonlySet<string>>(new Set());
    const view = React.useMemo(() => (root ? visibleTreeRows(root, (id, level) => (level < depth) !== flipped.has(id), query, limit) : null), [root, depth, flipped, query, limit]);
    // Nothing to switch to: show the source without a toolbar of its own.
    if (!root || !view) return <CodeTextPreview text={text} name={name} fill={fill} />;
    const setAll = (level: number) => { setDepth(level); setFlipped(new Set()); };
    const toggle = (id: string) => setFlipped(previous => {
        const next = new Set(previous);
        if (!next.delete(id)) next.add(id);
        return next;
    });
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <Segmented theme={theme} label={t('lmc.filePreview.viewMode')} value={mode} onChange={setMode} options={[{ id: 'tree', label: t('lmc.filePreview.tree') }, { id: 'source', label: t('lmc.filePreview.source') }]} />
            {mode === 'tree' && <>
                <ToolButton theme={theme} label={copy.expandAll} onClick={() => setAll(Infinity)} />
                <ToolButton theme={theme} label={copy.collapseAll} onClick={() => setAll(0)} />
                <SearchInput theme={theme} label={t('lmc.filePreview.searchText')} value={query} onChange={value => { setQuery(value); setLimit(PAGE); }} />
                {query.trim() && <StatusText theme={theme}>{view.matches ? t('lmc.filePreview.matchCount', { count: view.matches }) : t('lmc.filePreview.noMatches')}</StatusText>}
            </>}
        </Toolbar>
        {mode === 'source' ? <div style={{ flex: fill ? 1 : undefined, minHeight: 0 }}><CodeTextPreview text={text} name={name} fill={fill} /></div>
            : <ViewerBody fill={fill} label={name} style={{ fontFamily: MONO_STACK, fontSize: 13, lineHeight: '20px', color: theme.colors.text }}>
                {view.rows.map(row => <div key={row.id} style={{ display: 'flex', gap: 4, padding: '2px 0', paddingLeft: Math.min(row.depth, 20) * 18 }}>
                    {row.expandable
                        ? <button type="button" aria-expanded={row.open} aria-label={row.label} disabled={Boolean(query.trim())} onClick={() => toggle(row.id)} style={{ width: 24, height: 20, flexShrink: 0, border: 0, padding: 0, background: 'transparent', color: theme.colors.textSecondary, cursor: 'pointer' }}>{row.open ? '▾' : '▸'}</button>
                        : <span style={{ width: 24, flexShrink: 0 }} />}
                    <span style={{ minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                        <span style={{ color: syntax?.attr }}><Highlight text={row.label} query={query} /></span>
                        {row.node.children
                            ? <span style={{ color: theme.colors.textSecondary }}>{!row.open && ` ${copy.items(row.node.children.length)}`}</span>
                            : <>: <span style={{ color: syntax?.[KINDS[row.node.type]] }}><Highlight text={row.node.value ?? ''} query={query} /></span></>}
                    </span>
                </div>)}
                {view.more && <div style={{ padding: 8 }}><ToolButton theme={theme} label={t('lmc.filePreview.showMore')} onClick={() => setLimit(value => value + PAGE)} /></div>}
                {!view.rows.length && <MutedText theme={theme}>{t('lmc.filePreview.noMatches')}</MutedText>}
            </ViewerBody>}
    </ViewerShell>;
}
