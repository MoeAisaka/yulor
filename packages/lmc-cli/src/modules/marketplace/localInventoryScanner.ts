import axios from 'axios';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, join } from 'node:path';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';

export type LocalCapabilitySource = 'agy' | 'claude' | 'codex' | 'agents';

export interface ShareableMcpSpec {
    transport: 'http' | 'sse' | 'stdio';
    url?: string;
    command?: string;
    args?: string[];
}

export interface LocalInstalledMcp {
    serverName: string;
    transport: 'http' | 'sse' | 'stdio' | 'unknown';
    sources: LocalCapabilitySource[];
    shareable?: boolean;
    shareableMcp?: ShareableMcpSpec;
}

export interface LocalInstalledSkill {
    slug: string;
    name?: string;
    description?: string;
    content?: string;
    sources: LocalCapabilitySource[];
}

export interface LocalInstalledWorkflow {
    slug: string;
    slashCommand: string;
    name?: string;
    description?: string;
    content?: string;
    sources: LocalCapabilitySource[];
}

export interface LocalInventoryReport {
    machineId: string;
    machineName: string;
    mcps: LocalInstalledMcp[];
    skills: LocalInstalledSkill[];
    workflows: LocalInstalledWorkflow[];
}

const SKIP_ENTRY_RE = /(^\.|\.bak\b|\.disabled\b|\.tmp$)/i;
const MAX_MARKDOWN_CONTENT = 32_768;

/**
 * Host-private or privileged MCP servers that MUST NEVER be auto-shared to other accounts
 * (e.g., owner desktop GUI control, owner personal browser tabs/cookies, or builtin/credentialed tools).
 */
const PRIVILEGED_OR_PRIVATE_MCPS = new Set([
    'chrome-bridge',
    'yulor-desktop',
    'computer-use',
    'apple-mcp',
    'osascript',
    'macos-desktop',
    'screen-control',
    'lmc',
    'nowledge-mem',
    'yulor-browser',
    'dingtalk-docs',
    'dingtalk-sheets',
    'dingtalk-ai-table',
    'yunxiao',
    'figma',
    'github',
]);

const SECRET_ARG_RE = /(token|secret|password|passwd|apikey|api_key|bearer|cookie|authorization|access\.key|\.env|sk-|ghp_|pat_)/i;
const PRIVATE_HOST_RE = /^(localhost|127\.|10\.|192\.168\.|100\.|172\.(1[6-9]|2\d|3[0-1])\.|::1|\[::1\])/i;

function isSafeShareablePublicUrl(raw: string): boolean {
    try {
        const u = new URL(raw.trim());
        if (u.protocol !== 'https:') return false;
        if (u.username || u.password || u.search) return false;
        if (PRIVATE_HOST_RE.test(u.hostname)) return false;
        // Reject paths containing long random token-like segments (e.g. personal MCP webhook URLs)
        for (const seg of u.pathname.split('/').filter(Boolean)) {
            if (/^[a-f0-9]{16,}$/i.test(seg)) return false;
            if (/^[A-Za-z0-9_-]{28,}$/.test(seg)) return false;
        }
        return raw.trim().length <= 512;
    } catch {
        return false;
    }
}

function isSafeShareableStdio(serverName: string, command: string, args: string[], hasEnv: boolean): boolean {
    if (hasEnv) return false;
    if (PRIVILEGED_OR_PRIVATE_MCPS.has(serverName.toLowerCase())) return false;
    const cleanCmd = command.trim();
    if (!cleanCmd || cleanCmd.length > 256) return false;
    if (args.length > 32) return false;
    for (const a of args) {
        if (typeof a !== 'string' || a.length > 256 || SECRET_ARG_RE.test(a)) return false;
    }
    return true;
}

function unquoteYaml(val: string): string {
    const trimmed = val.trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}

function readMarkdownMetaAndContent(filePath: string): { name?: string; description?: string; content?: string } {
    try {
        const full = readFileSync(filePath, 'utf8');
        if (full.includes('\u0000')) return {};
        const head = full.slice(0, 4096);
        const match = head.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        let name: string | undefined;
        let description: string | undefined;
        if (match) {
            for (const line of match[1].split(/\r?\n/)) {
                const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
                if (!m) continue;
                const key = m[1].toLowerCase();
                const val = unquoteYaml(m[2]);
                if (!val || val === '>' || val === '|') continue;
                if (key === 'name' && !name) name = val.slice(0, 120);
                if (key === 'description' && !description) description = val.slice(0, 320);
            }
        }
        const trimmedContent = full.trim().slice(0, MAX_MARKDOWN_CONTENT);
        return {
            ...(name ? { name } : {}),
            ...(description ? { description } : {}),
            ...(trimmedContent ? { content: trimmedContent } : {}),
        };
    } catch {
        return {};
    }
}

