import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { useDiffPalette, type DiffPalette } from '@/components/diff/DiffPalette';
import type { RawHunk, RawLine } from '@/components/diff/engine/parsePatch';
import { lmcColors } from '@/components/lmc/lmcColors';
import { uiTones } from '@/components/ui/tokens';
import { parsePatchDocument, type PatchFile } from '@/utils/lmc/diffPreview';
import { t } from '@/text';
import { MONO_STACK, MutedText, Segmented, StatusText, ToolButton, Toolbar, ViewerBody, ViewerShell, type PreviewTheme } from './viewerParts';
import { SourceFallback } from './SourceFallback';

const LINES_PER_FILE = 500;

/** Patch file: a summary of what changed, then each file's hunks in the app's diff colours. */
export function UnifiedDiffPreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const palette = useDiffPalette();
    const colors = lmcColors(theme);
    const patch = React.useMemo(() => parsePatchDocument(text), [text]);
    const [layout, setLayout] = React.useState<'unified' | 'split'>('unified');
    const sections = React.useRef<(HTMLElement | null)[]>([]);
    // Big patches start folded; their summary is the way in.
    const [open, setOpen] = React.useState<ReadonlySet<number>>(() => new Set(patch && patch.lines <= 3000 ? patch.files.map((_, i) => i) : [0]));
    if (!patch) return <SourceFallback text={text} name={name} fill={fill} />;
    const toggle = (index: number) => setOpen(previous => {
        const next = new Set(previous);
        if (!next.delete(index)) next.add(index);
        return next;
    });
    const jump = (index: number) => {
        setOpen(previous => new Set(previous).add(index));
        requestAnimationFrame(() => sections.current[index]?.scrollIntoView?.({ block: 'start' }));
    };
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <StatusText theme={theme}>{t('lmc.filePreview.fileCount', { count: patch.files.length })}</StatusText>
            <Stats additions={patch.additions} deletions={patch.deletions} theme={theme} />
            <Segmented theme={theme} label={t('lmc.filePreview.viewMode')} value={layout} onChange={setLayout} options={[{ id: 'unified', label: t('lmc.filePreview.unified') }, { id: 'split', label: t('lmc.filePreview.split') }]} />
        </Toolbar>
        <ViewerBody fill={fill} label={name}>
            {patch.files.length > 1 && <nav aria-label={t('lmc.filePreview.outline')} style={{ maxHeight: 200, overflow: 'auto', border: `1px solid ${colors.border}`, borderRadius: 8, marginBottom: 12 }}>
                {patch.files.map((file, index) => <button key={index} type="button" onClick={() => jump(index)} style={{ display: 'flex', gap: 10, alignItems: 'center', width: '100%', minHeight: 34, padding: '4px 10px', border: 0, background: 'transparent', color: theme.colors.text, cursor: 'pointer', textAlign: 'left', fontFamily: MONO_STACK, fontSize: 12 }}>
                    <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{file.path}</span><Stats additions={file.additions} deletions={file.deletions} theme={theme} />
                </button>)}
            </nav>}
            {patch.files.map((file, index) => <section key={index} ref={element => { sections.current[index] = element; }} style={{ border: `1px solid ${colors.border}`, borderRadius: 8, overflow: 'hidden', marginBottom: 12 }}>
                <button type="button" aria-expanded={open.has(index)} onClick={() => toggle(index)} style={{ display: 'flex', gap: 10, alignItems: 'center', width: '100%', minHeight: 38, padding: '6px 10px', border: 0, background: theme.colors.surfaceHigh, color: theme.colors.text, cursor: 'pointer', textAlign: 'left', fontFamily: MONO_STACK, fontSize: 12 }}>
                    <span aria-hidden>{open.has(index) ? '▾' : '▸'}</span>
                    <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path}</span>
                    <Stats additions={file.additions} deletions={file.deletions} theme={theme} />
                </button>
                {open.has(index) && <FileHunks file={file} split={layout === 'split'} palette={palette} theme={theme} />}
            </section>)}
        </ViewerBody>
    </ViewerShell>;
}

