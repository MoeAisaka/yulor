import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * interaction.css paints hover as `::after { inset: 0; border-radius: inherit }`,
 * so a pressable without a corner of its own shows a square box inside a rounded
 * card. Every pressable under components/ needs one of:
 *   - a border radius in its style (directly, through its stylesheet or a helper),
 *   - `dataSet={{ yulorHover: 'inset' }}` for rows that run edge to edge,
 *   - `interaction="none"` when something else shows the feedback.
 */
const ROOT = resolve(__dirname, '../components');
/** Style helpers and pass-through props whose radius is set in another file. */
const ROUNDED_ELSEWHERE = /\b(paneControlFrame|dialogButtonTokens|MOBILE_(?:ICON|PRIMARY)_ACTION_GEOMETRY|iconActionFrame|textActionFrame|buttonStyle|chipStyle|manageChip)\b/;
/** The adapter's own wrapper hands its caller's style through. */
const WRAPPERS = new Set(['BubblePressable.tsx']);

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? (entry.name === 'dev' ? [] : walk(join(dir, entry.name)))
        : /\.tsx$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) ? [join(dir, entry.name)] : []);

export function squareHoverPressables(file: string, code: string): string[] {
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const tags = new Set<string>();
    const values = new Map<string, ts.Expression[]>();
    const properties = new Map<string, ts.Expression[]>();
    const add = (map: Map<string, ts.Expression[]>, key: string, value: ts.Expression) => map.set(key, [...(map.get(key) ?? []), value]);
    const collect = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && /InteractionPressable|BubblePressable/.test(node.moduleSpecifier.getText())) {
            const named = node.importClause?.namedBindings;
            if (named && ts.isNamedImports(named)) named.elements.forEach((el) => { if (/Pressable|Touchable/.test((el.propertyName ?? el.name).text)) tags.add(el.name.text); });
        }
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) add(values, node.name.text, node.initializer);
        if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) add(properties, node.name.text, node.initializer);
        ts.forEachChild(node, collect);
    };
    collect(source);
    const isRounded = (node: ts.Node, depth = 0): boolean => {
        const text = node.getText();
        if (/\b(?:border\w*Radius|absoluteFill)\b/.test(text) || ROUNDED_ELSEWHERE.test(text)) return true;
        if (depth > 5) return false;
        let found = false;
        const visit = (child: ts.Node) => {
            if (found) return;
            if (ts.isPropertyAccessExpression(child) && /^(?:styles?|stylesheet|s)$/.test(child.expression.getText())) {
                found = (properties.get(child.name.text) ?? []).some((value) => isRounded(value, depth + 1));
            } else if (ts.isIdentifier(child) && values.has(child.text) && !/^(?:theme|colors|styles?|stylesheet|tokens)$/.test(child.text)
                && !(ts.isPropertyAccessExpression(child.parent) && child.parent.name === child)) {
                found = values.get(child.text)!.some((value) => value !== node && value.getText().length < 6000 && isRounded(value, depth + 1));
            }
            if (!found) ts.forEachChild(child, visit);
        };
        visit(node);
        return found;
    };
    const square: string[] = [];
    const visit = (node: ts.Node) => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && tags.has(node.tagName.getText())) {
            const attribute = (name: string) => node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name)?.initializer;
            const spreads = node.attributes.properties.filter(ts.isJsxSpreadAttribute);
            const style = attribute('style');
            const ok = /^"none"$|^\{?'none'\}?$/.test(attribute('interaction')?.getText() ?? '')
                || node.attributes.getText().includes("yulorHover: 'inset'")
                || (style && isRounded(style))
                || spreads.some((spread) => isRounded(spread.expression));
            if (!ok) square.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return square;
}

describe('hover overlays follow a rounded corner', () => {
    it('finds no pressable that would paint a square box', () => {
        const square = walk(ROOT).filter((file) => !WRAPPERS.has(file.slice(ROOT.length + 1)))
            .flatMap((file) => squareHoverPressables(file.slice(ROOT.length + 1), readFileSync(file, 'utf8')));
        expect(square).toEqual([]);
    }, 20_000);

    it('recognises the defect it guards against', () => {
        const card = (inner: string) => `import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
            const styles = StyleSheet.create({ open: { flex: 1 }, round: { borderRadius: 8 } });
            export const Card = () => <View style={{ borderRadius: 12 }}>${inner}</View>;`;
        expect(squareHoverPressables('Card.tsx', card('<Pressable style={({ pressed }) => ({ flex: 1, opacity: pressed ? 0.7 : 1 })} />'))).toEqual(['Card.tsx:3']);
        expect(squareHoverPressables('Card.tsx', card('<Pressable style={styles.open} />'))).toEqual(['Card.tsx:3']);
        expect(squareHoverPressables('Card.tsx', card('<Pressable onPress={go} />'))).toEqual(['Card.tsx:3']);
        for (const fine of ['<Pressable style={styles.round} />', '<Pressable interaction="none" />', "<Pressable dataSet={{ yulorHover: 'inset' }} />"]) {
            expect(squareHoverPressables('Card.tsx', card(fine))).toEqual([]);
        }
    });

    it('keeps the saved-file card on concentric corners', () => {
        const card = readFileSync(join(ROOT, 'SavedFileCard.tsx'), 'utf8');
        const main = card.slice(card.indexOf('testID={`saved-file-main-'), card.indexOf('<FileIcon'));
        expect(main).toContain('borderRadius: 8');
        expect(readFileSync(resolve(__dirname, '../interaction.css'), 'utf8')).toMatch(/\[data-yulor-hover="inset"\][^{]*::after \{\s*inset: 2px;\s*border-radius: 6px;/);
    });
});
