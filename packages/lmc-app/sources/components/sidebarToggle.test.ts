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

    it('keeps one logo on one spot in both states, and never slides the rail', () => {
        const sidebar = readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8');
        const navigator = readFileSync(resolve(sourcesDir, 'components/SidebarNavigator.tsx'), 'utf8');
        const rail = readFileSync(resolve(sourcesDir, 'components/lmc/DesktopNavRail.tsx'), 'utf8');
        expect(sidebar).toContain('paddingLeft: DESKTOP_LOGO_LEFT - CONTAINER_PADDING - CARD_BORDER - CARD_PADDING_LEFT');
        expect(sidebar).toContain('topInset + DESKTOP_LOGO_TOP -');
        expect(navigator).toContain('DESKTOP_LOGO_TOP - RAIL_LOGO_OFFSET');
        expect(rail).not.toContain('borderRightWidth');
        for (const rule of SIDEBAR_MOTION_CSS.match(/\[data-lmc-nav-rail[^\]]*\]\{[^}]*\}/g)!) expect(rule).not.toContain('transform');
        // On the web the sidebar and the rail only leave room for it, so there is no second logo to swap in.
        expect(navigator.match(/<DesktopBrandLogo /g)).toHaveLength(1);
        expect(sidebar).toMatch(/Platform\.OS === 'web' \? null : <YulorLogoEasterEgg/);
        expect(rail).toContain("Platform.OS === 'web' ? null : <RailLogo />");
        expect(navigator).toContain('top={shellTop + DESKTOP_LOGO_TOP} />');
        expect(SIDEBAR_MOTION_CSS).not.toMatch(/brand-logo|rail-logo/);
        for (const rule of SIDEBAR_MOTION_CSS.match(/[^}]*\[data-lmc-desktop-logo[^{]*\{[^}]*\}/g)!) expect(rule).not.toMatch(/visibility|delay|[ ,:]top /);
    });

    it('lets the panel icon replace the logo only while the rail is on screen', () => {
        const givesWay = SIDEBAR_MOTION_CSS.split('\n').filter((line) => line.includes('[data-lmc-desktop-logo="rail"]'));
        expect(givesWay).toHaveLength(2);
        for (const line of givesWay) expect(line).toMatch(/\[data-lmc-nav-rail="open"\]:has\([^{]*~ \[data-lmc-desktop-logo="rail"\]\{opacity:0;transform:scale\(\.8\)\}/);
        for (const rule of SIDEBAR_MOTION_CSS.match(/[^{}]*\[data-lmc-rail-toggle-icon\]\{opacity:1[^}]*\}/g)!) expect(rule).toContain('[data-lmc-nav-rail="open"]');
    });

    it('lays the page out once and moves only layers', () => {
        const navigator = readFileSync(resolve(sourcesDir, 'components/SidebarNavigator.tsx'), 'utf8');
        expect(navigator).not.toMatch(/marginLeft|transitionProperty|willChange/);
        expect(navigator).toContain('width: drawerWidth, flexShrink: 0');
        const moved = [...SIDEBAR_MOTION_CSS.matchAll(/transition:([^;}]+)/g)].flatMap(([, value]) =>
            value.replace(/\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '').split(',').map((part) => part.trim().split(/\s+/)[0]));
        expect(new Set(moved)).toEqual(new Set(['opacity', 'transform', 'visibility', 'background-color', 'none!important']));
    });

    it('fades what leaves before what comes, and narrows the card into the rail', () => {
        expect(SIDEBAR_MOTION_CSS).toMatch(/="collapsed"\] \[data-lmc-sidebar-content\]\{opacity:0;transition-duration:calc\([^}]*\* \.2\);transition-delay:0s\}/);
        expect(SIDEBAR_MOTION_CSS).toMatch(/\[data-lmc-rail-fade\]\{transition:opacity [^}]*\* \.7\) ease calc\([^}]*\* \.3\)\}/);
        expect(SIDEBAR_MOTION_CSS).toContain('transform:scaleX(var(--lmc-rail-card-scale,.2))');
        expect(SIDEBAR_MOTION_CSS).toContain('html[data-lmc-motion="gentle"] [data-lmc-sidebar-surface]{transform:none!important}');
    });

    it('is one card with zones in it, and the rail wears the same card', () => {
        const sidebar = readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8');
        const shelf = readFileSync(resolve(sourcesDir, 'components/lmc/PinnedMiniAppsShelf.tsx'), 'utf8');
        const rail = readFileSync(resolve(sourcesDir, 'components/lmc/DesktopNavRail.tsx'), 'utf8');
        for (const source of [sidebar, rail]) {
            expect(source.match(/lmcSurface: 'panel'/g)).toHaveLength(1);
            expect(source.match(/lmcSurfaceBorder\(theme\)/g)).toHaveLength(1);
            expect(source.match(/lmcElevation\(theme, 2\)/g)).toHaveLength(1);
            expect(source).toContain('borderRadius: DESKTOP_SIDEBAR_RADIUS');
        }
        expect(shelf).not.toMatch(/lmcSurface|lmcElevation|borderRadius: 12, backgroundColor/);
    });

    it('stands on the page\'s own ground with no line between them', () => {
        const navigator = readFileSync(resolve(sourcesDir, 'components/SidebarNavigator.tsx'), 'utf8');
        const rail = readFileSync(resolve(sourcesDir, 'components/lmc/DesktopNavRail.tsx'), 'utf8');
        expect(navigator).toContain('const pageCanvas = useDesktopShellCanvas();');
        expect(navigator).toContain('canvasBg ?? pageCanvas');
        expect(navigator).toContain('backgroundColor: canvas }}');
        expect(navigator).toContain('borderRightWidth: 0');
        expect(navigator).not.toMatch(/borderRightColor|groupped/);
        // The card gets its full width, whatever the drawer's is.
        expect(navigator).toContain('style={[{ flex: 1, width }');
        expect(rail).toContain('backgroundColor: canvas');
        expect(rail).not.toMatch(/hairline|borderRight|divider|groupped/);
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
