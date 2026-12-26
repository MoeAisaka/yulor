import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { markdownToRichHtml } from '@/components/markdown/markdownToRichHtml';
import { readingStyles } from '@/components/markdown/readingStyles';

/**
 * Nothing marks a row, card or quote with a coloured bar on its left. Selection is a fill and a heavier
 * title; tone is an icon, a tint or an even border. Hairline dividers, neutral indents and the
 * +/- edge of a diff are structure, not decoration.
 */
const ROOT = join(__dirname, '..');
const DIFF = 'app/(app)/session/[id]/file.tsx';
const NEUTRAL = /(?:divider|border|hairline|\bc\.line|transparent)/i;

function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return ['trash', 'translations', 'changelog'].includes(entry.name) ? [] : files(path);
        return /\.(?:tsx?|css)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name) ? [path] : [];
    });
}

/** What reads as a stripe in one source file, each with its line. */
export function leftStripes(source: string): string[] {
    const found: string[] = [];
    const at = (index: number) => source.slice(0, index).split('\n').length;
    for (const match of source.matchAll(/\{([^{}]{0,500})\}/g)) {
        const body = match[1];
        const wide = /borderLeftWidth:\s*(?:[^,\n}]*\?\s*)?([\d.]+)/.exec(body);
        const color = /borderLeftColor:\s*([^,\n}]+)/.exec(body)?.[1] ?? '';
        if (wide && Number(wide[1]) > 1 && !NEUTRAL.test(color)) found.push(`${at(match.index)}: border ${wide[1]} ${color}`);
        if (/position:\s*'?absolute/.test(body) && /\bleft:\s*-?\d/.test(body) && /\bwidth:\s*[2-6](?:px)?\s*(?:[,;\n]|$)/.test(body.trim()) && (/\bbottom:/.test(body) || /\bheight:\s*(?:1[2-9]|[2-9]\d)/.test(body))) found.push(`${at(match.index)}: bar`);
    }
    for (const match of source.matchAll(/inset [2-9]px 0 0 (?:0 )?[#\w]|border-left:\s*(?:[2-9]|\d\d)(?:\.\d+)?px solid (?!var\(--lmc-prose-divider\)|#cbd5e1)/g)) found.push(`${at(match.index)}: ${match[0]}`);
    return found;
}

describe('no coloured bar on the left', () => {
    it('recognises each way one has been drawn', () => {
        expect(leftStripes("{ position: 'absolute', left: 2, top: 11, bottom: 11, width: 3, borderRadius: 2 }")).toHaveLength(1);
        expect(leftStripes('{ borderLeftWidth: 3, borderLeftColor: colors.brand }')).toHaveLength(1);
        expect(leftStripes("boxShadow: 'inset 3px 0 0 #DC2626'")).toHaveLength(1);
        expect(leftStripes('border-left:3px solid ${spec.border};')).toHaveLength(1);
        expect(leftStripes('{ borderLeftWidth: 1, borderLeftColor: theme.colors.divider }')).toEqual([]);
        expect(leftStripes('{ paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: colors.border }')).toEqual([]);
    });

    it('finds none in the app', () => {
        const all = files(ROOT).map((path) => [relative(ROOT, path), readFileSync(path, 'utf8')] as const);
        expect(all.length).toBeGreaterThan(500);
        expect(all.filter(([path]) => path !== DIFF).flatMap(([path, source]) => leftStripes(source).map((stripe) => `${path}:${stripe}`))).toEqual([]);
        const everything = all.map(([, source]) => source).join('\n');
        for (const gone of ['session-row-active-bar', 'yulorActiveBar', 'yulor-item-active-bar', 'queue-accent-', 'stage-card-active']) expect(everything, gone).not.toContain(gone);
    });

    it('copies and prints callouts with an even border, and quotes with a neutral rule', () => {
        const html = markdownToRichHtml('> [!WARNING]\n> Check it\n\n> Said before');
        expect(html).toContain('border:1px solid #e5e7eb');
        expect(html).not.toMatch(/border-left:3px/);
        expect(readingStyles).toContain('border-left: 2px solid var(--lmc-prose-divider)');
        expect(readingStyles).not.toMatch(/data-lmc-block="quote"\] \{[^}]*border[^;}]*prose-accent/);
    });
});
