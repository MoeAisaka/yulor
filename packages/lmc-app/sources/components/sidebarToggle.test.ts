import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { settingsDefaults } from '@/sync/settings';
import { localSettingsDefaults } from '@/sync/localSettings';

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

    it('keeps the open sidebar to one header button, and the message box right above the account', () => {
        const source = readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8');
        const brandRow = source.slice(source.indexOf('<View style={styles.brandRow}>'), source.indexOf('<SessionSearchRow'));
        expect(brandRow.match(/<Pressable/g)).toHaveLength(1);
        expect(source).toMatch(/testID="sidebar-inbox-button"[^\n]*\n(?:[^\n]*\n){1,8}?\s*\/><\/View>\s*<View[^\n]*accountCardRef/);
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
