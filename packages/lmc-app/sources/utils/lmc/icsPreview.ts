import { clip } from './officePreview';
import { safeHttpUrl } from './officeRuns';
import { unfoldLines } from './textBytes';

export interface CalendarTime {
    /** Wall-clock fields exactly as written, so no reader's time zone shifts them. */
    year: number; month: number; day: number; hour: number; minute: number;
    dateOnly: boolean;
    /** `UTC`, a TZID, or undefined for a floating time. */
    zone?: string;
}
export interface CalendarPerson { name: string; email?: string; status?: string }
export interface CalendarItem {
    type: 'event' | 'todo'; summary: string; start?: CalendarTime; end?: CalendarTime; due?: CalendarTime; location?: string;
    organizer?: CalendarPerson; attendees: CalendarPerson[]; recurrence?: string; status?: string; description?: string; url?: string;
}
export interface CalendarDocument { name?: string; items: CalendarItem[]; truncated: boolean }

const MAX_ITEMS = 2000;
const MAX_ATTENDEES = 200;

export interface ContentLine { name: string; params: Record<string, string>; value: string }

/** `NAME;PARAM="a:b";X=1:value`. A colon inside quotes does not end the name. */
export function parseContentLine(line: string): ContentLine | null {
    let quoted = false;
    let colon = -1;
    for (let i = 0; i < line.length; i += 1) {
        if (line[i] === '"') quoted = !quoted;
        else if (line[i] === ':' && !quoted) { colon = i; break; }
    }
    if (colon <= 0) return null;
    const [name, ...rest] = line.slice(0, colon).match(/(?:[^;"]|"[^"]*")+/g) ?? [];
    if (!name) return null;
    const params: Record<string, string> = {};
    for (const part of rest) {
        const equals = part.indexOf('=');
        // vCard 2.1 writes bare types: `TEL;CELL:…`.
        const key = equals < 0 ? (/^(QUOTED-PRINTABLE|BASE64|8BIT|7BIT)$/i.test(part) ? 'ENCODING' : 'TYPE') : part.slice(0, equals).toUpperCase();
        const value = (equals < 0 ? part : part.slice(equals + 1)).replace(/"/g, '');
        params[key] = Object.hasOwn(params, key) ? `${params[key]},${value}` : value;
    }
    // Grouped properties (`item1.TEL`) are the property itself.
    return { name: name.slice(name.lastIndexOf('.') + 1).toUpperCase(), params, value: line.slice(colon + 1) };
}

export function unescapeText(value: string): string {
    return value.replace(/\\([nN,;:\\])/g, (_match, char: string) => (char === 'n' || char === 'N' ? '\n' : char));
}

function parseTime({ value, params }: ContentLine): CalendarTime | undefined {
    const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
    if (!match) return undefined;
    const zone = match[7] ? 'UTC' : params.TZID;
    return {
        year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), hour: Number(match[4] ?? 0), minute: Number(match[5] ?? 0),
        dateOnly: !match[4], ...(zone ? { zone: clip(zone, 80) } : {}),
    };
}

function parsePerson({ value, params }: ContentLine): CalendarPerson {
    const email = /^mailto:/i.test(value) ? value.slice(7) : undefined;
    return { name: clip(params.CN || email || value, 200), ...(email ? { email: clip(email, 200) } : {}), ...(params.PARTSTAT ? { status: params.PARTSTAT.toUpperCase() } : {}) };
}

export function parseCalendar(source: string): CalendarDocument | null {
    const document: CalendarDocument = { items: [], truncated: false };
    let item: CalendarItem | null = null;
    let seen = false;
    /** Components nested in an event, such as alarms, have descriptions of their own. */
    const nested: string[] = [];
    for (const raw of unfoldLines(source)) {
        const line = parseContentLine(raw);
        if (!line) continue;
        const { name, value } = line;
        if (name === 'BEGIN') {
            const type = value.trim().toUpperCase();
            if (type === 'VCALENDAR') seen = true;
            else if (item) nested.push(type);
            else if (type === 'VEVENT' || type === 'VTODO') {
                if (document.items.length >= MAX_ITEMS) { document.truncated = true; break; }
                item = { type: type === 'VEVENT' ? 'event' : 'todo', summary: '', attendees: [] };
            }
            continue;
        }
        if (name === 'END') {
            if (nested.length) nested.pop();
            else if (item) { document.items.push(item); item = null; }
            continue;
        }
        if (!item) {
            if (name === 'X-WR-CALNAME') document.name = clip(unescapeText(value), 200);
            continue;
        }
        if (nested.length) continue;
        switch (name) {
            case 'SUMMARY': item.summary = clip(unescapeText(value), 1000); break;
            case 'DESCRIPTION': item.description = clip(unescapeText(value).trim(), 20_000) || undefined; break;
            case 'LOCATION': item.location = clip(unescapeText(value), 1000) || undefined; break;
            case 'DTSTART': item.start = parseTime(line); break;
            case 'DTEND': item.end = parseTime(line); break;
            case 'DUE': item.due = parseTime(line); break;
            case 'RRULE': item.recurrence = clip(value, 500); break;
            case 'STATUS': item.status = clip(value.toUpperCase(), 40); break;
            case 'URL': item.url = safeHttpUrl(value); break;
            case 'ORGANIZER': item.organizer = parsePerson(line); break;
            case 'ATTENDEE': if (item.attendees.length < MAX_ATTENDEES) item.attendees.push(parsePerson(line)); else document.truncated = true; break;
        }
    }
    return seen ? document : null;
}
