import type { MarkdownSpanTone } from './parseMarkdown';

/** Text inks only, each 4.5:1 or better on the chat surface. A tone never brings a fill. */
export const MARKDOWN_TONE_INK: Record<'light' | 'dark', Record<MarkdownSpanTone, string>> = {
    light: { accent: '#1D4ED8', success: '#15803D', warning: '#B45309', danger: '#B91C1C', muted: '#64748B' },
    dark: { accent: '#7CB3FF', success: '#4ADE80', warning: '#FBBF24', danger: '#F87171', muted: '#94A3B8' },
};

const TONE_NAMES: ReadonlyMap<string, MarkdownSpanTone> = new Map(Object.entries({
    accent: 'accent blue indigo cyan',
    success: 'success green emerald teal',
    warning: 'warning amber orange yellow',
    danger: 'danger red rose crimson',
    muted: 'muted gray grey slate secondary',
} satisfies Record<MarkdownSpanTone, string>).flatMap(
    ([tone, names]) => names.split(' ').map((name) => [name, tone as MarkdownSpanTone] as const),
));

const ATTRIBUTE = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

/**
 * Maps a `<span>` or `<font>` tag's attributes onto the closed tone set. Names
 * only: hex, rgb(), backgrounds and every other declaration are dropped, so a
 * reply can hint at meaning but never paint the transcript.
 */
export function toneFromAttributes(attrs: string): MarkdownSpanTone | undefined {
    const values = new Map<string, string>();
    for (const [, name, double, single, bare] of attrs.matchAll(ATTRIBUTE)) {
        const key = name.toLowerCase();
        if (!values.has(key)) values.set(key, (double ?? single ?? bare ?? '').trim().toLowerCase());
    }
    const className = values.get('class')?.split(/\s+/).find((name) => name.startsWith('tone-') && TONE_NAMES.has(name.slice(5)));
    const declared = values.get('style')?.split(';').map((rule) => rule.split(':')).find(([property]) => property.trim() === 'color')?.[1];
    for (const name of [values.get('data-tone'), className?.slice(5), values.get('color'), declared?.replace('!important', '').trim()]) {
        const tone = name === undefined ? undefined : TONE_NAMES.get(name);
        if (tone) return tone;
    }
    return undefined;
}
