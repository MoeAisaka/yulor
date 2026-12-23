import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const chatListPath = path.resolve(__dirname, 'ChatList.tsx');

describe('ChatList scroll-to-bottom overlay hit-area regression guard', () => {
    it('never spans left:0..right:0 or puts pointerEvents in StyleSheet (which browsers drop to auto)', () => {
        const source = fs.readFileSync(chatListPath, 'utf8');

        // StyleSheet rules must never contain invalid CSS `pointerEvents: 'box-none'`
        expect(source).not.toMatch(/pointerEvents\s*:\s*['"]box-none['"]/);

        // The scroll-to-bottom wrapper View must pass pointerEvents="box-none" as a JSX prop
        expect(source).toMatch(/pointerEvents="box-none"\s*\n\s*testID="chat-scroll-to-bottom-container"/);

        // Extract scrollButtonContainer style block and ensure it is tightly bounded (32x32 centered), not full-width
        const match = source.match(/scrollButtonContainer\s*:\s*\{([\s\S]*?)\}/);
        expect(match).toBeTruthy();
        const block = match![1];
        expect(block).not.toMatch(/\bleft\s*:\s*0\b/);
        expect(block).not.toMatch(/\bright\s*:\s*0\b/);
        expect(block).toMatch(/left\s*:\s*['"]50%['"]/);
        expect(block).toMatch(/width\s*:\s*32\b/);
        expect(block).toMatch(/height\s*:\s*32\b/);
    });

    it('animates vertical lift via GPU translateY after first-paint arming and never reads sibling composer layout.y', () => {
        const source = fs.readFileSync(chatListPath, 'utf8');
        expect(source).toContain('translateY: -props.bottomOffset');
        expect(source).toContain("transitionProperty: armed && duration > 0 ? 'transform' : 'none'");

        const sessionViewSource = fs.readFileSync(path.resolve(__dirname, '../-session/SessionView.tsx'), 'utf8');
        expect(sessionViewSource).toContain('computeVisibleBottomDockHeight');
        expect(sessionViewSource).not.toContain('setComposerY');
    });
});