function Stats({ additions, deletions, theme }: { additions: number; deletions: number; theme: PreviewTheme }) {
    const tones = uiTones(theme);
    return <span style={{ fontSize: 12, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}><span style={{ color: tones.success.fg }}>+{additions}</span> <span style={{ color: tones.danger.fg }}>-{deletions}</span></span>;
}

function FileHunks({ file, split, palette, theme }: { file: PatchFile; split: boolean; palette: DiffPalette; theme: PreviewTheme }) {
    const [limit, setLimit] = React.useState(LINES_PER_FILE);
    if (!file.hunks.length) return <div style={{ padding: '0 12px' }}><MutedText theme={theme}>{file.binary || file.kind === 'binary' ? t('lmc.filePreview.binaryFile') : file.kind}</MutedText></div>;
    let left = limit;
    const total = file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
    return <div style={{ overflowX: 'auto', background: palette.surface }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: split ? 640 : undefined, tableLayout: split ? 'fixed' : 'auto', fontFamily: MONO_STACK, fontSize: 12, lineHeight: '19px', color: palette.text }}>
            {split && <colgroup><col style={{ width: 48 }} /><col /><col style={{ width: 48 }} /><col /></colgroup>}
            {file.hunks.map((hunk, index) => {
                if (left <= 0) return null;
                const lines = hunk.lines.slice(0, left);
                left -= lines.length;
                return <Hunk key={index} hunk={hunk} lines={lines} split={split} palette={palette} />;
            })}
        </table>
        {total > limit && <div style={{ padding: 8 }}><ToolButton theme={theme} label={t('lmc.filePreview.showMore')} onClick={() => setLimit(value => value + LINES_PER_FILE * 4)} /></div>}
    </div>;
}

/** Pairs a run of removals with the additions that replace it, line by line. */
export function pairLines(lines: RawLine[]): [RawLine | null, RawLine | null][] {
    const out: [RawLine | null, RawLine | null][] = [];
    for (let i = 0; i < lines.length;) {
        if (lines[i].type === 'ctx') { out.push([lines[i], lines[i]]); i += 1; continue; }
        const removed: RawLine[] = [];
        const added: RawLine[] = [];
        while (i < lines.length && lines[i].type === 'del') { removed.push(lines[i]); i += 1; }
        while (i < lines.length && lines[i].type === 'add') { added.push(lines[i]); i += 1; }
        for (let j = 0; j < Math.max(removed.length, added.length); j += 1) out.push([removed[j] ?? null, added[j] ?? null]);
    }
    return out;
}

const MARKERS = { add: '+', del: '-', ctx: ' ' } as const;

function Hunk({ hunk, lines, split, palette }: { hunk: RawHunk; lines: RawLine[]; split: boolean; palette: DiffPalette }) {
    const number = (value: number | undefined, type: RawLine['type']) => <td style={{ width: 1, minWidth: 40, padding: '0 8px', textAlign: 'right', verticalAlign: 'top', userSelect: 'none', color: palette.lineNumber, background: palette.gutterBg?.[type] }}>{value}</td>;
    const code = (line: RawLine | null) => <td style={{ padding: '0 10px', verticalAlign: 'top', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: line ? palette.rowBg?.[line.type] : palette.gutterBg?.ctx }}>
        {line && <><span aria-hidden style={{ userSelect: 'none', color: palette.marker?.[line.type] }}>{MARKERS[line.type]}</span>{line.text}</>}
    </td>;
    return <tbody>
        <tr><td colSpan={split ? 4 : 3} style={{ padding: '3px 10px', color: palette.hunkText, background: palette.hunkBg, overflowWrap: 'anywhere' }}>@@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@ {hunk.section}</td></tr>
        {split
            ? pairLines(lines).map(([before, after], index) => <tr key={index}>{number(before?.oldNo, before?.type ?? 'ctx')}{code(before)}{number(after?.newNo, after?.type ?? 'ctx')}{code(after)}</tr>)
            : lines.map((line, index) => <tr key={index}>{number(line.oldNo, line.type)}{number(line.newNo, line.type)}{code(line)}</tr>)}
    </tbody>;
}
