import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    sessionUpdateMetadata: vi.fn(),
    sessions: {} as Record<string, { metadata?: Record<string, unknown> }>,
}));
vi.mock('./ops', () => ({ sessionUpdateMetadata: mocks.sessionUpdateMetadata }));
vi.mock('./storage', () => ({ storage: { getState: () => ({ sessions: mocks.sessions }) } }));

import {
    boundFolderBreadcrumbs,
    boundFolderName,
    boundLanWorkspaceLabel,
    isValidBoundFolderPath,
    makeBoundLanWorkspace,
    setSessionBoundLanWorkspace,
    setSessionBoundLanWorkspaceWhenReady,
} from './boundLanWorkspace';

describe('bound personal PC folder helpers', () => {
    beforeEach(() => {
        mocks.sessionUpdateMetadata.mockReset();
        mocks.sessions = {};
    });

    it('names a folder by its last segment on POSIX and Windows', () => {
        expect(boundFolderName('/Users/me/work/app')).toBe('app');
        expect(boundFolderName('/Users/me/work/app/')).toBe('app');
        expect(boundFolderName('C:\\Users\\me\\repo')).toBe('repo');
        expect(boundFolderName('/')).toBe('/');
    });

    it('builds breadcrumbs with the absolute path of each level', () => {
        expect(boundFolderBreadcrumbs('/Users/me/app')).toEqual([
            { label: '/', path: '/' },
            { label: 'Users', path: '/Users' },
            { label: 'me', path: '/Users/me' },
            { label: 'app', path: '/Users/me/app' },
        ]);
        expect(boundFolderBreadcrumbs('C:\\Users\\me')).toEqual([
            { label: 'C:', path: 'C:\\' },
            { label: 'Users', path: 'C:\\Users' },
            { label: 'me', path: 'C:\\Users\\me' },
        ]);
        expect(boundFolderBreadcrumbs('')).toEqual([]);
    });

    it('accepts absolute paths only, without parent hops or control characters', () => {
        expect(isValidBoundFolderPath('/Users/me/app')).toBe(true);
        expect(isValidBoundFolderPath('D:\\work')).toBe(true);
        expect(isValidBoundFolderPath('~/work')).toBe(true);
        expect(isValidBoundFolderPath('work/app')).toBe(false);
        expect(isValidBoundFolderPath('/Users/me/../other')).toBe(false);
        expect(isValidBoundFolderPath('/Users/me\nrm')).toBe(false);
        expect(isValidBoundFolderPath(`/${'a'.repeat(600)}`)).toBe(false);
        expect(isValidBoundFolderPath('  ')).toBe(false);
    });

    it('builds the stored value and rejects an unsafe alias or path', () => {
        expect(makeBoundLanWorkspace('my-pc', ' /Users/me/app ', 'macos', 42))
            .toEqual({ alias: 'my-pc', path: '/Users/me/app', os: 'macos', updatedAt: 42 });
        expect(makeBoundLanWorkspace('my pc', '/Users/me/app')).toBeNull();
        expect(makeBoundLanWorkspace('my-pc', 'relative/path')).toBeNull();
        expect(boundLanWorkspaceLabel({ alias: 'my-pc', path: '/Users/me/app' })).toBe('my-pc · app');
        expect(boundLanWorkspaceLabel(null)).toBeNull();
    });

    it('sets and clears the folder without touching other metadata', async () => {
        mocks.sessionUpdateMetadata.mockResolvedValue(undefined);
        const bound = { alias: 'my-pc', path: '/Users/me/app' };
        await setSessionBoundLanWorkspace('s1', bound);
        const set = mocks.sessionUpdateMetadata.mock.calls[0][1];
        expect(set({ path: '/srv', host: 'h' })).toEqual({ path: '/srv', host: 'h', boundLanWorkspace: bound });
        await setSessionBoundLanWorkspace('s1', null);
        const clear = mocks.sessionUpdateMetadata.mock.calls[1][1];
        expect(clear({ path: '/srv', boundLanWorkspace: bound })).toEqual({ path: '/srv' });
    });

    it('waits for a new session to load before saving, and gives up at the deadline', async () => {
        vi.useFakeTimers();
        try {
            mocks.sessionUpdateMetadata.mockResolvedValue(undefined);
            const bound = { alias: 'my-pc', path: '/Users/me/app' };
            const pending = setSessionBoundLanWorkspaceWhenReady('s1', bound, 5_000);
            await vi.advanceTimersByTimeAsync(600);
            expect(mocks.sessionUpdateMetadata).not.toHaveBeenCalled();
            mocks.sessions = { s1: { metadata: { path: '/srv' } } };
            await vi.advanceTimersByTimeAsync(600);
            await expect(pending).resolves.toBe(true);
            expect(mocks.sessionUpdateMetadata).toHaveBeenCalledTimes(1);

            const never = setSessionBoundLanWorkspaceWhenReady('missing', bound, 1_000);
            await vi.advanceTimersByTimeAsync(2_000);
            await expect(never).resolves.toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });
});
