import { clip } from './officePreview';
import { safeHttpUrl } from './officeRuns';
import { sniffImageMime } from './officeMedia';
import { parseContentLine, unescapeText, type ContentLine } from './icsPreview';
import { base64ToBytes, decodeCharset, decodeQuotedPrintable, unfoldLines } from './textBytes';

export interface ContactValue { value: string; types: string[] }
export interface Contact {
    name: string; organization?: string; title?: string; phones: ContactValue[]; emails: ContactValue[]; addresses: ContactValue[]; urls: string[]; note?: string;
    photo?: { blob: Blob; mime: string };
}
export interface ContactsDocument { contacts: Contact[]; truncated: boolean }

const MAX_CONTACTS = 5000;

/** Quoted-printable values continue after a trailing `=`, without the usual folding space. */
function joinSoftBreaks(lines: string[]): string[] {
    const out: string[] = [];
    let open = false;
    for (const line of lines) {
        if (open) out[out.length - 1] = out[out.length - 1].slice(0, -1) + line;
        else out.push(line);
        open = out[out.length - 1].endsWith('=') && /^[^:]*QUOTED-PRINTABLE/i.test(out[out.length - 1]);
    }
    return out;
}

const decoded = ({ value, params }: ContentLine) => (/QUOTED-PRINTABLE/i.test(params.ENCODING ?? '') ? decodeCharset(decodeQuotedPrintable(value), params.CHARSET) : value);
/** Structured values separate fields with `;` and escape literal ones. Capped: the pattern retries on broken escapes. */
const fields = (value: string) => (value.slice(0, 4000).match(/(?:\\.|[^;\\])*(?:;|$)/g) ?? []).map(part => unescapeText(part.replace(/;$/, '')).trim());
const typed = (line: ContentLine, value: string): ContactValue => ({
    value: clip(value.trim(), 1000),
    types: (line.params.TYPE ?? '').toLowerCase().split(',').filter(type => type && !['internet', 'pref', 'voice'].includes(type)).slice(0, 4),
});

function readPhoto(line: ContentLine): Contact['photo'] {
    const inline = /^data:[^,]*;base64,(.*)$/is.exec(line.value)?.[1] ?? (/^(b|base64)$/i.test(line.params.ENCODING ?? '') ? line.value : null);
    if (!inline || inline.length > 8 * 1024 * 1024) return undefined;
    try {
        const bytes = base64ToBytes(inline);
        const mime = sniffImageMime(bytes);
        return mime && mime !== 'image/svg+xml' ? { blob: new Blob([bytes as BlobPart], { type: mime }), mime } : undefined;
    } catch {
        return undefined;
    }
}

export function parseContacts(source: string): ContactsDocument {
    const contacts: Contact[] = [];
    let contact: (Contact & { structured?: string }) | null = null;
    for (const raw of joinSoftBreaks(unfoldLines(source))) {
        const line = parseContentLine(raw);
        if (!line) continue;
        if (line.name === 'BEGIN' && /^vcard$/i.test(line.value.trim())) {
            if (contacts.length >= MAX_CONTACTS) return { contacts, truncated: true };
            contact = { name: '', phones: [], emails: [], addresses: [], urls: [] };
            continue;
        }
        if (!contact) continue;
        if (line.name === 'END') {
            const { structured, ...rest } = contact;
            contacts.push({ ...rest, name: rest.name || structured || rest.organization || rest.emails[0]?.value || rest.phones[0]?.value || '' });
            contact = null;
            continue;
        }
        const value = decoded(line);
        switch (line.name) {
            case 'FN': contact.name = clip(unescapeText(value).trim(), 300); break;
            case 'N': {
                const [family = '', given = '', middle = ''] = fields(value);
                // Chinese, Japanese and Korean names put the family name first, unspaced.
                contact.structured = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(family + given) ? `${family}${middle}${given}` : [given, middle, family].filter(Boolean).join(' ');
                break;
            }
            case 'ORG': contact.organization = clip(fields(value).filter(Boolean).join(' · '), 300) || undefined; break;
            case 'TITLE': contact.title = clip(unescapeText(value), 300) || undefined; break;
            case 'TEL': if (value.trim()) contact.phones.push(typed(line, value.replace(/^tel:/i, ''))); break;
            case 'EMAIL': if (value.trim()) contact.emails.push(typed(line, unescapeText(value))); break;
            case 'ADR': {
                const address = fields(value).filter(Boolean).join(', ');
                if (address) contact.addresses.push(typed(line, address));
                break;
            }
            case 'URL': { const url = safeHttpUrl(unescapeText(value)); if (url) contact.urls.push(url); break; }
            case 'NOTE': contact.note = clip(unescapeText(value).trim(), 10_000) || undefined; break;
            case 'PHOTO': contact.photo ??= readPhoto(line); break;
        }
    }
    return { contacts, truncated: false };
}
