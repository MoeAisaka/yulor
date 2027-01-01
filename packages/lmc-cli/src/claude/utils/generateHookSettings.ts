/**
 * Generate temporary settings file with Claude hooks for session tracking
 * 
 * Creates a settings.json file that configures Claude's SessionStart hook
 * to notify our HTTP server when sessions change (new session, resume, compact, etc.)
 */

import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { writeFileSync, mkdirSync, unlinkSync, existsSync, lstatSync } from 'node:fs';
import { configuration } from '@/configuration';
import { isSharedSessionEnv } from '@/daemon/linuxSandbox';
import { logger } from '@/ui/logger';
import { projectPath } from '@/projectPath';

/**
 * Generate a temporary settings file with SessionStart hook configuration
 * 
 * @param port - The port where LMC server is listening
 * @returns Path to the generated settings file
 */
export interface GenerateHookSettingsOptions {
    isolatedSharedAccount?: boolean;
    localRosterHookUrl?: string;
}

export function generateHookSettingsFile(port: number, opts: GenerateHookSettingsOptions = {}): string {
    // The parent writes and cleans up via the real path. Only the Linux child
    // sees the member's temporary directory mounted at /tmp.
    const isolated = opts.isolatedSharedAccount || isSharedSessionEnv();
    const memberTmp = process.env.TMPDIR?.trim() || tmpdir();
    if (isolated && (!isAbsolute(memberTmp)
        || lstatSync(resolve(memberTmp), { throwIfNoEntry: false })?.isSymbolicLink())) {
        throw new Error('Invalid Claude temporary directory');
    }
    const hooksDir = isolated ? join(memberTmp, 'lmc-hooks') : join(configuration.lmcHomeDir, 'tmp', 'hooks');
    mkdirSync(hooksDir, { recursive: true, mode: 0o700 });
    if (isolated && !lstatSync(hooksDir).isDirectory()) throw new Error('Invalid Claude hooks directory');

    // Unique filename per process to avoid conflicts
    const rosterPrefix = `http://127.0.0.1:${port}/hook/roster/`;
    const url = opts.localRosterHookUrl;
    const rosterUrl = !isolated && url?.startsWith(rosterPrefix) && /^[0-9a-f-]{36}$/.test(url.slice(rosterPrefix.length))
        ? url : undefined;
    const filename = rosterUrl ? `local-session-hook-${randomUUID()}.json`
        : isolated ? `session-hook-${randomUUID()}.json` : `session-hook-${process.pid}.json`;
    const filepath = join(hooksDir, filename);

    // Path to the hook forwarder script
    const forwarderScript = resolve(projectPath(), 'scripts', 'session_hook_forwarder.cjs');
    const hookCommand = `node "${forwarderScript}" ${port}`;

    const settings: Record<string, unknown> = {
        ...(isolated
            ? {
                syncClaudeAiPlugins: false,
                syncClaudeAiSkills: false,
                disableClaudeAiConnectors: true,
            }
            : {}),
        hooks: {
            ...(rosterUrl ? { UserPromptSubmit: [{ hooks: [{ type: 'http', url: rosterUrl, timeout: 5 }] }] } : {}),
            SessionStart: [
                {
                    matcher: "*",
                    hooks: [
                        {
                            type: "command",
                            command: hookCommand
                        }
                    ]
                }
            ]
        }
    };

    writeFileSync(filepath, JSON.stringify(settings, null, 2), isolated || rosterUrl ? { flag: 'wx', mode: 0o600 } : undefined);
    logger.debug(`[generateHookSettings] Created hook settings file: ${filepath}`);

    return filepath;
}

/**
 * Clean up the temporary hook settings file
 * 
 * @param filepath - Path to the settings file to remove
 */
export function cleanupHookSettingsFile(filepath: string): void {
    try {
        if (existsSync(filepath)) {
            unlinkSync(filepath);
            logger.debug(`[generateHookSettings] Cleaned up hook settings file: ${filepath}`);
        }
    } catch (error) {
        logger.debug(`[generateHookSettings] Failed to cleanup hook settings file: ${error}`);
    }
}

