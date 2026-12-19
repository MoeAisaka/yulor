import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/lmc/lmcColors';
import type { UiTone } from '@/components/ui/tokens';
import { fileSize } from '@/utils/fileSize';
import { filterHar, parseHar, type HarEntry, type HarPair, type HarStatusGroup } from '@/utils/lmc/harPreview';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { Highlight, MONO_STACK, MutedText, Pill, SearchInput, Segmented, StatusText, ToolButton, Toolbar, ViewerBody, ViewerShell, type PreviewTheme } from './viewerParts';
import { SourceFallback } from './SourceFallback';

const PAGE = 200;
const GROUPS: HarStatusGroup[] = ['all', '2xx', '3xx', '4xx', '5xx'];

const statusTone = (status: number): UiTone => (status >= 500 ? 'danger' : status >= 400 ? 'warning' : status >= 300 ? 'accent' : status >= 200 ? 'success' : 'neutral');
export const formatMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);

/** Recorded network traffic: a filterable list with a waterfall, and the details of one request. */
export function HarPreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const log = React.useMemo(() => parseHar(text), [text]);
    const [query, setQuery] = React.useState('');
    const [status, setStatus] = React.useState<HarStatusGroup>('all');
    const [method, setMethod] = React.useState('');
    const [limit, setLimit] = React.useState(PAGE);
    const [selected, setSelected] = React.useState<number | null>(null);
    const entries = React.useMemo(() => filterHar(log?.entries ?? [], { query, status, method }), [log, query, status, method]);
    if (!log) return <SourceFallback text={text} name={name} fill={fill} />;
    const methods = [...new Set(log.entries.map(entry => entry.method))].sort();
    const detail = selected === null ? null : log.entries[selected];
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <SearchInput theme={theme} label={t('lmc.filePreview.searchRequests')} value={query} onChange={value => { setQuery(value); setLimit(PAGE); }} />
            <Segmented theme={theme} label={t('lmc.filePreview.status')} value={status} onChange={setStatus} options={GROUPS.map(id => ({ id, label: id === 'all' ? t('lmc.filePreview.all') : id }))} />
            <select aria-label={t('lmc.filePreview.method')} value={method} onChange={event => setMethod(event.target.value)} style={{ height: 32, padding: '0 8px', borderRadius: 8, border: `1px solid ${colors.border}`, background: theme.colors.surface, color: theme.colors.text, fontSize: 13, fontFamily: 'inherit' }}>
                <option value="">{t('lmc.filePreview.method')}</option>
                {methods.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
            <StatusText theme={theme}>{t('lmc.filePreview.requestCount', { count: entries.length })} · {fileSize(entries.reduce((sum, entry) => sum + entry.size, 0))}</StatusText>
        </Toolbar>
        <ViewerBody fill={fill} label={name} style={{ flexBasis: detail ? '50%' : undefined }}>
            {entries.slice(0, limit).map(entry => <button key={entry.index} type="button" aria-pressed={entry.index === selected} onClick={() => setSelected(entry.index === selected ? null : entry.index)} style={{
                display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 10px', width: '100%', minHeight: 40, padding: '6px 8px', border: 0, borderBottom: `1px solid ${theme.colors.divider}`, textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
                background: entry.index === selected ? colors.brandSoft : 'transparent', color: theme.colors.text,
            }}>
                <span style={{ flex: '0 0 auto', display: 'inline-flex', gap: 6 }}><Pill theme={theme}>{entry.method}</Pill><Pill theme={theme} tone={statusTone(entry.status)} title={entry.statusText}>{entry.status || '—'}</Pill></span>
                <span style={{ flex: '3 1 220px', minWidth: 0, overflowWrap: 'anywhere' }}>
                    <span style={{ color: theme.colors.textSecondary }}><Highlight text={entry.host} query={query} /></span><Highlight text={entry.path.length > 200 ? `${entry.path.slice(0, 200)}…` : entry.path} query={query} />
                </span>
                <span title={entry.mime} style={{ flex: '0 0 210px', fontSize: 12, color: theme.colors.textSecondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fileSize(entry.size)} · {formatMs(entry.time)} · {entry.mime}</span>
                <Waterfall entry={entry} total={log.duration} theme={theme} />
            </button>)}
            {entries.length > limit && <div style={{ padding: 8 }}><ToolButton theme={theme} label={t('lmc.filePreview.showMore')} onClick={() => setLimit(value => value + PAGE)} /></div>}
            {!entries.length && <MutedText theme={theme}>{t('lmc.filePreview.noMatches')}</MutedText>}
            {log.truncated && <MutedText theme={theme}>{copy.truncated}</MutedText>}
        </ViewerBody>
        {detail && <Details entry={detail} theme={theme} fill={fill} onClose={() => setSelected(null)} />}
    </ViewerShell>;
}

function Waterfall({ entry, total, theme }: { entry: HarEntry; total: number; theme: PreviewTheme }) {
    const phases = entry.phases.length ? entry.phases : [{ phase: 'wait' as const, time: entry.time }];
    const sum = phases.reduce((value, item) => value + item.time, 0) || 1;
    return <span aria-hidden title={phases.map(item => `${item.phase} ${formatMs(item.time)}`).join('\n')} style={{ flex: '1 1 160px', height: 8, position: 'relative', borderRadius: 4, background: theme.colors.surfaceHigh, overflow: 'hidden' }}>
        <span style={{ position: 'absolute', left: `${Math.min(entry.start / total * 100, 99)}%`, width: `${Math.max(entry.time / total * 100, 0.6)}%`, top: 0, bottom: 0, display: 'flex' }}>
            {phases.map(item => <span key={item.phase} style={{ width: `${item.time / sum * 100}%`, background: previewPalette.phase[item.phase] }} />)}
        </span>
    </span>;
}

function Details({ entry, theme, fill, onClose }: { entry: HarEntry; theme: PreviewTheme; fill: boolean; onClose: () => void }) {
    return <aside aria-label={entry.url} style={{ flex: fill ? '1 1 50%' : undefined, minHeight: 0, maxHeight: fill ? undefined : 420, overflow: 'auto', borderTop: `2px solid ${lmcColors(theme).border}`, paddingTop: 8, color: theme.colors.text, fontSize: 13 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontFamily: MONO_STACK, fontSize: 12, lineHeight: '18px' }}>{entry.method} {entry.url}</div>
            <ToolButton theme={theme} label={t('lmc.filePreview.closePreview')} onClick={onClose}>×</ToolButton>
        </div>
        {entry.phases.length > 0 && <Section title={t('lmc.filePreview.timing')} theme={theme}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>{entry.phases.map(item => <span key={item.phase} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: previewPalette.phase[item.phase] }} />{item.phase} {formatMs(item.time)}
            </span>)}</div>
        </Section>}
        <Pairs title={t('lmc.filePreview.queryParams')} pairs={entry.query} theme={theme} />
        <Pairs title={t('lmc.filePreview.requestHeaders')} pairs={entry.requestHeaders} theme={theme} />
        {entry.requestBody && <Section title={t('lmc.filePreview.requestBody')} theme={theme}><Body text={entry.requestBody} theme={theme} /></Section>}
        <Pairs title={t('lmc.filePreview.responseHeaders')} pairs={entry.responseHeaders} theme={theme} />
        {(entry.responseBody || entry.bodyOmitted) && <Section title={t('lmc.filePreview.responseBody')} theme={theme}>
            {entry.responseBody ? <Body text={entry.responseBody} theme={theme} /> : <MutedText theme={theme}>{t('lmc.filePreview.bodyOmitted')}</MutedText>}
        </Section>}
    </aside>;
}

