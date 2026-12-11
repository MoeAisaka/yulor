import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    state: {
        sessions: {} as Record<string, { shared?: boolean }>,
        sessionMessages: {} as Record<string, { messages: any[] }>,
    },
    openSavedFile: vi.fn(),
}));

vi.mock('@/sync/storage', () => ({
    storage: { getState: () => mocks.state },
}));

vi.mock('@/components/SavedFileDialog', () => ({
    openSavedFile: mocks.openSavedFile,
}));

import { findPublishedAssetId, openSharedPublishedFile } from './openSharedPublishedFile';

const ASSET_A = '11111111-2222-4333-8444-555555555555';
const ASSET_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

describe('openSharedPublishedFile', () => {
    beforeEach(() => {
        mocks.openSavedFile.mockReset();
        mocks.state.sessions = {
            own: { shared: false },
            shared: { shared: true },
        };
        mocks.state.sessionMessages = {
            own: {
                messages: [
                    { kind: 'tool-call', children: [], tool: { name: 'file', input: { name: 'relebook-flagship-preview.html', assetId: ASSET_A } } },
                ],
            },
            shared: {
                messages: [
                    { kind: 'tool-call', children: [], tool: { name: 'file', input: { name: 'relebook-flagship-preview.html', assetId: ASSET_A } } },
                ],
            },
        };
    });

    it('opens the published saved file for the session owner when clicking a bare filename in prose', () => {
        expect(openSharedPublishedFile('own', 'relebook-flagship-preview.html')).toBe(true);
        expect(mocks.openSavedFile).toHaveBeenCalledWith(ASSET_A);
    });

    it('does not hijack explicit relative/absolute paths for the session owner', () => {
        expect(openSharedPublishedFile('own', 'relebook-v3-flagship/relebook-flagship-preview.html')).toBe(false);
        expect(mocks.openSavedFile).not.toHaveBeenCalled();
        // findPublishedAssetId still locates it for ENOENT fallback
        expect(findPublishedAssetId('own', 'relebook-v3-flagship/relebook-flagship-preview.html')).toBe(ASSET_A);
    });

    it('opens the published saved file for shared viewers even with directory prefixes', () => {
        expect(openSharedPublishedFile('shared', 'relebook-v3-flagship/relebook-flagship-preview.html')).toBe(true);
        expect(mocks.openSavedFile).toHaveBeenCalledWith(ASSET_A);
    });

    it('returns false when multiple distinct snapshots share the same basename', () => {
        mocks.state.sessionMessages.own.messages.push({
            kind: 'tool-call',
            children: [],
            tool: { name: 'file', input: { name: 'relebook-flagship-preview.html', assetId: ASSET_B } },
        });
        expect(openSharedPublishedFile('own', 'relebook-flagship-preview.html')).toBe(false);
        expect(mocks.openSavedFile).not.toHaveBeenCalled();
    });
});
