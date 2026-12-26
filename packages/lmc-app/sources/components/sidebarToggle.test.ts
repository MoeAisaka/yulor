import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { settingsDefaults } from '@/sync/settings';
import { localSettingsDefaults } from '@/sync/localSettings';
import { SIDEBAR_MOTION_CSS } from '@/utils/sidebarMotion.web';

const sourcesDir = resolve(__dirname, '..');

describe('desktop sidebar toggle & focus mode contract', () => {
    it('keeps the desktop sidebar expanded by default', () => {
        expect(settingsDefaults.zenMode).toBe(false);
        expect(localSettingsDefaults.zenMode).toBe(false);
    });

    it('has one toggle in the open sidebar and one on the rail that replaces it', () => {
        const sidebarViewSrc = readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8');
        const navigatorSrc = readFileSync(resolve(sourcesDir, 'components/SidebarNavigator.tsx'), 'utf8');
        const railSrc = readFileSync(resolve(sourcesDir, 'components/lmc/DesktopNavRail.tsx'), 'utf8');

        for (const source of [sidebarViewSrc, railSrc]) {
            expect(source.match(/testID="sidebar-toggle-button"/g)).toHaveLength(1);
            expect(source).toContain('name="panel-left"');
        }
        expect(sidebarViewSrc).toContain('setCollapsed(true)');
        expect(railSrc).toContain('setCollapsed(false)');
        expect(navigatorSrc).not.toContain('testID="sidebar-toggle-button"');
        expect(navigatorSrc).toContain("lmcSidebarPanel: collapsed ? 'collapsed' : 'open'");
        expect(navigatorSrc).toContain('marginLeft: showSidebar ? 0 : DESKTOP_NAV_RAIL_WIDTH - fullDrawerWidth');
        expect(navigatorSrc).toContain("transitionProperty: 'margin-left, opacity, visibility'");
        expect(navigatorSrc).toContain('useInert(ref, collapsed)');
        expect(navigatorSrc).toContain("lmcSidebarShell: 'true'");
        expect(navigatorSrc).toContain('left: DESKTOP_NAV_RAIL_WIDTH');
    });

    it('keeps every destination in the brand row, so the list below starts right after the search field', () => {
        const source = readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8');
        const brandRow = source.slice(source.indexOf('<View style={styles.brandRow}>'), source.indexOf('<SessionSearchRow'));
        const ids = [...brandRow.matchAll(/testID="([^"]+)"/g)].map((match) => match[1]);
        expect(ids).toEqual(['sidebar-inbox-button', 'sidebar-automation-button', 'sidebar-briefings-button', 'sidebar-resources-button', 'sidebar-toggle-button']);
        expect(brandRow).toMatch(/\{canViewBriefings \? \(\s*<BrandAction\s*testID="sidebar-briefings-button"/);
        expect(brandRow).toMatch(/\{resourceHub \? \(\s*<BrandAction\s*testID="sidebar-resources-button"/);
        const rest = source.slice(source.indexOf('<SessionSearchRow'));
        // The only rows left are the two the native app cannot reach from an account menu.
        expect(rest).toMatch(/Platform\.OS !== 'web' \? \(\s*<View style=\{styles\.navRows\}>/);
        expect([...rest.matchAll(/<SidebarNavRow testID="([^"]+)"/g)].map((match) => match[1])).toEqual(['sidebar-reflect-button', 'sidebar-wiki-button']);
    });

    it('puts the logo on one spot in both states, and never slides the rail', () => {
        const sidebar = readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8');
        const navigator = readFileSync(resolve(sourcesDir, 'components/SidebarNavigator.tsx'), 'utf8');
        const rail = readFileSync(resolve(sourcesDir, 'components/lmc/DesktopNavRail.tsx'), 'utf8');
        expect(sidebar).toContain('paddingLeft: DESKTOP_LOGO_LEFT - CONTAINER_PADDING - CARD_BORDER - CARD_PADDING_LEFT');
        expect(sidebar).toContain('topInset + DESKTOP_LOGO_TOP -');
        expect(navigator).toContain('DESKTOP_LOGO_TOP - RAIL_LOGO_OFFSET');
        expect(rail).not.toContain('borderRightWidth');
        for (const rule of SIDEBAR_MOTION_CSS.match(/\[data-lmc-nav-rail[^\]]*\]\{[^}]*\}/g)!) expect(rule).not.toContain('transform');
        expect(SIDEBAR_MOTION_CSS).toContain('[data-lmc-sidebar-panel="collapsed"] [data-lmc-brand-logo]{visibility:hidden');
    });

    it('gives the phone drawer to phones only', () => {
        const source = readFileSync(resolve(sourcesDir, 'components/SidebarNavigator.tsx'), 'utf8');
        expect(source).toContain('{workspaceReady && !isDesktopLayout && !isStandalonePreview && <FloatingSessionDrawer />}');
        expect(source.match(/<FloatingSessionDrawer/g)).toHaveLength(1);
    });

    it('scopes focus mode strictly to collapsing the desktop left sidebar without hiding composer controls or right split panes', () => {
        const agentInputSrc = readFileSync(resolve(sourcesDir, 'components/AgentInput.tsx'), 'utf8');
        const sessionViewSrc = readFileSync(resolve(sourcesDir, '-session/SessionView.tsx'), 'utf8');
        const shortcutsSrc = readFileSync(resolve(sourcesDir, 'hooks/useBrowserNavigationShortcuts.ts'), 'utf8');

        expect(agentInputSrc).not.toContain('!props.zenMode');
        expect(agentInputSrc).not.toContain('props.zenMode &&');
        expect(sessionViewSrc).not.toContain('zenMode={zenMode}');
        expect(sessionViewSrc).not.toMatch(/const showRightSplitPane =[^;]*&& !zenMode/);
        expect(sessionViewSrc).not.toMatch(/const showSidebar =[^;]*&& !zenMode/);
        expect(shortcutsSrc).not.toContain('exitZenMode');
    });
});
