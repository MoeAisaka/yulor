/**
 * Displays Excel numbers the way their cell format asks for.
 *
 * Workbooks store dates, percentages and money as bare numbers; the format
 * code carries the meaning. This covers the built-in codes and the common
 * custom ones. A code it cannot render falls back to the plain number, never
 * to a wrong one.
 */
const BUILT_IN: Record<number, string> = {
    0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00',
    5: '$#,##0;-$#,##0', 6: '$#,##0;-$#,##0', 7: '$#,##0.00;-$#,##0.00', 8: '$#,##0.00;-$#,##0.00',
    9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
    // 14 and 22 follow the reader's locale in Excel; ISO order cannot be misread.
    14: 'yyyy-mm-dd', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM',
    20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm',
    27: 'yyyy-mm-dd', 28: 'yyyy-mm-dd', 29: 'yyyy-mm-dd', 30: 'yyyy-mm-dd', 31: 'yyyy-mm-dd', 32: 'h:mm', 33: 'h:mm:ss',
    34: 'yyyy-mm-dd', 35: 'yyyy-mm-dd', 36: 'yyyy-mm-dd',
    37: '#,##0;(#,##0)', 38: '#,##0;(#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;(#,##0.00)',
    41: '#,##0;(#,##0);"-"', 42: '$#,##0;($#,##0);"-"', 43: '#,##0.00;(#,##0.00);"-"', 44: '$#,##0.00;($#,##0.00);"-"',
    45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 48: '##0.0E+0', 49: '@',
    50: 'yyyy-mm-dd', 51: 'yyyy-mm-dd', 52: 'yyyy-mm-dd', 53: 'yyyy-mm-dd', 54: 'yyyy-mm-dd', 55: 'h:mm', 56: 'h:mm:ss',
    57: 'yyyy-mm-dd', 58: 'yyyy-mm-dd',
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MAX_SERIAL = 2958466; // 10000-01-01

type Token =
    | { kind: 'literal'; text: string }
    | { kind: 'digits'; text: string }
    | { kind: 'percent' }
    | { kind: 'date'; text: string }
    | { kind: 'elapsed'; unit: string; width: number }
    | { kind: 'ampm'; am: string; pm: string }
    | { kind: 'text' };
interface Section { tokens: Token[]; date: boolean; general: boolean; condition?: { op: string; value: number } }

const cache = new Map<string, Section[]>();

function splitSections(code: string): string[] {
    const out: string[] = [];
    let start = 0;
    let quoted = false;
    for (let i = 0; i < code.length; i += 1) {
        const char = code[i];
        if (char === '\\') i += 1;
        else if (char === '"') quoted = !quoted;
        else if (char === ';' && !quoted) { out.push(code.slice(start, i)); start = i + 1; }
    }
    out.push(code.slice(start));
    return out.slice(0, 4);
}

function parseSection(code: string): Section {
    const section: Section = { tokens: [], date: false, general: false };
    const { tokens } = section;
    const literal = (text: string) => {
        const last = tokens[tokens.length - 1];
        if (last?.kind === 'literal') last.text += text;
        else if (text) tokens.push({ kind: 'literal', text });
    };
    let i = 0;
    while (i < code.length) {
        const char = code[i];
        if (char === '"') {
            const end = code.indexOf('"', i + 1);
            literal(code.slice(i + 1, end < 0 ? code.length : end));
            i = end < 0 ? code.length : end + 1;
        } else if (char === '\\') {
            literal(code[i + 1] ?? '');
            i += 2;
        } else if (char === '_') {
            literal(' ');
            i += 2;
        } else if (char === '*') {
            i += 2;
        } else if (char === '[') {
            const end = code.indexOf(']', i);
            const body = code.slice(i + 1, end < 0 ? code.length : end);
            i = end < 0 ? code.length : end + 1;
            const elapsed = /^(h+|m+|s+)$/i.exec(body);
            const condition = /^(<=|>=|<>|<|>|=)\s*(-?\d+(?:\.\d+)?)$/.exec(body);
            if (elapsed) {
                tokens.push({ kind: 'elapsed', unit: body[0].toLowerCase(), width: body.length });
                section.date = true;
            } else if (condition) section.condition = { op: condition[1], value: Number(condition[2]) };
            else if (body[0] === '$') literal(body.slice(1).split('-', 1)[0]);
        } else if (/^general/i.test(code.slice(i, i + 7))) {
            section.general = true;
            tokens.push({ kind: 'digits', text: 'General' });
            i += 7;
        } else if (/^am\/pm/i.test(code.slice(i, i + 5))) {
            tokens.push({ kind: 'ampm', am: 'AM', pm: 'PM' });
            section.date = true;
            i += 5;
        } else if (/^a\/p/i.test(code.slice(i, i + 3))) {
            tokens.push({ kind: 'ampm', am: 'A', pm: 'P' });
            section.date = true;
            i += 3;
        } else if (code.startsWith('上午/下午', i)) {
            tokens.push({ kind: 'ampm', am: '上午', pm: '下午' });
            section.date = true;
            i += 5;
        } else if (/[ymdhs]/i.test(char)) {
            let end = i + 1;
            while (end < code.length && code[end].toLowerCase() === char.toLowerCase()) end += 1;
            tokens.push({ kind: 'date', text: code.slice(i, end).toLowerCase() });
            section.date = true;
            i = end;
        } else if (/[0#?]/.test(char) || (char === '.' && /[0#?]/.test(code[i + 1] ?? ''))) {
            const match = /^[0#?.,]+(?:E[+-][0#?]+)?(?:\s*\/\s*[0-9#?]+)?/i.exec(code.slice(i))!;
            tokens.push({ kind: 'digits', text: match[0] });
            i += match[0].length;
        } else if (char === '%') {
            tokens.push({ kind: 'percent' });
            i += 1;
        } else if (char === '@') {
            tokens.push({ kind: 'text' });
            i += 1;
        } else {
            literal(char);
            i += 1;
        }
    }
    return section;
}

function sectionsFor(code: string): Section[] {
    let sections = cache.get(code);
    if (!sections) {
        sections = splitSections(code.slice(0, 512)).map(parseSection);
        if (cache.size > 500) cache.clear();
        cache.set(code, sections);
    }
    return sections;
}

/** Excel "General": the stored value without binary floating-point noise. */
function general(value: number, raw: string): string {
    if (/^-?\d+$/.test(raw)) return raw;
    const rounded = Number(value.toPrecision(15));
    return String(rounded);
}

/** Rounds half away from zero on the decimal digits, as Excel does (1.005 at 2 places is 1.01). */
function toFixed(value: number, digits: number): string {
    const clean = Number(value.toPrecision(15));
    const text = String(clean);
    if (text.includes('e') || Math.abs(clean) >= 1e15) return clean.toFixed(digits);
    return Number(`${Math.round(Number(`${text}e${digits}`))}e-${digits}`).toFixed(digits);
}

function formatDigits(value: number, pattern: string, raw: string): string | null {
    if (pattern === 'General') return general(value, raw);
    if (pattern.includes('/')) return null;
    const exponent = /E([+-])([0#?]+)$/i.exec(pattern);
    if (exponent) {
        const mantissa = pattern.slice(0, exponent.index);
        const [digits, power] = value.toExponential((mantissa.split('.')[1] ?? '').length).split('e');
        const n = Number(power);
        return `${digits}E${n < 0 ? '-' : exponent[1] === '+' ? '+' : ''}${String(Math.abs(n)).padStart(exponent[2].length, '0')}`;
    }
    const [whole, ...rest] = pattern.split('.');
    const fraction = rest.join('');
    // Commas after the last digit divide by a thousand each; commas between digits group.
    const trailing = /,+$/.exec(rest.length ? fraction : whole)?.[0].length ?? 0;
    const grouped = /[0#?],+[0#?]/.test(whole);
    const places = fraction.replace(/,/g, '');
    const minPlaces = places.replace(/[#?]+$/, '').length;
    let [integer, decimals = ''] = toFixed(value / 1000 ** trailing, Math.min(places.length, 20)).split('.');
    while (decimals.length > minPlaces && decimals.endsWith('0')) decimals = decimals.slice(0, -1);
    const minDigits = (whole.match(/0/g) ?? []).length;
    if (integer === '0' && minDigits === 0) integer = '';
    integer = integer.padStart(minDigits, '0');
    if (grouped) integer = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return integer + (decimals ? `.${decimals}` : '') || '0';
}

function formatDate(serial: number, section: Section, date1904: boolean): string | null {
    let days = date1904 ? serial + 1462 : serial;
    if (!Number.isFinite(days) || days < 0 || days >= MAX_SERIAL) return null;
    // Excel keeps Lotus's nonexistent 1900-02-29, so earlier serials are one day off.
    if (!date1904 && days >= 1 && days < 60) days += 1;
    const showsFraction = section.tokens.some(token => token.kind === 'digits');
    const unit = showsFraction ? 1 : 1000;
    const ms = Math.round((days - 25569) * 86_400_000 / unit) * unit;
    const date = new Date(ms);
    const elapsed = Math.round(serial * 86_400_000 / unit) * unit / 1000;
    const hasAmPm = section.tokens.some(token => token.kind === 'ampm');
    const pad = (value: number, width: number) => String(value).padStart(width, '0');
    const { tokens } = section;
    // `m` is minutes right after hours or right before seconds, months otherwise.
    const neighbour = (from: number, step: number): string => {
        for (let i = from + step; i >= 0 && i < tokens.length; i += step) {
            const token = tokens[i];
            if (token.kind === 'date') return token.text[0];
            if (token.kind === 'elapsed') return token.unit;
        }
        return '';
    };
    return tokens.map((token, index) => {
        switch (token.kind) {
            case 'literal': return token.text;
            case 'ampm': return date.getUTCHours() < 12 ? token.am : token.pm;
            case 'digits': {
                const places = token.text.split('.')[1]?.length ?? 0;
                return places ? `.${pad(date.getUTCMilliseconds(), 3).padEnd(places, '0').slice(0, places)}` : '';
            }
            case 'elapsed': {
                const divisor = token.unit === 'h' ? 3600 : token.unit === 'm' ? 60 : 1;
                return pad(Math.floor(elapsed / divisor), token.width);
            }
            case 'date': {
                const width = token.text.length;
                const short = Math.min(width, 2);
                switch (token.text[0]) {
                    case 'y': return width <= 2 ? pad(date.getUTCFullYear() % 100, 2) : String(date.getUTCFullYear());
                    case 'd': {
                        if (width <= 2) return pad(date.getUTCDate(), width);
                        const day = DAYS[date.getUTCDay()];
                        return width === 3 ? day.slice(0, 3) : day;
                    }
                    case 'h': {
                        const hour = date.getUTCHours();
                        return pad(hasAmPm ? hour % 12 || 12 : hour, short);
                    }
                    case 's': return pad(date.getUTCSeconds(), short);
                    default: {
                        if (width <= 2 && (neighbour(index, -1) === 'h' || neighbour(index, 1) === 's')) return pad(date.getUTCMinutes(), width);
                        const month = date.getUTCMonth();
                        if (width <= 2) return pad(month + 1, width);
                        return width === 3 ? MONTHS[month].slice(0, 3) : width === 5 ? MONTHS[month][0] : MONTHS[month];
                    }
                }
            }
            default: return '';
        }
    }).join('');
}

function matches(value: number, { op, value: limit }: { op: string; value: number }) {
    switch (op) {
        case '<': return value < limit;
        case '<=': return value <= limit;
        case '>': return value > limit;
        case '>=': return value >= limit;
        case '<>': return value !== limit;
        default: return value === limit;
    }
}

export interface ExcelFormats { codes: ReadonlyMap<number, string>; date1904: boolean }

/** `raw` is the stored number as text; it is returned untouched when it is not a number. */
export function formatExcelNumber(raw: string, numFmtId: number, formats: ExcelFormats): string {
    const trimmed = raw.trim();
    const value = Number(trimmed);
    if (!trimmed || !Number.isFinite(value)) return raw;
    const code = formats.codes.get(numFmtId) ?? BUILT_IN[numFmtId] ?? 'General';
    if (code === 'General' || code === '@') return general(value, trimmed);
    const sections = sectionsFor(code);
    let section = sections[0];
    let signed = value < 0;
    const conditional = sections.find(item => item.condition && matches(value, item.condition));
    if (sections.some(item => item.condition)) {
        section = conditional ?? sections.find((item, i) => i > 0 && !item.condition) ?? sections[0];
    } else if (value < 0 && sections.length > 1 && sections[1].tokens.length) {
        section = sections[1];
        signed = false; // The negative section writes its own sign or brackets.
    } else if (value === 0 && sections.length > 2) {
        section = sections[2];
    }
    if (section.general) return general(value, trimmed);
    if (section.date) return formatDate(value, section, formats.date1904) ?? general(value, trimmed);
    const numbers = section.tokens.filter(token => token.kind === 'digits');
    // Digit groups split by literals (phone-style masks) are left as the plain number.
    if (numbers.length > 1) return general(value, trimmed);
    if (!numbers.length) {
        const text = section.tokens.map(token => (token.kind === 'literal' ? token.text : token.kind === 'text' ? general(value, trimmed) : '')).join('').trim();
        return text || (sections.length > 1 ? '' : general(value, trimmed));
    }
    const percents = section.tokens.filter(token => token.kind === 'percent').length;
    const digits = formatDigits(Math.abs(value) * 100 ** percents, (numbers[0] as { text: string }).text, trimmed.replace(/^-/, ''));
    if (digits === null) return general(value, trimmed);
    const body = section.tokens.map(token => (token.kind === 'literal' ? token.text : token.kind === 'digits' ? digits : token.kind === 'percent' ? '%' : '')).join('').trim();
    return signed && /[1-9]/.test(digits) ? `-${body}` : body;
}
