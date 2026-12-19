import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { uiTones, type UiTone } from '@/components/ui/tokens';
import { parseLog, type LogLevel } from '@/utils/lmc/logPreview';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { Highlight, MONO_STACK, MutedText, SearchInput, Segmented, StatusText, ToolButton, Toolbar, ViewerBody, ViewerShell } from './viewerParts';

export const LOG_PAGE = 500;
const LEVELS: LogLevel[] = ['error', 'warn', 'info', 'debug'];
const TONES: Record<LogLevel, UiTone> = { error: 'danger', warn: 'warning', info: 'accent', debug: 'neutral' };

/** Log viewer. Only one page of lines is on screen, so a large file scrolls like a small one. */
export function LogPreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const log = React.useMemo(() => parseLog(text), [text]);
    const [level, setLevel] = React.useState<LogLevel | 'all'>('all');
    const [query, setQuery] = React.useState('');
    const needle = React.useDeferredValue(query).trim().toLowerCase();
    const [wrap, setWrap] = React.useState(true);
    const [page, setPage] = React.useState(0);
    const scroller = React.useRef<HTMLDivElement | null>(null);
    const lines = React.useMemo(() => (level === 'all' && !needle ? log.lines
        : log.lines.filter(line => (level === 'all' || line.level === level) && (!needle || line.text.toLowerCase().includes(needle)))), [log, level, needle]);
    const pages = Math.max(1, Math.ceil(lines.length / LOG_PAGE));
    const current = Math.min(page, pages - 1);
    const visible = lines.slice(current * LOG_PAGE, (current + 1) * LOG_PAGE);
    const goTo = (next: number) => {
        setPage(next);
        if (scroller.current) scroller.current.scrollTop = 0;
    };
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <Segmented theme={theme} label={t('lmc.filePreview.viewMode')} value={level} onChange={value => { setLevel(value); goTo(0); }} options={[
                { id: 'all' as const, label: `${t('lmc.filePreview.all')} ${log.lines.length}` }, ...LEVELS.map(id => ({ id, label: `${id.toUpperCase()} ${log.counts[id]}` })),
            ]} />
            <SearchInput theme={theme} label={t('lmc.filePreview.searchText')} value={query} onChange={value => { setQuery(value); goTo(0); }} />
            {needle && <StatusText theme={theme}>{t('lmc.filePreview.lineCount', { count: lines.length })}</StatusText>}
            <ToolButton theme={theme} label={t('codeReader.wordWrap')} pressed={wrap} onClick={() => setWrap(value => !value)} />
            {pages > 1 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
                <ToolButton theme={theme} label={t('lmc.filePreview.previousPage')} disabled={!current} onClick={() => goTo(current - 1)}>‹</ToolButton>
                <StatusText theme={theme}>{t('lmc.filePreview.rowRange', { from: visible[0].number, to: visible[visible.length - 1].number, total: log.lines.length })}</StatusText>
                <ToolButton theme={theme} label={t('lmc.filePreview.nextPage')} disabled={current >= pages - 1} onClick={() => goTo(current + 1)}>›</ToolButton>
            </span>}
        </Toolbar>
        <ViewerBody fill={fill} label={name} scrollRef={scroller} style={{ fontFamily: MONO_STACK, fontSize: 12, lineHeight: '19px', color: theme.colors.text }}>
            <div style={{ minWidth: '100%', width: wrap ? undefined : 'max-content' }}>
                {visible.map(line => {
                    const tone = line.level === 'error' || line.level === 'warn' ? tones[TONES[line.level]] : null;
                    const at = line.time ? line.text.indexOf(line.time) : -1;
                    return <div key={line.number} data-level={line.level ?? undefined} style={{ display: 'flex', background: tone?.bg }}>
                        <span style={{ flex: '0 0 auto', minWidth: 52, paddingRight: 10, textAlign: 'right', userSelect: 'none', color: theme.colors.textSecondary }}>{line.number}</span>
                        <span style={{ minWidth: 0, whiteSpace: wrap ? 'pre-wrap' : 'pre', overflowWrap: wrap ? 'anywhere' : undefined, color: line.level === 'debug' ? theme.colors.textSecondary : undefined }}>
                            {at >= 0 && !needle ? <>{line.text.slice(0, at)}<span style={{ color: theme.colors.textSecondary }}>{line.time}</span>{line.text.slice(at + line.time!.length)}</> : <Highlight text={line.text} query={needle} />}
                        </span>
                    </div>;
                })}
            </div>
            {!visible.length && <MutedText theme={theme}>{t('lmc.filePreview.noMatches')}</MutedText>}
            {log.truncated && current === pages - 1 && <MutedText theme={theme}>{copy.truncated}</MutedText>}
        </ViewerBody>
    </ViewerShell>;
}
