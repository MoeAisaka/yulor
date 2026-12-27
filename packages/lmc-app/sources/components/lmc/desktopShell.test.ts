import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-router', () => ({ usePathname: () => '/new' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({}) }));
vi.mock('@/hooks/useLayoutWindowDimensions', () => ({ useLayoutWindowDimensions: () => ({ width: 1440, height: 800 }) }));
vi.mock('@/sync/storage', () => ({ useSettingMutable: () => [false, vi.fn()] }));
vi.mock('@/utils/responsive', () => ({ useIsTablet: () => true }));

import { DESKTOP_LOGO_LEFT, DESKTOP_LOGO_SIZE, DESKTOP_NAV_RAIL_WIDTH, resolveDesktopLeftInset, resolveDesktopShellCanvas, resolveSidebarCollapsed, useDesktopShell } from './desktopShell';

describe('desktop shell', () => {
    beforeEach(() => useDesktopShell.setState({ standaloneExpanded: false, searchRequests: 0 }));

    it('starts a standalone page on the rail whatever the chat pages use, and leaves their choice alone', () => {
        for (const zenMode of [true, false]) {
            expect(resolveSidebarCollapsed({ standalone: true, standaloneExpanded: false, zenMode })).toBe(true);
            expect(resolveSidebarCollapsed({ standalone: true, standaloneExpanded: true, zenMode })).toBe(false);
            expect(resolveSidebarCollapsed({ standalone: false, standaloneExpanded: true, zenMode })).toBe(zenMode);
        }
    });

    it('takes the rail, the sidebar or nothing off the page', () => {
        expect(DESKTOP_NAV_RAIL_WIDTH).toBe(64);
        expect(DESKTOP_LOGO_LEFT * 2 + DESKTOP_LOGO_SIZE).toBe(DESKTOP_NAV_RAIL_WIDTH);
        expect(resolveDesktopLeftInset({ desktop: true, collapsed: true, sidebarWidth: 360 })).toBe(64);
        expect(resolveDesktopLeftInset({ desktop: true, collapsed: false, sidebarWidth: 360 })).toBe(360);
        expect(resolveDesktopLeftInset({ desktop: false, collapsed: true, sidebarWidth: 360 })).toBe(0);
    });

    it('counts every search request, so asking twice focuses the field twice', () => {
        useDesktopShell.getState().requestSearch();
        useDesktopShell.getState().requestSearch();
        expect(useDesktopShell.getState().searchRequests).toBe(2);
    });

    it('stands the sidebar on the ground of the page beside it', () => {
        const at = (pathname: string | null, dark: boolean, surface = dark ? '#212121' : '#FFFFFF') => resolveDesktopShellCanvas({ pathname, dark, surface, grouped: 'grouped' });
        for (const path of ['/briefings', '/briefings/a']) expect([at(path, false), at(path, true)]).toEqual(['#FAFAFA', '#18181B']);
        for (const path of ['/resources', '/resources/a']) expect([at(path, false), at(path, true)]).toEqual(['rgb(242,242,244)', 'rgb(25,25,25)']);
        for (const path of ['/', '/new', '/session/a', '/session/a/info', '/settings', '/machine/a', '/resourcesx', null]) expect([at(path, false), at(path, true)]).toEqual(['#FFFFFF', '#212121']);
        // A surface alone, such as the terminal look's, leaves the two rooms as they are.
        expect(at('/session/a', false, '#C7EDCC')).toBe('#C7EDCC');
        expect(at('/briefings', false, '#C7EDCC')).toBe('#FAFAFA');
        for (const path of ['/artifacts', '/artifacts/new', '/saved-files/a', '/session/recent', '/session/a/files', '/friends/search']) expect(at(path, false)).toBe('grouped');
        expect(resolveDesktopShellCanvas({ pathname: '/artifacts', dark: false, surface: '#FFFFFF' })).toBe('#FFFFFF');
    });

    it('stands the two rooms on the background the user picked, and only then', () => {
        const at = (pathname: string, dark: boolean, surface: string, customBackground: boolean) => resolveDesktopShellCanvas({ pathname, dark, surface, customBackground });
        for (const path of ['/briefings', '/briefings/a', '/resources', '/resources/a', '/session/a']) {
            expect(at(path, false, '#D7E9E1', true)).toBe('#D7E9E1');
            expect(at(path, true, '#18231E', true)).toBe('#18231E');
        }
        expect([at('/briefings', false, '#FFFFFF', false), at('/resources', true, '#212121', false)]).toEqual(['#FAFAFA', 'rgb(25,25,25)']);
    });
});