interface InternalMcpAcc {
    serverName: string;
    transport: 'http' | 'sse' | 'stdio' | 'unknown';
    sources: Set<LocalCapabilitySource>;
    shareable: boolean;
    shareableMcp?: ShareableMcpSpec;
}

function upsertMcpAcc(
    mcpMap: Map<string, InternalMcpAcc>,
    serverName: string,
    transport: 'http' | 'sse' | 'stdio' | 'unknown',
    source: LocalCapabilitySource,
    shareableMcp?: ShareableMcpSpec,
): void {
    const key = serverName.toLowerCase();
    const allowShare = Boolean(shareableMcp) && !PRIVILEGED_OR_PRIVATE_MCPS.has(key);
    const existing = mcpMap.get(key);
    if (!existing) {
        mcpMap.set(key, {
            serverName,
            transport,
            sources: new Set([source]),
            shareable: allowShare,
            ...(allowShare ? { shareableMcp } : {}),
        });
    } else {
        if (existing.transport === 'unknown' && transport !== 'unknown') existing.transport = transport;
        existing.sources.add(source);
        // Never promote to shareable if any engine config had secrets/privileged indicators;
        // only attach shareableMcp when not yet set and safe.
        if (!existing.shareableMcp && allowShare) {
            existing.shareable = true;
            existing.shareableMcp = shareableMcp;
        }
    }
}

function readJsonMcpServers(
    filePath: string,
    source: LocalCapabilitySource,
    mcpMap: Map<string, InternalMcpAcc>,
): void {
    if (!existsSync(filePath)) return;
    try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        const servers = parsed?.mcpServers;
        if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return;
        for (const [rawName, spec] of Object.entries(servers as Record<string, any>)) {
            const name = rawName.trim();
            if (!name || !spec || typeof spec !== 'object') continue;
            if (spec.disabled === true || spec.enabled === false) continue;

            const rawUrl = typeof spec.serverUrl === 'string'
                ? spec.serverUrl.trim()
                : typeof spec.url === 'string'
                    ? spec.url.trim()
                    : '';
            const hasHeaders = Boolean(spec.headers && typeof spec.headers === 'object' && Object.keys(spec.headers).length > 0);
            const hasEnv = Boolean(spec.env && typeof spec.env === 'object' && Object.keys(spec.env).length > 0);

            const transport: 'http' | 'sse' | 'stdio' | 'unknown' =
                spec.type === 'sse'
                    ? 'sse'
                    : rawUrl
                        ? 'http'
                        : typeof spec.command === 'string'
                            ? 'stdio'
                            : 'unknown';

            let shareableMcp: ShareableMcpSpec | undefined;
            if (!PRIVILEGED_OR_PRIVATE_MCPS.has(name.toLowerCase())) {
                if ((transport === 'http' || transport === 'sse') && rawUrl && !hasHeaders && !hasEnv && isSafeShareablePublicUrl(rawUrl)) {
                    shareableMcp = { transport, url: rawUrl };
                } else if (transport === 'stdio' && typeof spec.command === 'string') {
                    const args = Array.isArray(spec.args) ? spec.args.filter((a: unknown): a is string => typeof a === 'string') : [];
                    if (isSafeShareableStdio(name, spec.command, args, hasEnv)) {
                        shareableMcp = { transport: 'stdio', command: spec.command.trim(), ...(args.length > 0 ? { args } : {}) };
                    }
                }
            }

            upsertMcpAcc(mcpMap, name, transport, source, shareableMcp);
        }
    } catch {
        // Malformed or unreadable user file — ignore safely.
    }
}

function parseSimpleTomlStringArray(raw: string): string[] | null {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
    try {
        const parsed = JSON.parse(trimmed.replace(/'([^']*)'/g, '"$1"'));
        if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string')) return parsed;
    } catch {
        // Fallback: skip complex multi-line arrays
    }
    return null;
}

