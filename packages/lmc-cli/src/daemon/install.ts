import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import chalk from 'chalk';
import { configuration } from '@/configuration';
import { projectPath } from '@/projectPath';

export const MAC_AGENT_LABEL = 'com.yulor.agent';
export const LINUX_SERVICE_NAME = 'yulor-agent.service';
export const WINDOWS_TASK_NAME = 'YulorAgentDaemon';

export interface DaemonEntryCommand {
    nodePath: string;
    entryScript: string;
    args: string[];
}

export function resolveDaemonEntryCommand(): DaemonEntryCommand {
    const nodePath = process.execPath;
    const binMjs = join(projectPath(), 'bin', 'yulor.mjs');
    const distMjs = join(projectPath(), 'dist', 'index.mjs');
    const entryScript = existsSync(binMjs)
        ? binMjs
        : existsSync(distMjs)
            ? distMjs
            : resolve(process.argv[1] || binMjs);
    return {
        nodePath,
        entryScript,
        args: ['daemon', 'start-sync'],
    };
}

function escapeXml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

export function buildMacLaunchAgentPlist(opts: {
    label?: string;
    entry: DaemonEntryCommand;
    homeDir: string;
    logsDir: string;
    pathEnv: string;
}): string {
    const label = opts.label ?? MAC_AGENT_LABEL;
    const programArgs = [opts.entry.nodePath, opts.entry.entryScript, ...opts.entry.args]
        .map((a) => `        <string>${escapeXml(a)}</string>`)
        .join('\n');
    const outLog = join(opts.logsDir, 'launchd-daemon.out.log');
    const errLog = join(opts.logsDir, 'launchd-daemon.err.log');
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${escapeXml(label)}</string>
    <key>ProgramArguments</key>
    <array>
${programArgs}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>${escapeXml(opts.pathEnv)}</string>
        <key>HOME</key>
        <string>${escapeXml(opts.homeDir)}</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>ThrottleInterval</key>
    <integer>5</integer>
    <key>WorkingDirectory</key>
    <string>${escapeXml(opts.homeDir)}</string>
    <key>StandardOutPath</key>
    <string>${escapeXml(outLog)}</string>
    <key>StandardErrorPath</key>
    <string>${escapeXml(errLog)}</string>
</dict>
</plist>
`;
}

export function buildLinuxSystemdUnit(opts: {
    entry: DaemonEntryCommand;
    homeDir: string;
    pathEnv: string;
}): string {
    const quote = (s: string) => (/\s/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
    const execStart = [opts.entry.nodePath, opts.entry.entryScript, ...opts.entry.args].map(quote).join(' ');
    return `[Unit]
Description=Yulor Device Agent Daemon
After=network-online.target
Wants=network-online.target

[Service]
KillMode=process
Type=simple
WorkingDirectory=${opts.homeDir}
Environment="PATH=${opts.pathEnv.replace(/"/g, '\\"')}"
ExecStart=${execStart}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
}

export interface InstallDaemonResult {
    platform: NodeJS.Platform;
    servicePath: string;
    activated: boolean;
    note?: string;
}

/**
 * Installs user-level (no sudo required) boot auto-start for the Yulor device agent daemon:
 * - macOS: ~/Library/LaunchAgents/com.yulor.agent.plist
 * - Linux: ~/.config/systemd/user/yulor-agent.service
 * - Windows: Scheduled Task `YulorAgentDaemon` (ONLOGON, limited user privileges)
 */
export async function install(): Promise<InstallDaemonResult> {
    const homeDir = os.homedir();
    const entry = resolveDaemonEntryCommand();
    const pathEnv = process.env.PATH || '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin';
    mkdirSync(configuration.logsDir, { recursive: true });

    if (process.platform === 'darwin') {
        const plistPath = join(homeDir, 'Library', 'LaunchAgents', `${MAC_AGENT_LABEL}.plist`);
        mkdirSync(dirname(plistPath), { recursive: true });
        const content = buildMacLaunchAgentPlist({
            entry,
            homeDir,
            logsDir: configuration.logsDir,
            pathEnv,
        });
        writeFileSync(plistPath, content, 'utf8');
        chmodSync(plistPath, 0o644);

        const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
        let activated = false;
        if (uid !== undefined) {
            try {
                execFileSync('launchctl', ['bootout', `gui/${uid}`, plistPath], { stdio: 'ignore' });
            } catch {
                // Not previously loaded.
            }
            try {
                execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'ignore' });
                activated = true;
            } catch {
                try {
                    execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'ignore' });
                    activated = true;
                } catch {
                    activated = false;
                }
            }
        }
        console.log(chalk.green(`✓ Installed macOS LaunchAgent: ${plistPath}`));
        if (!activated) {
            console.log(chalk.yellow(`  Run manually to load now: launchctl load -w "${plistPath}"`));
        }
        return { platform: 'darwin', servicePath: plistPath, activated };
    }

    if (process.platform === 'linux') {
        const unitPath = join(homeDir, '.config', 'systemd', 'user', LINUX_SERVICE_NAME);
        mkdirSync(dirname(unitPath), { recursive: true });
        const content = buildLinuxSystemdUnit({ entry, homeDir, pathEnv });
        writeFileSync(unitPath, content, 'utf8');
        chmodSync(unitPath, 0o644);

        let activated = false;
        try {
            execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
            execFileSync('systemctl', ['--user', 'enable', '--now', LINUX_SERVICE_NAME], { stdio: 'ignore' });
            activated = true;
        } catch {
            activated = false;
        }
        console.log(chalk.green(`✓ Installed systemd user service: ${unitPath}`));
        if (!activated) {
            console.log(chalk.yellow(`  Could not talk to systemd --user right now. Enable later with: systemctl --user enable --now ${LINUX_SERVICE_NAME}`));
        }
        return { platform: 'linux', servicePath: unitPath, activated };
    }

    if (process.platform === 'win32') {
        const taskCmd = `"${entry.nodePath}" "${entry.entryScript}" ${entry.args.join(' ')}`;
        execFileSync('schtasks', [
            '/Create',
            '/SC', 'ONLOGON',
            '/RL', 'LIMITED',
            '/F',
            '/TN', WINDOWS_TASK_NAME,
            '/TR', taskCmd,
        ], { stdio: 'pipe', windowsHide: true });
        console.log(chalk.green(`✓ Installed Windows logon task: ${WINDOWS_TASK_NAME}`));
        return { platform: 'win32', servicePath: WINDOWS_TASK_NAME, activated: true };
    }

    throw new Error(`Unsupported platform for daemon auto-start: ${process.platform}`);
}
