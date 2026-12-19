import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { formatCueTime, parseSubtitles } from '@/utils/lmc/subtitlePreview';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { Highlight, MONO_STACK, MutedText, Pill, SearchInput, StatusText, ToolButton, Toolbar, ViewerBody, ViewerShell, copyText } from './viewerParts';
import { SourceFallback } from './SourceFallback';

const PAGE = 300;

/** Subtitle timeline: every cue with its times, searchable, and copied as plain text. */
export function SubtitlePreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const { cues, truncated } = React.useMemo(() => parseSubtitles(text), [text]);
    const [query, setQuery] = React.useState('');
    const [limit, setLimit] = React.useState(PAGE);
    const [copied, setCopied] = React.useState(false);
    const needle = query.trim().toLowerCase();
    const found = React.useMemo(() => (needle ? cues.filter(cue => `${cue.speaker ?? ''} ${cue.text}`.toLowerCase().includes(needle)) : cues), [cues, needle]);
    React.useEffect(() => {
        if (!copied) return;
        const timer = setTimeout(() => setCopied(false), 1800);
        return () => clearTimeout(timer);
    }, [copied]);
    if (!cues.length) return <SourceFallback text={text} name={name} fill={fill} />;
    const end = cues.reduce((last, cue) => Math.max(last, cue.end), 0);
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <SearchInput theme={theme} label={t('lmc.filePreview.searchText')} value={query} onChange={value => { setQuery(value); setLimit(PAGE); }} />
            <StatusText theme={theme}>{t('lmc.filePreview.cueCount', { count: found.length })} · {formatCueTime(end).slice(0, 8)}</StatusText>
            <ToolButton theme={theme} label={copied ? t('common.copied') : t('lmc.filePreview.copyPlainText')} onClick={() => void copyText(found.map(cue => (cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text)).join('\n')).then(setCopied)} />
        </Toolbar>
        <ViewerBody fill={fill} label={name}>
            {found.slice(0, limit).map((cue, index) => <div key={index} style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 14px', padding: '8px 4px', borderBottom: `1px solid ${theme.colors.divider}`, color: theme.colors.text }}>
                <span style={{ flexShrink: 0, fontFamily: MONO_STACK, fontSize: 12, lineHeight: '21px', color: theme.colors.textSecondary }}>{formatCueTime(cue.start)} → {formatCueTime(cue.end)}</span>
                <span style={{ flex: '1 1 220px', minWidth: 0, fontSize: 14, lineHeight: '21px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {cue.speaker && <><Pill theme={theme} tone="accent">{cue.speaker}</Pill> </>}{cue.style && <><Pill theme={theme}>{cue.style}</Pill> </>}<Highlight text={cue.text} query={query} />
                </span>
            </div>)}
            {found.length > limit && <div style={{ padding: 8 }}><ToolButton theme={theme} label={t('lmc.filePreview.showMore')} onClick={() => setLimit(value => value + PAGE)} /></div>}
            {!found.length && <MutedText theme={theme}>{t('lmc.filePreview.noMatches')}</MutedText>}
            {truncated && <MutedText theme={theme}>{copy.truncated}</MutedText>}
        </ViewerBody>
    </ViewerShell>;
}