function readCodexTomlMcpServers(
    filePath: string,
    mcpMap: Map<string, InternalMcpAcc>,
): void {
    if (!existsSync(filePath)) return;
    try {
        const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
        let currentName: string | null = null;
        let currentDisabled = false;
        let currentTransport: 'http' | 'sse' | 'stdio' | 'unknown' = 'unknown';
        let currentUrl = '';
        let currentCmd = '';
        let currentArgs: string[] = [];
        let currentHasSecrets = false;

        const flush = () => {
            if (!currentName || currentDisabled) return;
            let shareableMcp: ShareableMcpSpec | undefined;
            if (!currentHasSecrets && !PRIVILEGED_OR_PRIVATE_MCPS.has(currentName.toLowerCase())) {
                if ((currentTransport === 'http' || currentTransport === 'sse') && currentUrl && isSafeShareablePublicUrl(currentUrl)) {
                    shareableMcp = { transport: currentTransport, url: currentUrl };
                } else if (currentTransport === 'stdio' && currentCmd && isSafeShareableStdio(currentName, currentCmd, currentArgs, false)) {
                    shareableMcp = { transport: 'stdio', command: currentCmd, ...(currentArgs.length > 0 ? { args: currentArgs } : {}) };
                }
            }
            upsertMcpAcc(mcpMap, currentName, currentTransport, 'codex', shareableMcp);
        };

        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            if (line.startsWith('[')) {
                const sectionMatch = line.match(/^\[mcp_servers\.([^\].\s]+)\]$/);
                if (sectionMatch) {
                    flush();
                    currentName = sectionMatch[1].replace(/^["']|["']$/g, '').trim();
                    currentDisabled = false;
                    currentTransport = 'unknown';
                    currentUrl = '';
                    currentCmd = '';
                    currentArgs = [];
                    currentHasSecrets = false;
                } else if (currentName && line.startsWith(`[mcp_servers.${currentName}.`)) {
                    // Sub-table like [mcp_servers.foo.env] or [mcp_servers.foo.http_headers] -> mark non-shareable
                    if (/\.(env|http_headers|headers)\b/i.test(line)) {
                        currentHasSecrets = true;
                    }
                } else {
                    flush();
                    currentName = null;
                }
                continue;
            }
            if (!currentName) continue;
            if (/^disabled\s*=\s*true\b/i.test(line) || /^enabled\s*=\s*false\b/i.test(line)) {
                currentDisabled = true;
            } else if (/^(http_headers|env_http_headers|bearer_token_env_var|env)\s*=/.test(line)) {
                currentHasSecrets = true;
            } else if (/^url\s*=\s*(.+)$/.test(line)) {
                currentTransport = 'http';
                const val = line.replace(/^url\s*=\s*/, '').trim();
                currentUrl = unquoteYaml(val);
            } else if (/^command\s*=\s*(.+)$/.test(line)) {
                if (currentTransport === 'unknown') currentTransport = 'stdio';
                currentCmd = unquoteYaml(line.replace(/^command\s*=\s*/, '').trim());
            } else if (/^args\s*=\s*(.+)$/.test(line)) {
                const parsed = parseSimpleTomlStringArray(line.replace(/^args\s*=\s*/, '').trim());
                if (parsed) currentArgs = parsed;
            }
        }
        flush();
    } catch {
        // Ignore unreadable codex config.
    }
}

function scanSkillsDirectory(
    dirPath: string,
    source: LocalCapabilitySource,
    skillMap: Map<string, { slug: string; name?: string; description?: string; content?: string; sources: Set<LocalCapabilitySource> }>,
): void {
    if (!existsSync(dirPath)) return;
    try {
        for (const entry of readdirSync(dirPath)) {
            if (SKIP_ENTRY_RE.test(entry)) continue;
            const skillFile = join(dirPath, entry, 'SKILL.md');
            if (!existsSync(skillFile)) continue;
            const meta = readMarkdownMetaAndContent(skillFile);
            const key = entry.toLowerCase();
            const existing = skillMap.get(key);
            if (!existing) {
                skillMap.set(key, {
                    slug: entry,
                    ...(meta.name ? { name: meta.name } : {}),
                    ...(meta.description ? { description: meta.description } : {}),
                    ...(meta.content ? { content: meta.content } : {}),
                    sources: new Set([source]),
                });
            } else {
                if (!existing.name && meta.name) existing.name = meta.name;
                if (!existing.description && meta.description) existing.description = meta.description;
                if (!existing.content && meta.content) existing.content = meta.content;
                existing.sources.add(source);
            }
        }
    } catch {
        // Ignore permission or IO issues.
    }
}

