import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeneratedImageCard } from './GeneratedImageCard';

vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web' } }));

describe('generated image reveal', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
    it.each([true, false])('keeps the same box during decoding and honors reduced motion %s', reduce => {
        vi.useFakeTimers();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('window', { matchMedia: () => ({ matches: reduce }) });
        let loaded: () => void;
        vi.stubGlobal('Image', class {
            onload!: () => void;
            set src(_src: string) { loaded = this.onload; }
        });
        let root: any;
        const card = (uri?: string) => React.createElement(GeneratedImageCard, { uri, ratio: 1.5 });
        act(() => { root = create(card()); });
        const stage = () => {
            const { testID, style } = root.root.findAllByType('View')[0].props;
            expect(style.aspectRatio).toBe(1.5);
            return testID;
        };
        expect(stage()).toBe('generated-image-skeleton');
        act(() => root.update(card('image')));
        act(() => loaded());
        if (!reduce) {
            expect(stage()).toBe('generated-image-blur');
            act(() => { vi.advanceTimersByTime(160); });
            expect(stage()).toBe('generated-image-reveal');
            act(() => { vi.advanceTimersByTime(360); });
        }
        expect(stage()).toBe('generated-image-complete');
        act(() => root.unmount());
        expect(vi.getTimerCount()).toBe(0);
    });
});
