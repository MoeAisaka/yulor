import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import type { CodeEditorHandle, CodeEditorProps } from '@/components/CodeEditor';
import { lmcColors } from '@/components/lmc/lmcColors';
import { fileSize } from '@/utils/fileSize';
import { getFileLanguage } from '@/utils/lmc/codeLanguage';
import {
    CODE_EDITOR_MAX_LINES,
    clampPlainTextForDom,
    type TextPreviewTruncation,
} from '@/utils/lmc/filePreview';
import { isChineseLanguage, t } from '@/text';
import { StatusText, ToolButton, copyText } from './previewChrome';

/** Past this the editor's own parsing gets in the reader's way; bounded head preview stays instant. */
export const CODE_PREVIEW_MAX_CHARS = 2 * 1024 * 1024;

type EditorComponent = React.ComponentType<CodeEditorProps & React.RefAttributes<CodeEditorHandle>>;

function countLinesBounded(text: string, limit: number): number {
    let lines = 1;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
        lines += 1;
        if (lines > limit) return lines;
    }
    return lines;
}

export function formatTextTruncationNotice(
    truncation: TextPreviewTruncation | null | undefined,
    shownLines: number,
    zh: boolean,
): string {
    if (truncation && truncation.totalBytes > truncation.shownBytes) {
        return zh
            ? `文件较大（${fileSize(truncation.totalBytes)}），为防止浏览器内存溢出已安全截取前 ${fileSize(truncation.shownBytes)}（约 ${truncation.shownLines.toLocaleString()} 行）只读预览；完整内容请点击上方下载。`
            : `Large file (${fileSize(truncation.totalBytes)}). Showing only the first ${fileSize(truncation.shownBytes)} (~${truncation.shownLines.toLocaleString()} lines) to protect browser memory; download the file to view it in full.`;
    }
    return zh
        ? `文本行数或体积较大，已安全仅预览前 ${shownLines.toLocaleString()} 行以防浏览器卡顿或爆内存；完整内容请点击上方下载。`
        : `Large text preview capped to the first ${shownLines.toLocaleString()} lines to protect browser memory; download the file to view it in full.`;
}

/**
 * Read-only code viewer for saved text files. Bounded selectable text shows
 * until the editor has loaded, and oversized files always stay bounded so
 * multi-million-line logs or ID lists can never freeze or OOM the browser.
 */
export function CodeTextPreview({
    text,
    name,
    fill = false,
    truncation = null,
}: {
    text: string;
    name: string;
    fill?: boolean;
    truncation?: TextPreviewTruncation | null;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage();
    const [Editor, setEditor] = React.useState<EditorComponent | null>(null);
    const [wrap, setWrap] = React.useState(true);
    const [copied, setCopied] = React.useState(false);
    const editor = React.useRef<CodeEditorHandle | null>(null);
    const language = getFileLanguage(name);
    const lines = React.useMemo(() => countLinesBounded(text, CODE_EDITOR_MAX_LINES), [text]);
    const eligible = typeof document !== 'undefined'
        && !truncation
        && text.length <= CODE_PREVIEW_MAX_CHARS
        && lines <= CODE_EDITOR_MAX_LINES;
    const clampedPlain = React.useMemo(() => clampPlainTextForDom(text), [text]);

    React.useEffect(() => {
        if (!eligible) return;
        let active = true;
        import('@/components/CodeEditor')
            .then(module => { if (active) setEditor(() => module.CodeEditor as EditorComponent); })
            .catch(() => { /* Bounded plain text is already on screen. */ });
        return () => { active = false; };
    }, [eligible]);

    React.useEffect(() => {
        if (!copied) return;
        const timer = setTimeout(() => setCopied(false), 1800);
        return () => clearTimeout(timer);
    }, [copied]);

    const showTruncationBanner = Boolean(truncation || clampedPlain.truncated);
    const banner = showTruncationBanner ? (
        <View
            testID="code-text-preview-truncated-banner"
            style={{
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: theme.colors.surfaceHigh,
                marginBottom: 10,
            }}
        >
            <Text style={{ color: theme.colors.textSecondary, fontSize: 12.5, lineHeight: 19 }}>
                {formatTextTruncationNotice(truncation, clampedPlain.shownLines, zh)}
            </Text>
        </View>
    ) : null;

    const plain = (
        <View>
            {banner}
            <Text selectable style={{ color: theme.colors.text, fontSize: 14, lineHeight: 24 }}>{clampedPlain.text}</Text>
        </View>
    );
    if (!eligible || !Editor) return fill ? <div style={{ overflow: 'auto', height: '100%', minHeight: 0, padding: 12, boxSizing: 'border-box' }}>{plain}</div> : plain;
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