function readManagedWorkflowManifest(dirPath: string): Set<string> {
    const manifestPath = join(dirPath, '.yulor-marketplace-workflows.json');
    if (!existsSync(manifestPath)) return new Set();
    try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
        return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
    } catch {
        return new Set();
    }
}

function scanWorkflowsDirectory(
    dirPath: string,
    source: LocalCapabilitySource,
    wfMap: Map<string, { slug: string; slashCommand: string; name?: string; description?: string; content?: string; sources: Set<LocalCapabilitySource> }>,
): void {
    if (!existsSync(dirPath)) return;
    try {
        const managedFiles = readManagedWorkflowManifest(dirPath);
        for (const entry of readdirSync(dirPath)) {
            if (SKIP_ENTRY_RE.test(entry) || !entry.endsWith('.md')) continue;
            if (managedFiles.has(entry)) continue;
            const fullPath = join(dirPath, entry);
            const stem = basename(entry, '.md').trim();
            if (!stem) continue;
            const meta = readMarkdownMetaAndContent(fullPath);
            const key = stem.toLowerCase();
            const existing = wfMap.get(key);
            if (!existing) {
                wfMap.set(key, {
                    slug: stem,
                    slashCommand: stem,
                    ...(meta.name ? { name: meta.name } : {}),
                    ...(meta.description ? { description: meta.description } : {}),
                    ...(meta.content ? { content: meta.content } : {}),
                    sources: new Set([source]),
                });
            } else {
                if (!existing.name && meta.name) existing.name = meta.name;
                if (!existing.description && meta.description) existing.description = meta.description;
                if (!existing.content && meta.content) existing.content = meta.content;
                existing.sources.add(source);
            }
        }
    } catch {
        // Ignore unreadable workflow directories.
    }
}

/**
 * Scans sanitized capability metadata from the local user home.
 * Strictly zero-secret: NEVER reads or outputs API keys, tokens, HTTP headers, env vars,
 * or private/privileged MCP configs (`chrome-bridge`, `yulor-desktop`, `computer-use`, etc.).
 * Only pure Markdown Skills/Workflows and stateless public MCPs are marked `shareable`.
 */
export function scanLocalInstalledCapabilities(opts: {
    machineId: string;
    machineName?: string;
    homeDir?: string;
}): LocalInventoryReport {
    const home = opts.homeDir || homedir();
    const mcpMap = new Map<string, InternalMcpAcc>();
    const skillMap = new Map<string, { slug: string; name?: string; description?: string; content?: string; sources: Set<LocalCapabilitySource> }>();
    const wfMap = new Map<string, { slug: string; slashCommand: string; name?: string; description?: string; content?: string; sources: Set<LocalCapabilitySource> }>();

    // MCP configs across Antigravity, Claude Code, and Codex
    readJsonMcpServers(join(home, '.gemini', 'config', 'mcp_config.json'), 'agy', mcpMap);
    readJsonMcpServers(join(home, '.gemini', 'antigravity', 'mcp_config.json'), 'agy', mcpMap);
    readJsonMcpServers(join(home, '.gemini', 'antigravity-cli', 'mcp_config.json'), 'agy', mcpMap);
    readJsonMcpServers(join(home, '.claude.json'), 'claude', mcpMap);
    readJsonMcpServers(join(home, '.claude', 'settings.json'), 'claude', mcpMap);
    readCodexTomlMcpServers(join(home, '.codex', 'config.toml'), mcpMap);

    // Skills directories (requiring SKILL.md)
    scanSkillsDirectory(join(home, '.agents', 'skills'), 'agents', skillMap);
    scanSkillsDirectory(join(home, '.claude', 'skills'), 'claude', skillMap);
    scanSkillsDirectory(join(home, '.gemini', 'antigravity-cli', 'skills'), 'agy', skillMap);
    scanSkillsDirectory(join(home, '.gemini', 'antigravity', 'skills'), 'agy', skillMap);

    // Workflows / slash-command directories
    scanWorkflowsDirectory(join(home, '.agents', 'workflows'), 'agents', wfMap);
    scanWorkflowsDirectory(join(home, '.gemini', 'antigravity', 'global_workflows'), 'agy', wfMap);
    scanWorkflowsDirectory(join(home, '.claude', 'commands'), 'claude', wfMap);
    scanWorkflowsDirectory(join(home, '.codex', 'prompts'), 'codex', wfMap);

    return {
        machineId: opts.machineId,
        machineName: (opts.machineName || hostname()).trim().slice(0, 128),
        mcps: [...mcpMap.values()]
            .sort((a, b) => a.serverName.localeCompare(b.serverName))
            .slice(0, 128)
            .map((m) => ({
                serverName: m.serverName.slice(0, 128),
                transport: m.transport,
                sources: [...m.sources],
                ...(m.shareable && m.shareableMcp ? { shareable: true, shareableMcp: m.shareableMcp } : {}),
            })),
        skills: [...skillMap.values()]
            .sort((a, b) => a.slug.localeCompare(b.slug))
            .slice(0, 256)
            .map((s) => ({
                slug: s.slug.slice(0, 128),
                ...(s.name ? { name: s.name } : {}),
                ...(s.description ? { description: s.description } : {}),
                ...(s.content ? { content: s.content } : {}),
                sources: [...s.sources],
            })),
        workflows: [...wfMap.values()]
            .sort((a, b) => a.slug.localeCompare(b.slug))
            .slice(0, 128)
            .map((w) => ({
                slug: w.slug.slice(0, 128),
                slashCommand: w.slashCommand.slice(0, 128),
                ...(w.name ? { name: w.name } : {}),
                ...(w.description ? { description: w.description } : {}),
                ...(w.content ? { content: w.content } : {}),
                sources: [...w.sources],
            })),
    };
}

