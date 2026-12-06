import { execFileSync } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import chalk from 'chalk';
import { LINUX_SERVICE_NAME, MAC_AGENT_LABEL, WINDOWS_TASK_NAME } from './install';

/**
 * Uninstalls user-level boot auto-start for the Yulor device agent daemon.
 */
export async function uninstall(): Promise<void> {
    const homeDir = os.homedir();

    if (process.platform === 'darwin') {
        const plistPath = join(homeDir, 'Library', 'LaunchAgents', `${MAC_AGENT_LABEL}.plist`);
        const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
        if (existsSync(plistPath)) {
            if (uid !== undefined) {
                try {
                    execFileSync('launchctl', ['bootout', `gui/${uid}`, plistPath], { stdio: 'ignore' });
                } catch {
                    try {
                        execFileSync('launchctl', ['unload', '-w', plistPath], { stdio: 'ignore' });
                    } catch {
                        // Ignore unload errors if already stopped.
                    }
                }
            }
            unlinkSync(plistPath);
            console.log(chalk.green(`✓ Removed macOS LaunchAgent: ${plistPath}`));
        } else {
            console.log(chalk.gray('No macOS LaunchAgent installed.'));
        }
        return;
    }

    if (process.platform === 'linux') {
        const unitPath = join(homeDir, '.config', 'systemd', 'user', LINUX_SERVICE_NAME);
        if (existsSync(unitPath)) {
            try {
                execFileSync('systemctl', ['--user', 'disable', '--now', LINUX_SERVICE_NAME], { stdio: 'ignore' });
            } catch {
                // Ignore if systemd user session unavailable.
            }
            unlinkSync(unitPath);
            try {
                execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
            } catch {
                // Ignore.
            }
            console.log(chalk.green(`✓ Removed systemd user service: ${unitPath}`));
        } else {
            console.log(chalk.gray('No systemd user service installed.'));
        }
        return;
    }

    if (process.platform === 'win32') {
        try {
            execFileSync('schtasks', ['/Delete', '/TN', WINDOWS_TASK_NAME, '/F'], { stdio: 'ignore', windowsHide: true });
            console.log(chalk.green(`✓ Removed Windows logon task: ${WINDOWS_TASK_NAME}`));
        } catch {
            console.log(chalk.gray('No Windows logon task installed.'));
        }
        return;
    }

    throw new Error(`Unsupported platform for daemon uninstall: ${process.platform}`);
}
