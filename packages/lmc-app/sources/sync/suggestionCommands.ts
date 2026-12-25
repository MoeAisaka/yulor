/**
 * Suggestion commands functionality for slash commands
 * Reads commands directly from session metadata storage
 */

import Fuse from 'fuse.js';
import { storage } from './storage';
import { getMarketplaceStoreSnapshot } from './apiMarketplace';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { getCachedWorkspaceSkills, getConfiguredWorkspaceDirs, getWorkspaceSkillsEntry, refreshConfiguredWorkspaceSkills } from './workspaceSkillsStore';

export interface CommandItem {
    command: string;        // The command without slash (e.g., "compact")
    description?: string;   // Optional description of what the command does
    badge?: string;         // Optional origin label shown beside the row (for example Skill)
}

interface SearchOptions {
    limit?: number;
    threshold?: number;
}

// Commands to ignore/filter out
export const IGNORED_COMMANDS = [
    "add-dir",
    "agents",
    "config",
    "statusline",
    "bashes",
    "settings",
    "cost",
    "doctor",
    "exit",
    "help",
    "ide",
    "init",
    "install-github-app",
    "memory",
    "migrate-installer",
    "model",
    "pr-comments",
    "release-notes",
    "resume",
    "status",
    "bug",
    "review",
    "security-review",
    "terminal-setup",
    "upgrade",
    "vim",
    "permissions",
    "hooks",
    "export",
    "logout",
    "login"
];

// Default commands always available
const DEFAULT_COMMANDS: CommandItem[] = [
    { command: 'compact', description: 'Compact the conversation history' },
    { command: 'clear', description: 'Clear the conversation' },
    { command: 'goal', description: 'Set a session goal' },
    { command: 'autopilot', description: 'Let the agent keep working toward a goal on its own' },
    { command: 'mcp', description: 'Show connected MCP servers' },
    { command: 'skills', description: 'Show available skills' },
];

/** Names a Skill must not take in the `/` menu: a built-in command, or one that is hidden on purpose. */
export function isReservedCommand(command: string): boolean {
    return IGNORED_COMMANDS.includes(command) || DEFAULT_COMMANDS.some((item) => item.command === command);
}

// Command descriptions for known tools/commands
const COMMAND_DESCRIPTIONS: Record<string, string> = {
    // Default commands
    compact: 'Compact the conversation history',
    goal: 'Set a session goal',
    
    // Common tool commands
    help: 'Show available commands',
    clear: 'Clear the conversation',
    reset: 'Reset the session',
    export: 'Export conversation',
    debug: 'Show debug information',
    status: 'Show connection status',
    stop: 'Stop current operation',
    abort: 'Abort current operation',
    cancel: 'Cancel current operation',
    
    // Add more descriptions as needed
};

// Get commands from session metadata + enabled Marketplace workflows
function getCommandsFromSession(sessionId: string): CommandItem[] {
    const state = storage.getState();
    const session = state.sessions[sessionId];
    const commands: CommandItem[] = [...DEFAULT_COMMANDS];

    const addCommand = (rawCmd: string | null | undefined, description?: string, badge?: string) => {
        const cmd = (rawCmd ?? '').trim().replace(/^\/+/, '');
        if (!cmd || IGNORED_COMMANDS.includes(cmd)) return;
        const existing = commands.find((c) => c.command === cmd);
        if (existing) {
            if (!existing.description && description) {
                existing.description = description;
            }
            // Built-ins keep their own identity: no origin badge, and the shared default objects are never mutated by it.
            if (!existing.badge && badge && !DEFAULT_COMMANDS.some((d) => d.command === cmd)) existing.badge = badge;
            return;
        }
        commands.push({
            command: cmd,
            description: description || COMMAND_DESCRIPTIONS[cmd],
            ...(badge ? { badge } : {}),
        });
    };

    const isZh = (() => {
        try {
            return isChineseLanguage(getCurrentLanguage());
        } catch {
            return true;
        }
    })();

    // Surface enabled Marketplace workflows directly in `/` slash autocomplete
    // so users can invoke them mid-typing without cluttering the composer bar.
    const marketplaceItems = getMarketplaceStoreSnapshot()?.data?.items ?? [];
    for (const item of marketplaceItems) {
        if (item.kind === 'skill' && item.enabled && item.policy !== 'disabled') {
            const title = isZh ? (item.name || item.nameEn) : (item.nameEn || item.name);
            const desc = isZh ? (item.description || item.descriptionEn) : (item.descriptionEn || item.description);
            addCommand(item.skill?.slug || item.id, desc ? `${title} · ${desc}` : title, isZh ? '技能' : 'Skill');
            continue;
        }
        if (item.kind !== 'workflow' || !item.enabled || item.policy === 'disabled') continue;
        const slash = item.workflow?.slashCommand || item.workflow?.slug;
        const title = isZh ? (item.name || item.nameEn) : (item.nameEn || item.name);
        const desc = isZh ? (item.description || item.descriptionEn) : (item.descriptionEn || item.description);
        const label = desc ? `${title} · ${desc}` : title;
        addCommand(slash, label);
    }

    // Skills found in project folders linked on bound personal PCs. A missing scan starts quietly in the background.
    for (const skill of getCachedWorkspaceSkills()) {
        addCommand(skill.name, skill.description || skill.relativePath, `${isZh ? '工作区' : 'Workspace'} · ${skill.alias}`);
    }
    if (getConfiguredWorkspaceDirs().some(({ alias, path }) => !getWorkspaceSkillsEntry(alias, path))) {
        void refreshConfiguredWorkspaceSkills(false);
    }

    if (!session || !session.metadata) {
        return commands;
    }

    const sessionWorkflows = (session.metadata as any)?.marketplace?.activeWorkflows;
    if (Array.isArray(sessionWorkflows)) {
        for (const wf of sessionWorkflows) {
            addCommand(wf?.slashCommand || wf?.slug, wf?.name);
        }
    }

    const metadataCommands = [
        ...(session.metadata.slashCommands ?? []),
        ...(session.metadata.skills ?? []),
    ];

    for (const cmd of metadataCommands) {
        addCommand(cmd);
    }

    return commands;
}

// Main export: search commands with fuzzy matching
export async function searchCommands(
    sessionId: string,
    query: string,
    options: SearchOptions = {}
): Promise<CommandItem[]> {
    const { limit = 10, threshold = 0.3 } = options;
    
    // Get commands from session metadata (no caching)
    const commands = getCommandsFromSession(sessionId);
    
    // If query is empty, return all commands
    if (!query || query.trim().length === 0) {
        return commands.slice(0, limit);
    }
    
    // Setup Fuse for fuzzy search
    const fuseOptions = {
        keys: [
            { name: 'command', weight: 0.7 },
            { name: 'description', weight: 0.3 },
            { name: 'badge', weight: 0.15 }
        ],
        threshold,
        includeScore: true,
        shouldSort: true,
        minMatchCharLength: 1,
        ignoreLocation: true,
        useExtendedSearch: true
    };
    
    const fuse = new Fuse(commands, fuseOptions);
    const results = fuse.search(query, { limit });
    
    return results.map(result => result.item);
}

// Get all available commands for a session
export function getAllCommands(sessionId: string): CommandItem[] {
    return getCommandsFromSession(sessionId);
}
