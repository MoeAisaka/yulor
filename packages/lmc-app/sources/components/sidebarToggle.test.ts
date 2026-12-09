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

    it('renders a persistent sidebar toggle button in both expanded SidebarView and collapsed PersistentHeader', () => {
        const sidebarViewSrc = readFileSync(resolve(sourcesDir, 'components/SidebarView.tsx'), 'utf8');
        const navigatorSrc = readFileSync(resolve(sourcesDir, 'components/SidebarNavigator.tsx'), 'utf8');

        expect(sidebarViewSrc).toContain('testID="sidebar-toggle-button"');
        expect(sidebarViewSrc).toContain("t('lmc.common.collapseList')");
        expect(sidebarViewSrc).toContain("name=\"panel-left\"");
        expect(sidebarViewSrc).toContain('setZenMode(true)');

        expect(navigatorSrc).toContain('testID="sidebar-toggle-button"');
        expect(navigatorSrc).toContain("t('lmc.common.expandList')");
        expect(navigatorSrc).toContain("name=\"panel-left\"");
        expect(navigatorSrc).toContain('setZenMode(false)');
        expect(navigatorSrc).not.toContain('const leftSidebarCollapsed = false');
        expect(navigatorSrc).toContain("lmcSidebarPanel: zenMode ? 'collapsed' : 'open'");
        expect(navigatorSrc).toContain("marginLeft: showSidebar ? 0 : -fullDrawerWidth");
        expect(navigatorSrc).toContain("transitionProperty: 'margin-left, opacity'");
        expect(navigatorSrc).toContain("lmcSidebarShell: 'true'");
        expect(navigatorSrc).toContain("lmcSidebarToggle: 'true'");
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
