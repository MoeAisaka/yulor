import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { uiSettingsFont } from '@/components/ui/tokens';

const here = (file: string) => resolve(__dirname, file);
const screens = readdirSync(__dirname).filter((file) => file.endsWith('.tsx') && !/\.(test|spec)\./.test(file));
const LEVELS = new Set(Object.values(uiSettingsFont).map(({ fontSize, lineHeight }) => `${fontSize}/${lineHeight}`));
const LINE_FOR_SIZE = new Set(Object.values(uiSettingsFont).map(({ fontSize }) => fontSize as number));

/** Every numeric fontSize, with the line height set beside it. */
function fontStyles(file: string): Array<{ at: string; size: number; line?: number }> {
    const source = ts.createSourceFile(file, readFileSync(here(file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: Array<{ at: string; size: number; line?: number }> = [];
    const visit = (node: ts.Node) => {
        if (ts.isObjectLiteralExpression(node)) {
            const number = (name: string) => {
                const property = node.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === name);
                return property && ts.isNumericLiteral(property.initializer) ? Number(property.initializer.text) : undefined;
            };
            const size = number('fontSize');
            if (size !== undefined) found.push({ at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, size, line: number('lineHeight') });
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

describe('settings typography', () => {
    it('keeps whole-pixel levels', () => {
        expect([...LEVELS].sort()).toEqual(['11/16', '12/16', '13/18', '14/20', '16/24', '22/30']);
    });

    it.each(screens)('%s is set in the five settings levels', (file) => {
        const code = readFileSync(here(file), 'utf8');
        expect(code.match(/(?:fontSize|lineHeight):[^,;\n}]*\d\.\d+(?=\s*[,:}\n])/g)?.filter((text) => !text.includes('Math.round')) ?? []).toEqual([]);
        const strays = fontStyles(file).filter(({ size, line }) => !LINE_FOR_SIZE.has(size) || (line !== undefined && !LEVELS.has(`${size}/${line}`)));
        expect(strays).toEqual([]);
    });

    it.each(['../MembersDialog.tsx', '../MemberDetailView.tsx', '../ResourceSharingDialog.tsx'])('%s, a settings pane kept outside this folder, has no half pixel', (file) => {
        expect(readFileSync(here(file), 'utf8').match(/(?:fontSize|lineHeight): \d+\.\d/g) ?? []).toEqual([]);
    });

    it.each(['../../Item.tsx', '../../ItemGroup.tsx'])('%s has no half pixel, and its flat rows use the levels', (file) => {
        const code = readFileSync(here(file), 'utf8');
        expect(code.match(/(?:fontSize|lineHeight):[^,;\n]*\d\.\d/g) ?? []).toEqual([]);
        for (const [, name, body] of code.matchAll(/(flat(?:Title|Subtitle|Detail|HeaderText|FooterText)): (\{.*\}),/g)) expect(body, name).toContain('...uiSettingsFont.');
    });
});
