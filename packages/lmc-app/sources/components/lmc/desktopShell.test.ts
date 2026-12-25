import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-router', () => ({ usePathname: () => '/new' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({}) }));
vi.mock('@/hooks/useLayoutWindowDimensions', () => ({ useLayoutWindowDimensions: () => ({ width: 1440, height: 800 }) }));
vi.mock('@/sync/storage', () => ({ useSettingMutable: () => [false, vi.fn()] }));
vi.mock('@/utils/responsive', () => ({ useIsTablet: () => true }));
vi.mock('@/utils/lmc/briefingsViewModel', () => ({ isBriefingsPath: () => false }));

import { DESKTOP_LOGO_LEFT, DESKTOP_LOGO_SIZE, DESKTOP_NAV_RAIL_WIDTH, resolveDesktopLeftInset, resolveSidebarCollapsed, useDesktopShell } from './desktopShell';

describe('desktop shell', () => {
    beforeEach(() => useDesktopShell.setState({ loungeExpanded: false, searchRequests: 0 }));

    it('starts the reading room on the rail whatever the chat pages use, and leaves their choice alone', () => {
        for (const zenMode of [true, false]) {
            expect(resolveSidebarCollapsed({ inLounge: true, loungeExpanded: false, zenMode })).toBe(true);
            expect(resolveSidebarCollapsed({ inLounge: true, loungeExpanded: true, zenMode })).toBe(false);
            expect(resolveSidebarCollapsed({ inLounge: false, loungeExpanded: true, zenMode })).toBe(zenMode);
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
});
