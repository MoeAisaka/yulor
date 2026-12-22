import { beforeEach, describe, expect, it, vi } from 'vitest';

const dialog = vi.hoisted(() => ({ opened: [] as string[] }));
vi.mock('./SessionPreviewDialog', () => ({ openSessionFileDialog: (_id: string, path: string) => { dialog.opened.push(path); return true; } }));

import { openSessionArtifact, useToolOverlay } from './toolOverlayStore';

describe('openSessionArtifact', () => {
    beforeEach(() => {
        dialog.opened = [];
        useToolOverlay.getState().setStageOpener(null);
        useToolOverlay.getState().setFileOpener(null);
    });

    it('uses the side stage of its own session when there is one', () => {
        const staged: string[] = [];
        useToolOverlay.getState().setStageOpener((path) => staged.push(path), 's1');
        expect(openSessionArtifact('a.svg', 's1')).toBe(true);
        expect(staged).toEqual(['a.svg']);
        expect(openSessionArtifact('b.svg', 's2')).toBe(true);
        expect(staged).toEqual(['a.svg']);
        expect(dialog.opened).toEqual(['b.svg']);
    });

    it('falls back to the file overlay on narrow screens', () => {
        openSessionArtifact('a.svg', 's1');
        expect(dialog.opened).toEqual(['a.svg']);
    });
});
