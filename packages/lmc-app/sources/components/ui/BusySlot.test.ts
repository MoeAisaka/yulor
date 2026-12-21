import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ OS: 'web' }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', View: 'View', Platform: platform }));
import { BusySlot } from './BusySlot';

const h = React.createElement as any;

describe('BusySlot', () => {
    afterEach(() => { platform.OS = 'web'; vi.unstubAllGlobals(); });

    it('keeps the idle content laid out and draws the spinner outside the flow', () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        const draw = (busy: boolean) => act(() => { const element = h(BusySlot, { busy, color: 'red' }, h('Label')); if (tree) tree.update(element); else tree = create(element); });
        const content = () => tree.root.findByType('Label').parent;
        draw(false);
        const idle = content().props.style;
        expect(tree.root.findAllByType('ActivityIndicator')).toHaveLength(0);
        draw(true);
        // Only its opacity may change.
        expect({ ...content().props.style, opacity: 1 }).toEqual(idle);
        expect(content().props.style.opacity).toBe(0);
        const spinner = tree.root.findByType('ActivityIndicator');
        expect(spinner.props).toMatchObject({ size: 16, color: 'red' });
        expect(spinner.parent.props).toMatchObject({ pointerEvents: 'none', style: { position: 'absolute', top: 0, bottom: 0 } });
        platform.OS = 'ios';
        draw(true);
        expect(tree.root.findByType('ActivityIndicator').props.size).toBe('small');
        act(() => tree.unmount());
    });
});

/** Files whose buttons have a fixed width and height, so a bare spinner cannot resize them. */
const FIXED_SIZE = new Set([
    'AgentGoalBar.tsx', 'AgentInput.tsx', 'HomeDock.tsx', 'lmc/ExternalQuotaPanel.tsx', 'lmc/VoiceInputButton.tsx', 'lmc/QueueStrip.tsx',
    // Full-width bar with a fixed height; a thumbnail; a screen; cards whose spinner matches their 20px icon.
    'lmc/BotTriggersDialog.tsx', 'lmc/FeedbackPanel.tsx', 'lmc/RemoteBrowserPane.tsx', 'lmc/MigrateMachineDialog.tsx', 'tools/views/FileView.tsx',
]);

describe('spinners in buttons', () => {
    it('go through BusySlot unless the button has a fixed size', () => {
        const root = resolve(__dirname, '..');
        const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? walk(join(dir, entry.name)) : /\.tsx$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) ? [join(dir, entry.name)] : []);
        const bare: string[] = [];
        for (const file of walk(root)) {
            const name = file.slice(root.length + 1);
            const code = readFileSync(file, 'utf8');
            if (name === 'ui/BusySlot.tsx' || FIXED_SIZE.has(name) || !code.includes('<ActivityIndicator')) continue;
            const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
            const visit = (node: ts.Node) => {
                if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText() === 'ActivityIndicator') {
                    for (let up: ts.Node | undefined = node.parent; up; up = up.parent) {
                        if (ts.isJsxElement(up) && /Pressable|Touchable|Button$/.test(up.openingElement.tagName.getText())) {
                            bare.push(`${name}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
                            break;
                        }
                    }
                }
                ts.forEachChild(node, visit);
            };
            visit(source);
        }
        expect(bare).toEqual([]);
    });
});
