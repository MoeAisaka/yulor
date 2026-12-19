import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/lmc/lmcColors';
import type { EpubPreview } from '@/utils/lmc/epubPreview';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { MutedText, SandboxedHtml, Segmented, StatusText, ToolButton, Toolbar, ViewerShell } from './viewerParts';

/** Book reader: table of contents and one chapter at a time, each in a sandboxed frame. */
export function EpubPreviewView({ file, name, fill }: { file: EpubPreview; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const [path, setPath] = React.useState(file.spine[0]);
    const [chapter, setChapter] = React.useState<{ path: string; html: string | null } | null>(null);
    const [canvas, setCanvas] = React.useState<'light' | 'dark'>(theme.dark ? 'dark' : 'light');
    const [contents, setContents] = React.useState(false);
    const index = Math.max(file.spine.indexOf(path), 0);
    // Chapters without an entry of their own belong to the last one before them.
    const entry = React.useMemo(() => {
        const positions = new Map(file.spine.map((item, i) => [item, i]));
        let found = 0;
        file.toc.forEach((item, i) => { if ((positions.get(item.path) ?? Infinity) <= index && (positions.get(item.path) ?? -1) >= (positions.get(file.toc[found].path) ?? -1) && (item.path !== file.toc[found].path)) found = i; });
        return found;
    }, [file, index]);
    React.useEffect(() => {
        let active = true;
        file.readChapter(path).then(html => { if (active) setChapter({ path, html }); }, () => { if (active) setChapter({ path, html: null }); });
        return () => { active = false; };
    }, [file, path]);

    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <div style={{ flex: '1 1 160px', minWidth: 0, color: theme.colors.text, fontSize: 14, lineHeight: '20px', overflowWrap: 'anywhere' }}>
                <strong>{file.title || name}</strong>{file.author && <span style={{ color: theme.colors.textSecondary }}> · {file.author}</span>}
            </div>
            <ToolButton theme={theme} label={t('lmc.filePreview.chapters')} expanded={contents} onClick={() => setContents(value => !value)} />
            <ToolButton theme={theme} label={t('lmc.filePreview.previousChapter')} disabled={index === 0} onClick={() => setPath(file.spine[index - 1])}>‹</ToolButton>
            <StatusText theme={theme}>{index + 1} / {file.spine.length}</StatusText>
            <ToolButton theme={theme} label={t('lmc.filePreview.nextChapter')} disabled={index >= file.spine.length - 1} onClick={() => setPath(file.spine[index + 1])}>›</ToolButton>
            <Segmented theme={theme} label={copy.canvasLight} value={canvas} onChange={setCanvas} options={[{ id: 'light', label: copy.backdropLight }, { id: 'dark', label: copy.backdropDark }]} />
        </Toolbar>
        {contents && <nav aria-label={t('lmc.filePreview.chapters')} style={{ maxHeight: fill ? '35%' : 240, overflow: 'auto', flexShrink: 0, border: `1px solid ${colors.border}`, borderRadius: 8, marginBottom: 8 }}>
            {file.toc.map((item, i) => <button key={i} type="button" aria-current={i === entry || undefined} onClick={() => { setPath(item.path); setContents(false); }} style={{
                display: 'block', width: '100%', minHeight: 36, padding: `6px 12px 6px ${12 + Math.min(item.depth, 6) * 16}px`, border: 0, textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, overflowWrap: 'anywhere',
                background: i === entry ? colors.brandSoft : 'transparent', color: i === entry ? colors.brandInk : theme.colors.text,
            }}>{item.title}</button>)}
        </nav>}
        <div style={{ flex: fill ? 1 : undefined, minHeight: 0 }}>
            {chapter?.path !== path ? <MutedText theme={theme}>{t('lmc.filePreview.loadingDocument')}</MutedText>
                : chapter.html === null ? <MutedText theme={theme}>{t('lmc.filePreview.entryFailed')}</MutedText>
                    : <SandboxedHtml key={path} html={chapter.html} title={file.toc[entry]?.title ?? name} dark={canvas === 'dark'} fill={fill} height={fill ? undefined : 'min(70vh, 720px)'} maxWidth={720} />}
        </div>
    </ViewerShell>;
}
