import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { RichFilePreview } from '@/components/RichFilePreview';
import { lmcColors } from '@/components/lmc/lmcColors';
import { buildArchiveTree, type ArchiveEntry, type ArchiveNode, type ArchivePreview } from '@/utils/lmc/archivePreview';
import { getFilePreviewKind, readFilePreview, type FilePreviewData } from '@/utils/lmc/filePreview';
import { fileSize } from '@/utils/fileSize';
import { t } from '@/text';
import { CodeTextPreview } from './CodeTextPreview';
import { Highlight, MutedText, Pill, SearchInput, StatusText, ToolButton, Toolbar, ViewerBody, ViewerShell, downloadBytes, type PreviewTheme } from './viewerParts';

const MAX_ROWS = 1000;
const BLOCKED = { link: 'lmc.filePreview.entryLink', device: 'lmc.filePreview.entryDevice', encrypted: 'lmc.filePreview.entryEncrypted', tooLarge: 'lmc.filePreview.entryTooLarge' } as const;

interface Row { node: ArchiveNode; depth: number; open: boolean }

function visibleRows(root: ArchiveNode, open: ReadonlySet<string>, query: string): { rows: Row[]; more: boolean } {
    const needle = query.trim().toLowerCase();
    const rows: Row[] = [];
    let more = false;
    const matches = (node: ArchiveNode): boolean => (node.entry ? node.path.toLowerCase().includes(needle) : node.path.toLowerCase().includes(needle) || node.children.some(matches));
    const walk = (nodes: ArchiveNode[], depth: number) => {
        for (const node of nodes) {
            if (needle && !matches(node)) continue;
            if (rows.length >= MAX_ROWS) { more = true; return; }
            const expanded = !node.entry && (needle ? true : open.has(node.path));
            rows.push({ node, depth, open: expanded });
            if (expanded) walk(node.children, depth + 1);
        }
    };
    walk(root.children, 0);
    return { rows, more };
}

/** Folder browser for archives. Opening a file inside shows it beside the list, one level deep. */
export function ArchivePreviewView({ file, name, fill }: { file: ArchivePreview; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tree = React.useMemo(() => buildArchiveTree(file.entries), [file]);
    const [open, setOpen] = React.useState<ReadonlySet<string>>(() => {
        // A single top folder is only a wrapper; open through it.
        const out = new Set<string>();
        for (let node = tree; node.children.length === 1 && !node.children[0].entry; node = node.children[0]) out.add(node.children[0].path);
        return out;
    });
    const [query, setQuery] = React.useState('');
    const single = file.format === 'gzip' && !file.entries[0]?.blocked ? file.entries[0] : undefined;
    const [selected, setSelected] = React.useState<ArchiveEntry | null>(single ?? null);
    const [failed, setFailed] = React.useState<string | null>(null);
    const { rows, more } = React.useMemo(() => visibleRows(tree, open, query), [tree, open, query]);

    if (file.problem) return <MutedText theme={theme}>{t(file.problem === 'tooLarge' ? 'lmc.filePreview.archiveTooLarge' : 'lmc.filePreview.archiveDamaged')}</MutedText>;

    const toggle = (path: string) => setOpen(previous => {
        const next = new Set(previous);
        if (!next.delete(path)) next.add(path);
        return next;
    });
    const download = async (entry: ArchiveEntry) => {
        setFailed(null);
        try { downloadBytes(entry.path, await file.extract(entry.path)); } catch { setFailed(entry.path); }
    };

    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <SearchInput theme={theme} label={t('lmc.filePreview.searchFiles')} value={query} onChange={setQuery} />
            <StatusText theme={theme}>{t('lmc.filePreview.fileCount', { count: tree.files })} · {t('lmc.filePreview.unpackedSize', { size: fileSize(tree.size) })}</StatusText>
            {tree.size > 0 && file.archiveSize < tree.size && <Pill theme={theme}>{t('lmc.filePreview.compressionRatio', { percent: Math.max(1, Math.round(file.archiveSize / tree.size * 100)) })}</Pill>}
        </Toolbar>
        {failed && <div role="alert"><MutedText theme={theme}>{t('lmc.filePreview.entryFailed')} {failed}</MutedText></div>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, flex: fill ? 1 : undefined, minHeight: 0, overflow: fill ? 'auto' : undefined }}>
            <ViewerBody fill={false} label={name} style={{ flex: '1 1 260px', maxHeight: fill ? '100%' : undefined, border: `1px solid ${colors.border}`, borderRadius: 8 }}>
                {rows.map(({ node, depth, open: expanded }) => {
                    const { entry } = node;
                    const active = entry && selected?.path === entry.path;
                    return <div key={`${entry ? 'f' : 'd'}:${node.path}`} style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 36, paddingRight: 8, paddingLeft: 8 + Math.min(depth, 12) * 16, background: active ? colors.brandSoft : undefined, borderBottom: `1px solid ${theme.colors.divider}` }}>
                        <button type="button" aria-expanded={entry ? undefined : expanded} aria-current={active || undefined} disabled={Boolean(entry?.blocked)} title={node.path}
                            onClick={() => (entry ? setSelected(entry) : toggle(node.path))} style={{
                                flex: 1, minWidth: 0, minHeight: 36, border: 0, background: 'transparent', padding: 0, textAlign: 'left', cursor: entry?.blocked ? 'default' : 'pointer', fontFamily: 'inherit', fontSize: 13,
                                color: entry?.blocked ? theme.colors.textSecondary : theme.colors.text, overflowWrap: 'anywhere',
                            }}>
                            <span aria-hidden style={{ display: 'inline-block', width: 16, color: theme.colors.textSecondary }}>{entry ? '' : expanded ? '▾' : '▸'}</span>
                            <Highlight text={entry ? node.name : `${node.name}/`} query={query} />
                        </button>
                        {entry?.blocked && <Pill theme={theme}>{t(BLOCKED[entry.blocked])}</Pill>}
                        <span style={{ fontSize: 12, color: theme.colors.textSecondary, whiteSpace: 'nowrap' }}>{entry ? fileSize(node.size) : node.files}</span>
                        {entry && !entry.blocked && <ToolButton theme={theme} label={`${t('lmc.files.download')} ${node.name}`} onClick={() => void download(entry)}>↓</ToolButton>}
                    </div>;
                })}
                {!rows.length && <div style={{ padding: '0 12px' }}><MutedText theme={theme}>{t('lmc.filePreview.noMatches')}</MutedText></div>}
                {(more || file.truncated) && <div style={{ padding: '0 12px' }}><MutedText theme={theme}>…</MutedText></div>}
            </ViewerBody>
            <div style={{ flex: '2 1 340px', minWidth: 0, minHeight: fill ? 320 : undefined, height: fill ? '100%' : undefined, display: 'flex', flexDirection: 'column' }}>
                {selected
                    ? <EntryPreview key={selected.path} archive={file} entry={selected} theme={theme} fill={fill} onClose={() => setSelected(null)} />
                    : <MutedText theme={theme}>{t('lmc.filePreview.selectEntry')}</MutedText>}
            </div>
        </div>
    </ViewerShell>;
}

