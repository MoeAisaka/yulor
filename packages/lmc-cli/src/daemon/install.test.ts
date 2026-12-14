import { describe, expect, it } from 'vitest';
import { buildLinuxSystemdUnit, buildMacLaunchAgentPlist, MAC_AGENT_LABEL } from './install';

describe('cross-platform user-level daemon auto-start builders', () => {
    const entry = {
        nodePath: '/opt/homebrew/bin/node',
        entryScript: '/Users/dev/.yulor/cli/current/bin/yulor.mjs',
        args: ['daemon', 'start-sync'],
    };

    it('generates valid macOS LaunchAgent plist with XML escaping and KeepAlive', () => {
        const plist = buildMacLaunchAgentPlist({
            entry,
            homeDir: '/Users/dev',
            logsDir: '/Users/dev/.lmc/agent/logs',
            pathEnv: '/Users/dev/.local/bin:/opt/homebrew/bin:/usr/bin',
        });

        expect(plist).toContain(`<string>${MAC_AGENT_LABEL}</string>`);
        expect(plist).toContain('<string>/opt/homebrew/bin/node</string>');
        expect(plist).toContain('<string>/Users/dev/.yulor/cli/current/bin/yulor.mjs</string>');
        expect(plist).toContain('<string>start-sync</string>');
        expect(plist).toContain('<key>RunAtLoad</key>');
        expect(plist).toContain('<key>KeepAlive</key>');
    });

    it('generates valid Linux systemd --user service unit', () => {
        const unit = buildLinuxSystemdUnit({
            entry: {
                nodePath: '/usr/bin/node',
                entryScript: '/home/dev/my folder/bin/yulor.mjs',
                args: ['daemon', 'start-sync'],
            },
            homeDir: '/home/dev',
            pathEnv: '/home/dev/.local/bin:/usr/bin:/bin',
        });

        expect(unit).toContain('[Unit]');
        expect(unit).toContain('KillMode=process');
        expect(unit).toContain('ExecStart=/usr/bin/node "/home/dev/my folder/bin/yulor.mjs" daemon start-sync');
        expect(unit).toContain('Restart=always');
        expect(unit).toContain('WantedBy=default.target');
    });
});
