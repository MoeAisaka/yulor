import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const platform = vi.hoisted(() => ({ OS: 'web' }));
vi.mock('react-native', () => ({ Platform: platform, View: 'View' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));

import { ShimmerBand } from './ShimmerBand';

const render = () => {
    let tree: any;
    act(() => { tree = create(React.createElement(ShimmerBand, { kind: 'title', text: 'Working', style: { fontSize: 13 }, color: '#111111' })); });
    return tree;
};

describe('ShimmerBand', () => {
    it('lays a clipped, hidden copy over the line without adding its text twice', () => {
        platform.OS = 'web';
        const tree = render();
        const [clip, band] = tree.root.findAll((n: any) => n.type === 'View');
        expect(clip.props['aria-hidden']).toBe(true);
        expect(clip.props.dataSet).toEqual({ lmcShimmer: 'true' });
        expect(band.props.dataSet).toEqual({ lmcShimmerBand: 'title' });
        const copy = tree.root.findByType('Text');
        // Search, selection and screen readers must find the line once, so the copy has no text node.
        expect(copy.props.children).toBeUndefined();
        expect(copy.props.dataSet).toEqual({ lmcShimmerCopy: 'Working' });
        expect(Object.assign({}, ...copy.props.style)).toEqual({ fontSize: 13, width: '100%', color: '#111111' });
        act(() => tree.unmount());
    });

    it('draws nothing on native, which has its own masked gradient', () => {
        platform.OS = 'ios';
        expect(render().toJSON()).toBeNull();
    });
});
