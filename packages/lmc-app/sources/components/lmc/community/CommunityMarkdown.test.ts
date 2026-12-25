import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@/components/markdown/MarkdownView', () => ({
    MarkdownView: 'MarkdownView',
}));

import { CommunityMarkdown } from './CommunityMarkdown';

describe('CommunityMarkdown', () => {
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('passes all five read-only safety flags disabled to MarkdownView', () => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(CommunityMarkdown, { markdown: '### Title\nBody', testID: 'cm-body' }));
        });
        const mv = tree.root.findByType('MarkdownView');
        expect(mv.props).toMatchObject({
            markdown: '### Title\nBody',
            presentation: 'prose',
            inferOptions: false,
            allowInteractive: false,
            allowRecommendations: false,
            allowHtmlImg: false,
            allowTones: false,
        });
        act(() => tree.unmount());

        act(() => {
            tree = create(React.createElement(CommunityMarkdown, { markdown: 'Comment', compact: true }));
        });
        expect(tree.root.findByType('MarkdownView').props.presentation).toBe('plain');
        act(() => tree.unmount());
    });

    it('returns null for blank markdown', () => {
        let tree: any;
        act(() => { tree = create(React.createElement(CommunityMarkdown, { markdown: '   \n ' })); });
        expect(tree.toJSON()).toBeNull();
        act(() => tree.unmount());
    });
});
