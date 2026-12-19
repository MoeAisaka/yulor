import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/lmc/lmcColors';
import { parseCalendar, type CalendarItem, type CalendarTime } from '@/utils/lmc/icsPreview';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, getDateLocale, t } from '@/text';
import { MutedText, Pill, ToolButton, ViewerBody, ViewerShell, type PreviewTheme } from './viewerParts';
import { SourceFallback } from './SourceFallback';

const PAGE = 100;
const asDate = (time: CalendarTime) => new Date(Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute));

/** Formats the written wall-clock time. It is never converted, and the zone is named beside it. */
export function formatCalendarRange(item: CalendarItem, locale: string): string {
    const day: Intl.DateTimeFormatOptions = { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' };
    const full: Intl.DateTimeFormatOptions = { ...day, hour: '2-digit', minute: '2-digit' };
    const show = (time: CalendarTime) => asDate(time).toLocaleString(locale, time.dateOnly ? day : full);
    const start = item.start ?? item.due;
    if (!start) return '';
    let end = item.start ? item.end ?? item.due : undefined;
    // An all-day event ends on the morning after its last day.
    if (end?.dateOnly && item.type === 'event') {
        const last = new Date(asDate(end).getTime() - 86_400_000);
        end = { ...end, year: last.getUTCFullYear(), month: last.getUTCMonth() + 1, day: last.getUTCDate() };
    }
    const sameDay = end && end.year === start.year && end.month === start.month && end.day === start.day;
    const range = !end || (sameDay && end.dateOnly) ? show(start)
        : `${show(start)} – ${sameDay ? asDate(end).toLocaleString(locale, { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' }) : show(end)}`;
    return start.zone ? `${range} (${start.zone})` : range;
}

/** Calendar file: one card per event or task, in date order. */
export function IcsPreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const calendar = React.useMemo(() => parseCalendar(text), [text]);
    const items = React.useMemo(() => [...(calendar?.items ?? [])].sort((a, b) => order(a) - order(b)), [calendar]);
    const [limit, setLimit] = React.useState(PAGE);
    if (!calendar) return <SourceFallback text={text} name={name} fill={fill} />;
    return <ViewerShell fill={fill}>
        <ViewerBody fill={fill} label={calendar.name || name} style={{ padding: '12px 0' }}>
            <div style={{ maxWidth: 760, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
                {calendar.name && <div role="heading" aria-level={2} style={{ fontSize: 17, fontWeight: 600, color: theme.colors.text }}>{calendar.name}</div>}
                {items.slice(0, limit).map((item, index) => <Card key={index} item={item} theme={theme} />)}
                {!items.length && <MutedText theme={theme}>{copy.emptyDocument}</MutedText>}
                {items.length > limit && <div><ToolButton theme={theme} label={t('lmc.filePreview.showMore')} onClick={() => setLimit(value => value + PAGE)} /></div>}
                {calendar.truncated && <MutedText theme={theme}>{copy.truncated}</MutedText>}
            </div>
        </ViewerBody>
    </ViewerShell>;
}

const order = (item: CalendarItem) => { const time = item.start ?? item.due; return time ? asDate(time).getTime() : Infinity; };

function Card({ item, theme }: { item: CalendarItem; theme: PreviewTheme }) {
    const row = (label: string, value: React.ReactNode) => <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0 8px', fontSize: 13, lineHeight: '20px' }}><span style={{ color: theme.colors.textSecondary }}>{label}</span><span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{value}</span></div>;
    const when = formatCalendarRange(item, getDateLocale());
    return <article style={{ border: `1px solid ${lmcColors(theme).border}`, borderRadius: 10, padding: '12px 16px', color: theme.colors.text, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <strong style={{ fontSize: 15, lineHeight: '22px', overflowWrap: 'anywhere', marginRight: 4 }}>{item.summary || t('lmc.filePreview.noTitle')}</strong>
            <Pill theme={theme} tone="accent">{t(item.type === 'event' ? 'lmc.filePreview.event' : 'lmc.filePreview.task')}</Pill>
            {item.start?.dateOnly && <Pill theme={theme}>{t('lmc.filePreview.allDay')}</Pill>}
            {item.status && <Pill theme={theme} tone={item.status === 'CANCELLED' ? 'danger' : item.status === 'CONFIRMED' || item.status === 'COMPLETED' ? 'success' : 'neutral'}>{item.status}</Pill>}
        </div>
        {when && <div style={{ fontSize: 14, lineHeight: '20px' }}>{when}</div>}
        {item.recurrence && row(t('lmc.filePreview.repeats'), item.recurrence.replace(/;/g, ' · '))}
        {item.location && row(t('lmc.filePreview.location'), item.location)}
        {item.organizer && row(t('lmc.filePreview.organizer'), item.organizer.name)}
        {item.attendees.length > 0 && row(`${t('lmc.filePreview.attendees')} (${item.attendees.length})`, item.attendees.map(person => person.name + (person.status === 'ACCEPTED' ? ' ✓' : person.status === 'DECLINED' ? ' ✗' : '')).join(', '))}
        {item.url && <a href={item.url} target="_blank" rel="noopener noreferrer nofollow" style={{ fontSize: 13, color: theme.colors.textLink, overflowWrap: 'anywhere' }}>{item.url}</a>}
        {item.description && <div style={{ fontSize: 13, lineHeight: 1.6, color: theme.colors.textSecondary, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 240, overflow: 'auto' }}>{item.description}</div>}
    </article>;
}
