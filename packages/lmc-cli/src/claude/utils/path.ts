import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function getProjectPath(workingDirectory: string, claudeConfigDirOverride?: string) {
    const projectId = resolve(workingDirectory).replace(/[^a-zA-Z0-9-]/g, '-');
    const claudeConfigDir = (typeof claudeConfigDirOverride === 'string' && claudeConfigDirOverride.trim())
        ? claudeConfigDirOverride.trim()
        : (process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
    return join(claudeConfigDir, 'projects', projectId);
}