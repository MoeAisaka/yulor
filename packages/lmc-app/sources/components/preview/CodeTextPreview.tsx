import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import type { CodeEditorHandle, CodeEditorProps } from '@/components/CodeEditor';
import { lmcColors } from '@/components/lmc/lmcColors';
import { getFileLanguage } from '@/utils/lmc/codeLanguage';
import { t } from '@/text';
import { StatusText, ToolButton, copyText } from './previewChrome';

/** Past this the editor's own parsing gets in the reader's way; plain text stays quick. */
export const CODE_PREVIEW_MAX_CHARS = 2 * 1024 * 1024;

type EditorComponent = React.ComponentType<CodeEditorProps & React.RefAttributes<CodeEditorHandle>>;

function countLines(text: string): number {
    let lines = 1;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines += 1;
    return lines;
}

/**
 * Read-only code viewer for saved text files. Plain selectable text shows
 * until the editor has loaded, and stays when it cannot load or the file is
 * too large for it.
 */
export function CodeTextPreview({ text, name, fill = false }: { text: string; name: string; fill?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [Editor, setEditor] = React.useState<EditorComponent | null>(null);
    const [wrap, setWrap] = React.useState(true);
    const [copied, setCopied] = React.useState(false);
    const editor = React.useRef<CodeEditorHandle | null>(null);
    const language = getFileLanguage(name);
    const lines = React.useMemo(() => countLines(text), [text]);
    const eligible = typeof document !== 'undefined' && text.length <= CODE_PREVIEW_MAX_CHARS;

    React.useEffect(() => {
        if (!eligible) return;
        let active = true;
        import('@/components/CodeEditor')
            .then(module => { if (active) setEditor(() => module.CodeEditor as EditorComponent); })
            .catch(() => { /* Plain text is already on screen. */ });
        return () => { active = false; };
    }, [eligible]);

    React.useEffect(() => {
        if (!copied) return;
        const timer = setTimeout(() => setCopied(false), 1800);
        return () => clearTimeout(timer);
    }, [copied]);

    const plain = <Text selectable style={{ color: theme.colors.text, fontSize: 14, lineHeight: 24 }}>{text}</Text>;
    if (!eligible || !Editor) return fill ? <div style={{ overflow: 'auto', height: '100%', minHeight: 0 }}>{plain}</div> : plain;
    return <div style={{ ...(fill ? { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, boxSizing: 'border-box' } : null), border: `1px solid ${colors.border}`, borderRadius: 10, overflow: 'hidden', background: theme.colors.surface, minWidth: 0 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '6px 10px', borderBottom: `1px solid ${colors.border}`, background: theme.colors.surfaceHigh }}>
            <span style={{ fontSize: 12, padding: '2px 8px', borderRadius: 999, background: colors.brandSoft, color: colors.brandInk }}>{language ?? 'text'}</span>
            <StatusText theme={theme}>{t('lmc.filePreview.lineCount', { count: lines })}</StatusText>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginLeft: 'auto' }}>
                <ToolButton theme={theme} label={t('codeReader.wordWrap')} pressed={wrap} onClick={() => setWrap(value => !value)} />
                <ToolButton theme={theme} label={t('codeReader.findInFile')} onClick={() => editor.current?.openSearch()} />
                <ToolButton theme={theme} label={copied ? t('common.copied') : t('common.copy')} onClick={() => { void copyText(text).then(setCopied); }} />
            </div>
        </div>
        <div style={fill ? { flex: 1, minHeight: 0 } : { height: 'min(65vh, 640px)' }}>
            <Editor ref={editor} value={text} onChange={noop} language={language} darkMode={Boolean(theme.dark)} readOnly wordWrap={wrap} />
        </div>
    </div>;
}

function noop() { /* Read-only. */ }
