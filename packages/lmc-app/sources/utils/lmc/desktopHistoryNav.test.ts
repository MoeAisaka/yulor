import { describe, expect, it } from 'vitest';
import { isDesktopMainWorkspacePath, shouldShowDesktopHistoryNav } from './desktopHistoryNav';

describe('desktopHistoryNav', () => {
    it('identifies top-level desktop workspaces where floating < > is redundant on regular Web', () => {
        for (const path of [
            '/',
            '/new',
            '/session/s123',
            '/session/s123?tab=files',
            '/resources',
            '/resources/r42',
            '/briefings',
            '/briefings/issue-52',
            '/usage',
            '/marketplace?tab=community',
            '/settings?section=appearance',
            '/leaderboard',
            '/community',
            '/memory?tab=tokens',
            '/inbox',
        ]) {
            expect(isDesktopMainWorkspacePath(path), path).toBe(true);
            expect(shouldShowDesktopHistoryNav({
                inTauri: false,
                pathname: path,
                overlayCanBack: false,
                overlayCanForward: false,
            }), path).toBe(false);
        }
    });

    it('keeps floating < > on deep detail sub-routes without their own desktop back button', () => {
        for (const path of [
            '/session/recent',
            '/session/s123/files',
            '/session/s123/info',
            '/session/s123/changes',
            '/session/s123/file',
            '/session/s123/message/m9',
            '/machine/m1',
            '/settings/devices',
            '/artifacts/a1',
            '/saved-files/f1',
        ]) {
            expect(isDesktopMainWorkspacePath(path), path).toBe(false);
            expect(shouldShowDesktopHistoryNav({
                inTauri: false,
                pathname: path,
                overlayCanBack: false,
                overlayCanForward: false,
            }), path).toBe(true);
        }
    });

    it('always shows on Tauri desktop shell (except Reading Room) and when an overlay stack is active', () => {
        expect(shouldShowDesktopHistoryNav({
            inTauri: true,
            pathname: '/resources',
            overlayCanBack: false,
            overlayCanForward: false,
        })).toBe(true);
        expect(shouldShowDesktopHistoryNav({
            inTauri: true,
            pathname: '/briefings',
            overlayCanBack: false,
            overlayCanForward: false,
        })).toBe(false);
        expect(shouldShowDesktopHistoryNav({
            inTauri: false,
            pathname: '/session/s123',
            overlayCanBack: true,
            overlayCanForward: false,
        })).toBe(true);
        expect(shouldShowDesktopHistoryNav({
            inTauri: false,
            pathname: '/resources',
            overlayCanBack: false,
            overlayCanForward: true,
        })).toBe(true);
    });
});