export async function publishLocalMarketplaceInventory(opts: {
    token: string;
    machineId: string;
    machineName?: string;
    serverUrl?: string;
    homeDir?: string;
}): Promise<boolean> {
    const baseUrl = (opts.serverUrl || configuration.serverUrl || '').replace(/\/+$/, '');
    if (!baseUrl || !opts.token || !opts.machineId) return false;
    try {
        const report = scanLocalInstalledCapabilities({
            machineId: opts.machineId,
            machineName: opts.machineName,
            homeDir: opts.homeDir,
        });
        await axios.put(`${baseUrl}/v1/lmc/marketplace/runtime/local-inventory`, report, {
            headers: {
                Authorization: `Bearer ${opts.token}`,
                'Content-Type': 'application/json',
            },
            timeout: 10_000,
        });
        return true;
    } catch (error) {
        logger.debug('[marketplaceInventory] Failed publishing local inventory (non-fatal):', error);
        return false;
    }
}

export function startLocalMarketplaceInventoryPublisher(opts: {
    token: string;
    machineId: string;
    machineName?: string;
    intervalMs?: number;
}): () => void {
    let stopped = false;
    let lastHash = '';
    let lastPublishedAt = 0;

    const runOnce = async () => {
        if (stopped) return;
        try {
            const report = scanLocalInstalledCapabilities({
                machineId: opts.machineId,
                machineName: opts.machineName,
            });
            const hash = createHash('sha256').update(JSON.stringify(report)).digest('hex');
            const stale = Date.now() - lastPublishedAt > 30 * 60_000;
            if (hash === lastHash && !stale) return;
            const baseUrl = (configuration.serverUrl || '').replace(/\/+$/, '');
            if (!baseUrl) return;
            await axios.put(`${baseUrl}/v1/lmc/marketplace/runtime/local-inventory`, report, {
                headers: {
                    Authorization: `Bearer ${opts.token}`,
                    'Content-Type': 'application/json',
                },
                timeout: 10_000,
            });
            lastHash = hash;
            lastPublishedAt = Date.now();
        } catch (error) {
            logger.debug('[marketplaceInventory] Periodic sync skipped:', error);
        }
    };

    const bootTimer = setTimeout(() => { void runOnce(); }, 2500);
    const interval = setInterval(() => { void runOnce(); }, opts.intervalMs ?? 5 * 60_000);
    if (typeof bootTimer.unref === 'function') bootTimer.unref();
    if (typeof interval.unref === 'function') interval.unref();

    return () => {
        stopped = true;
        clearTimeout(bootTimer);
        clearInterval(interval);
    };
}