type EntryState = { status: 'loading' } | { status: 'message'; message: string } | { status: 'ready'; preview: FilePreviewData };

function EntryPreview({ archive, entry, theme, fill, onClose }: { archive: ArchivePreview; entry: ArchiveEntry; theme: PreviewTheme; fill: boolean; onClose: () => void }) {
    const [state, setState] = React.useState<EntryState>({ status: 'loading' });
    const name = entry.path.split('/').pop()!;
    React.useEffect(() => {
        let active = true;
        let url: string | null = null;
        const kind = getFilePreviewKind(name);
        // One level only: an archive inside an archive is never unpacked.
        if (!kind || kind === 'archive') {
            setState({ status: 'message', message: t(kind ? 'lmc.filePreview.nestedArchive' : 'lmc.savedFiles.previewUnsupported') });
            return;
        }
        void (async () => {
            try {
                const bytes = await archive.extract(entry.path);
                const preview = await readFilePreview(new Blob([bytes as BlobPart]), kind, name);
                if ('url' in preview) {
                    if (!active) URL.revokeObjectURL(preview.url);
                    else url = preview.url;
                }
                if (active) setState({ status: 'ready', preview });
            } catch {
                if (active) setState({ status: 'message', message: t('lmc.filePreview.entryFailed') });
            }
        })();
        return () => {
            active = false;
            if (url) URL.revokeObjectURL(url);
        };
    }, [archive, entry, name]);
    return <>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingBottom: 8, flexShrink: 0 }}>
            <strong style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: theme.colors.text, overflowWrap: 'anywhere' }}>{entry.path}</strong>
            <ToolButton theme={theme} label={t('lmc.filePreview.closePreview')} onClick={onClose}>×</ToolButton>
        </div>
        <div style={{ flex: fill ? 1 : undefined, minHeight: 0, minWidth: 0, overflow: 'auto' }}>
            {state.status === 'loading' ? <MutedText theme={theme}>{t('lmc.filePreview.loadingDocument')}</MutedText>
                : state.status === 'message' ? <MutedText theme={theme}>{state.message}</MutedText>
                    : state.preview.kind === 'markdown' ? <MarkdownView markdown={state.preview.text} presentation="prose" inferOptions={false} />
                        : state.preview.kind === 'text' ? <CodeTextPreview text={state.preview.text} name={name} fill={fill} />
                            : <RichFilePreview file={state.preview} name={name} fill={fill} />}
        </div>
    </>;
}
