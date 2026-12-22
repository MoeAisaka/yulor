import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ os: 'web', tauri: false }));
vi.mock('react-native', () => ({ Platform: { get OS() { return mocks.os; } } }));
vi.mock('@/utils/isTauri', () => ({ isTauri: () => mocks.tauri }));

import { isNewTabGesture, NEW_SESSION_PATH, openInNewTab, sessionTabPath } from './openInNewTab';

describe('openInNewTab', () => {
    afterEach(() => { mocks.os = 'web'; mocks.tauri = false; vi.unstubAllGlobals(); });

    function stubBrowser(platform = 'MacIntel') {
        const open = vi.fn();
        vi.stubGlobal('window', { open, location: { origin: 'https://app.example' } });
        vi.stubGlobal('navigator', { platform });
        return open;
    }

    it('opens the absolute session and new-session URLs without an opener', () => {
        const open = stubBrowser();
        openInNewTab(sessionTabPath('a/b'));
        openInNewTab(NEW_SESSION_PATH);
        expect(open.mock.calls).toEqual([
            ['https://app.example/session/a%2Fb', '_blank', 'noopener,noreferrer'],
            ['https://app.example/new', '_blank', 'noopener,noreferrer'],
        ]);
    });

    it('recognizes middle and modifier clicks, leaving Mac Ctrl+click to the menu', () => {
        stubBrowser();
        expect(isNewTabGesture({ button: 1 })).toBe(true);
        expect(isNewTabGesture({ nativeEvent: { button: 0, metaKey: true } })).toBe(true);
        expect(isNewTabGesture({ button: 0, ctrlKey: true })).toBe(false);
        expect(isNewTabGesture({ button: 0 })).toBe(false);
        stubBrowser('Win32');
        expect(isNewTabGesture({ button: 0, ctrlKey: true })).toBe(true);
    });

    it('does nothing in the desktop shell or on native', () => {
        const open = stubBrowser();
        mocks.tauri = true;
        expect(isNewTabGesture({ button: 1 })).toBe(false);
        mocks.tauri = false;
        mocks.os = 'ios';
        openInNewTab(NEW_SESSION_PATH);
        expect(open).not.toHaveBeenCalled();
    });
});
