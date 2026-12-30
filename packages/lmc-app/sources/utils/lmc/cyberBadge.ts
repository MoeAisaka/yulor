/** The number and the barcode on a cyber employee's badge. Both come from the id alone, so a badge never changes. */

/** FNV-1a, 32 bits. */
function hash(text: string): number {
    let value = 0x811c9dc5;
    for (const char of text) {
        value ^= char.codePointAt(0)!;
        value = Math.imul(value, 0x01000193) >>> 0;
    }
    return value;
}

/**
 * Formats a cyber employee's sequential badge number (`1` -> `'0001'`, `12` -> `'0012'`).
 * Falls back to a deterministic 4-digit FNV-1a hash only when a legacy snapshot has no persisted number.
 */
export function staffNumber(id: string, badgeNumber?: number | null): string {
    if (typeof badgeNumber === 'number' && Number.isSafeInteger(badgeNumber) && badgeNumber > 0) {
        return String(badgeNumber).padStart(4, '0');
    }
    return String((hash(id) % 9999) + 1).padStart(4, '0');
}

export const badgeCode = (id: string, badgeNumber?: number | null) => `YULOR-AI-${staffNumber(id, badgeNumber)}`;

/** One of `count` looks for the drawn portrait. */
export const badgeLook = (id: string, count: number) => (hash(`look:${id}`) >>> 8) % count;

/** Code 39: five bars and four spaces a character, `w` for the wide ones. Only what a badge code uses. */
const CODE39: Record<string, string> = {
    '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn',
    A: 'wnnnnwnnw', I: 'nnwnnwwnn', L: 'nnwnnnnww', O: 'wnnnwnnwn', R: 'wnnnnnwwn', U: 'wwnnnnnnw', Y: 'wwnnwnnnn',
    '-': 'nwnnnnwnw', '*': 'nwnnwnwnn',
};
const WIDE = 2.5;

/** The bars of a code a scanner can read, as one path of `height`, and the width they take. */
export function barcodePath(code: string, height: number): { d: string; width: number; bars: number } {
    let x = 0;
    let bars = 0;
    let d = '';
    for (const char of `*${code.toUpperCase()}*`) {
        const pattern = CODE39[char];
        if (!pattern) continue;
        [...pattern].forEach((size, index) => {
            const width = size === 'w' ? WIDE : 1;
            if (index % 2 === 0) {
                d += `M${x} 0h${width}v${height}h-${width}z`;
                bars += 1;
            }
            x += width;
        });
        x += 1;
    }
    return { d, width: x - 1, bars };
}
