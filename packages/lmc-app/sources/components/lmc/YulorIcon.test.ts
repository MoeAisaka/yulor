// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
}));

import { YulorIcon, type YulorIconName } from './YulorIcon';

describe('YulorIcon (Lucide 1.75px pure-SVG icon library)', () => {
    let host: HTMLDivElement | null = null;
    let root: Root | null = null;

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root!.unmount();
            });
            root = null;
        }
        host?.remove();
        host = null;
    });

    it('renders crisp 24x24 rounded-stroke SVG with data-yulor-icon for representative icons across all 4 core surfaces', async () => {
        const samples: YulorIconName[] = [
            'panel-left',
            'layers',
            'layout-grid',
            'blocks-plus',
            'ellipsis',
            'plus',
            'arrow-up',
            'lightbulb',
            'sparkles',
            'terminal',
            'pencil',
            'file-text',
            'search',
            'globe',
            'wrench',
            'settings',
            'contrast',
            'message-circle',
            'laptop',
            'sliders',
            'user-circle',
            'info',
            'key',
            'shield-check',
            'gauge',
        ];

        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        await act(async () => {
            root!.render(
                React.createElement(
                    'div',
                    {},
                    samples.map((name) =>
                        React.createElement(YulorIcon, { key: name, name, size: 18, color: '#111827' }),
                    ),
                ),
            );
        });

        for (const name of samples) {
            const svg = host.querySelector(`svg[data-yulor-icon="${name}"]`);
            expect(svg, `missing svg for ${name}`).toBeTruthy();
            expect(svg!.getAttribute('viewBox')).toBe('0 0 24 24');
            expect(svg!.getAttribute('width')).toBe('18');
            expect(svg!.getAttribute('stroke')).toBe('#111827');
            expect(svg!.getAttribute('stroke-width')).toBe('1.75');
            expect(svg!.getAttribute('stroke-linecap')).toBe('round');
            expect(svg!.children.length).toBeGreaterThan(0);
        }
    });
});
