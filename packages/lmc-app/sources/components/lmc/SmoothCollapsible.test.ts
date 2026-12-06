import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sourcesDir = resolve(__dirname, '../..');

describe('SmoothCollapsible CSS contract', () => {
    it('uses strict direct-child selector so nested collapsibles never interfere with each other', () => {
        const css = readFileSync(resolve(sourcesDir, 'interaction.css'), 'utf8');
        expect(css).toContain('[data-yulor-collapsible="true"]');
        expect(css).toContain('[data-yulor-collapsible="true"][data-collapsed="true"]');
        expect(css).toContain('[data-yulor-collapsible="true"][data-collapsed="true"] > [data-yulor-collapsible-inner="true"]');
        expect(css).toContain('[data-yulor-chevron="true"][data-chevron-mode="forward-down"][data-expanded="true"]');
        expect(css).toContain('[data-yulor-chevron="true"][data-chevron-mode="down-up"][data-expanded="true"]');
        expect(css).toContain('[data-yulor-chevron="true"][data-chevron-mode="up-down"][data-expanded="true"]');
        expect(css).toContain('html[data-lmc-motion="off"] [data-yulor-collapsible="true"]');
        expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    });
});
