import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { settingsDefaults } from '@/sync/settings';
import { localSettingsDefaults } from '@/sync/localSettings';
import { SIDEBAR_MOTION_CSS } from '@/utils/sidebarMotion.web';
import { resolveDesktopSidebarWidth } from './lmc/sidebarMetrics';

/** As in desktopShell.ts, which needs the native modules; desktopShell.test.ts holds 48 to the rest. */
const DESKTOP_SIDEBAR_INSET = 8, DESKTOP_SIDEBAR_RADIUS = 20, DESKTOP_RAIL_CARD_WIDTH = 48;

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

    it('keeps every destination in the brand row, and only the brand row above the list', () => {
        const source = readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8');
        const header = source.slice(source.indexOf('<View style={styles.headerZone}>'), source.indexOf('testID="sidebar-list-zone"'));
        const brandRow = header.slice(header.indexOf('<View style={styles.brandRow}>'), header.indexOf('styles.navRows'));
        const ids = [...brandRow.matchAll(/testID="([^"]+)"/g)].map((match) => match[1]);
        expect(ids).toEqual(['sidebar-inbox-button', 'sidebar-automation-button', 'sidebar-briefings-button', 'sidebar-resources-button', 'sidebar-toggle-button']);
        expect(brandRow).toMatch(/\{canViewBriefings \? \(\s*<BrandAction\s*testID="sidebar-briefings-button"/);
        expect(brandRow).toMatch(/\{resourceHub \? \(\s*<BrandAction\s*testID="sidebar-resources-button"/);
        expect(header).not.toContain('SessionSearchRow');
        // The only rows left are the two the native app cannot reach from an account menu.
        expect(header).toMatch(/Platform\.OS !== 'web' \? \(\s*<View style=\{styles\.navRows\}>/);
        expect([...header.matchAll(/<SidebarNavRow testID="([^"]+)"/g)].map((match) => match[1])).toEqual(['sidebar-reflect-button', 'sidebar-wiki-button']);
    });

    it('has new session and search between the list and the account, as the phone drawer does', () => {
        const source = readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8');
        const order = ['testID="sidebar-list-zone"', '<PinnedMiniAppsShelf />', '<DingtalkLinkPrompt', 'testID="sidebar-action-zone"', '<SessionSearchRow query={query} onQueryChange={setQuery} focusRequest={searchRequests} />', 'testID="sidebar-account-zone"'].map((part) => source.indexOf(part));
        expect(order).not.toContain(-1);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(source.match(/<SessionSearchRow/g)).toHaveLength(1);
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

    it('fades what leaves before what comes, and slides the card into the rail without scaling it', () => {
        expect(SIDEBAR_MOTION_CSS).toMatch(/="collapsed"\] \[data-lmc-sidebar-content\]\{opacity:0;transition-duration:calc\([^}]*\* \.2\);transition-delay:0s\}/);
        expect(SIDEBAR_MOTION_CSS).toMatch(/\[data-lmc-rail-fade\]\{transition:opacity [^}]*\* \.7\) ease calc\([^}]*\* \.3\)\}/);
        expect(SIDEBAR_MOTION_CSS).not.toMatch(/scaleX|scale3d|transform-origin/);
        const card = SIDEBAR_MOTION_CSS.split('\n').filter((line) => /\[data-lmc-sidebar-surface\]\{/.test(line));
        expect([...card.join().matchAll(/transform:([^;}]+)/g)].map((match) => match[1])).toEqual(['translate3d(calc(var(--lmc-rail-card-width,100%) - 100%),0,0)', 'none!important']);
    });

    it('never pulls the card in behind its own left edge when the window is resized on the way', () => {
        // The end of the slide comes from the card's own width, so a new width starts no new slide from where the old one was.
        const navigator = readFileSync(resolve(sourcesDir, 'components/SidebarNavigator.tsx'), 'utf8');
        expect(navigator).toContain("'--lmc-rail-card-width': `${DESKTOP_RAIL_CARD_WIDTH}px`");
        expect(navigator.match(/'--lmc-[a-z-]+'/g)).toEqual(["'--lmc-rail-card-width'"]);
        const [, offset] = SIDEBAR_MOTION_CSS.match(/="collapsed"\] \[data-lmc-sidebar-surface\]\{transform:translate3d\(calc\(([^;]*)\),0,0\)/)!;
        const shift = (width: number) => { const [to, from] = offset.replace(/var\([^)]*\)/, `${DESKTOP_RAIL_CARD_WIDTH}px`).split(' - ').map((part) => part.endsWith('%') ? width * parseFloat(part) / 100 : parseFloat(part)); return to - from; };
        for (const width of [1100, 910].map((page) => resolveDesktopSidebarWidth(page, 440) - DESKTOP_SIDEBAR_INSET * 2)) {
            expect(width + shift(width)).toBe(DESKTOP_RAIL_CARD_WIDTH);
            // Whatever part of the way is done when this becomes the width, the right corners are clear of the edge's window.
            for (let done = 0; done <= 1; done += .05) expect(width + shift(width) * done - DESKTOP_SIDEBAR_RADIUS).toBeGreaterThan(DESKTOP_SIDEBAR_RADIUS);
        }
    });

    it('swaps the two cards whole: where they lie over each other, or between the words and the icons when motion is gentle', () => {
        const rule = (selector: string) => SIDEBAR_MOTION_CSS.split('\n').find((line) => line.startsWith(`${selector}{`));
        // On the very tick that hides the open card, so their shadows never add up.
        expect(rule('[data-lmc-rail-card]')).toBe('[data-lmc-rail-card]{transition:visibility 0s linear var(--lmc-sidebar-duration,275ms)}');
        expect(rule('[data-lmc-sidebar-panel="collapsed"]')).toBe('[data-lmc-sidebar-panel="collapsed"]{visibility:hidden;transition-delay:var(--lmc-sidebar-duration,275ms)}');
        expect(rule('[data-lmc-nav-rail="closed"] [data-lmc-rail-card]')).toBe('[data-lmc-nav-rail="closed"] [data-lmc-rail-card]{visibility:hidden;transition-delay:0s}');
        const gentle = 'html[data-lmc-motion="gentle"] ';
        expect(rule(`${gentle}[data-lmc-sidebar-surface]`)).toBe(`${gentle}[data-lmc-sidebar-surface]{transform:none!important}`);
        // One clock for both, in both directions, and neither card is ever seen through.
        expect(rule(`${gentle}:is([data-lmc-sidebar-face],[data-lmc-rail-card])`)).toBe(`${gentle}:is([data-lmc-sidebar-face],[data-lmc-rail-card]){transition:visibility 0s linear calc(var(--lmc-sidebar-duration,275ms) * .3)}`);
        expect(rule(`${gentle}[data-lmc-sidebar-panel="collapsed"] [data-lmc-sidebar-face]`)).toBe(`${gentle}[data-lmc-sidebar-panel="collapsed"] [data-lmc-sidebar-face]{visibility:hidden}`);
        for (const line of SIDEBAR_MOTION_CSS.split('\n').filter((text) => /data-lmc-(sidebar-face|sidebar-surface|rail-card)\b/.test(text))) expect(line).not.toContain('opacity');
        // The one clock follows the person's setting; only full motion takes longer than what moves in place.
        expect(rule(':root')).toBe(':root{--lmc-sidebar-duration:calc(var(--lmc-motion-duration,220ms) * 1.25)}');
        expect(rule('html:is([data-lmc-motion="gentle"],[data-lmc-motion="off"])')).toContain('{--lmc-sidebar-duration:var(--lmc-motion-duration,140ms)}');
        // Off is 0ms on it; the system's reduced motion takes the delays away as well.
        for (const line of SIDEBAR_MOTION_CSS.split('\n').filter((text) => /^\[data-lmc-(sidebar-surface|rail-card)/.test(text))) expect(line).toContain('--lmc-sidebar-duration');
        expect(SIDEBAR_MOTION_CSS).toMatch(/prefers-reduced-motion:reduce\)\{[^}]*transition-duration:0ms!important\}[^}]*\[data-lmc-sidebar-panel\] \*[^}]*\[data-lmc-nav-rail\] \*\{transition-delay:0s!important\}/);
    });

    it('opens the search field by sliding it, so its round ends keep their shape', () => {
        const source = readFileSync(resolve(sourcesDir, 'components/lmc/DeviceEngineSessionList.tsx'), 'utf8');
        expect(source).not.toContain('scaleX');
        expect(source).toContain("transform: presence.shown || motion !== 'full' ? 'none' : 'translate3d(16px, 0, 0)'");
    });

    it('is one card with zones in it, and the rail wears the same card', () => {
        const sidebar = readFileSync(resolve(sourcesDir, 'components/lmc/SidebarCardFace.tsx'), 'utf8');
        expect(readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8').match(/<SidebarCardFace \/>/g)).toHaveLength(1);
        const shelf = readFileSync(resolve(sourcesDir, 'components/lmc/PinnedMiniAppsShelf.tsx'), 'utf8');
        const rail = readFileSync(resolve(sourcesDir, 'components/lmc/DesktopNavRail.tsx'), 'utf8');
        for (const source of [sidebar, rail]) {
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
