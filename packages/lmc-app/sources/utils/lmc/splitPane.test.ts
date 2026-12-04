import { describe, expect, it, vi } from 'vitest';
vi.mock('@/sync/storage', () => ({
    storage: {
        getState: () => ({
            applyLocalSettings: () => {},
        }),
    },
}));
import { resolveVisibleSplitSessionId } from './splitPane';
import { buildStandaloneHtmlDocument, sanitizeHtmlFilename } from './artifactExport';

describe('splitPane & artifactExport helpers', () => {
    it('resolves visible split session id while excluding primary, missing, and locked sessions', () => {
        const available = new Set(['s1', 's2', 's3']);
        const locked = new Set(['s3']);
        expect(resolveVisibleSplitSessionId('s1', 's2', available, locked)).toBe('s2');
        expect(resolveVisibleSplitSessionId('s1', 's1', available, locked)).toBeNull();
        expect(resolveVisibleSplitSessionId('s1', 's3', available, locked)).toBeNull();
        expect(resolveVisibleSplitSessionId('s1', 'missing', available, locked)).toBeNull();
        expect(resolveVisibleSplitSessionId('s1', null, available, locked)).toBeNull();
    });

    it('wraps HTML fragments as standalone documents and preserves full documents', () => {
        const wrapped = buildStandaloneHtmlDocument('Chart <v1>', '<div>Hello</div>');
        expect(wrapped).toContain('<!doctype html>');
        expect(wrapped).toContain('<title>Chart v1</title>');
        expect(wrapped).toContain('<div>Hello</div>');

        const full = '<!DOCTYPE html><html><body>OK</body></html>';
        expect(buildStandaloneHtmlDocument('Full', full)).toBe(full);
        expect(sanitizeHtmlFilename('Q4 绩效/报表: v1?')).toBe('Q4-绩效-报表-v1.html');
    });
});