function Section({ title, theme, children }: { title: string; theme: PreviewTheme; children: React.ReactNode }) {
    return <section style={{ padding: '10px 0' }}><div style={{ fontSize: 12, fontWeight: 600, color: theme.colors.textSecondary, marginBottom: 4 }}>{title}</div>{children}</section>;
}

function Pairs({ title, pairs, theme }: { title: string; pairs: HarPair[]; theme: PreviewTheme }) {
    if (!pairs.length) return null;
    return <Section title={title} theme={theme}><dl style={{ margin: 0 }}>{pairs.map((pair, index) => <div key={index} style={{ display: 'flex', flexWrap: 'wrap', gap: '0 8px', padding: '2px 0', overflowWrap: 'anywhere' }}>
        <dt style={{ color: theme.colors.textSecondary }}>{pair.name}:</dt><dd style={{ margin: 0, minWidth: 0 }}>{pair.value}</dd>
    </div>)}</dl></Section>;
}

function Body({ text, theme }: { text: string; theme: PreviewTheme }) {
    const pretty = React.useMemo(() => {
        if (!/^\s*[[{]/.test(text)) return text;
        try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
    }, [text]);
    return <pre style={{ margin: 0, padding: '8px 10px', borderRadius: 8, maxHeight: 300, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: MONO_STACK, fontSize: 12, lineHeight: '18px', background: theme.colors.surfaceHigh }}>{pretty}</pre>;
}
