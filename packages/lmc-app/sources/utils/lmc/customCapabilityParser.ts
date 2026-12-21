import type {
    MarketplaceKind,
    MarketplaceWorkflowInputSpec,
} from '@/sync/apiMarketplace';

const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SAFE_FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const FORBIDDEN_CONTEXT_MARKER_RE = /<!--\s*YULOR-(?:PINNED-CONTEXTS|MARKETPLACE-CATALOG|SHARED-)/i;

const KIND_SLUG_PREFIX: Record<MarketplaceKind, string> = {
    mcp: 'mcp',
    skill: 'skill',
    workflow: 'wf',
    context: 'ctx',
};

const GENERIC_FILENAMES = new Set([
    'skill',
    'readme',
    'index',
    'prompt',
    'workflow',
    'context',
    'agents',
    'claude',
    'mcp',
    'config',
    'settings',
]);

const KNOWN_WORKFLOW_INPUT_LABELS: Record<string, { label: string; labelEn: string; placeholder: string; placeholderEn: string }> = {
    topic: { label: '主题', labelEn: 'Topic', placeholder: '输入核心主题', placeholderEn: 'Enter core topic' },
    doc_link: { label: '文档链接或正文', labelEn: 'Doc Link or Content', placeholder: '粘贴文档链接或需求原文', placeholderEn: 'Paste doc URL or spec text' },
    url: { label: '目标链接', labelEn: 'Target URL', placeholder: 'https://...', placeholderEn: 'https://...' },
    focus: { label: '重点关注方向', labelEn: 'Focus Areas', placeholder: '例如：边界条件、风险、排期', placeholderEn: 'e.g. edge cases, risks, timeline' },
    campaign_name: { label: '活动名称与周期', labelEn: 'Campaign & Period', placeholder: '例如：秋季拉新活动（10.1-10.7）', placeholderEn: 'e.g. Autumn Campaign (Oct 1-7)' },
    metrics: { label: '核心数据表现', labelEn: 'Core Metrics', placeholder: '粘贴曝光/点击/转化/ROI 等关键数据', placeholderEn: 'Paste reach/CTR/conversion/ROI metrics' },
    service_name: { label: '服务或项目名', labelEn: 'Service / Project', placeholder: '例如：order-api / web-console', placeholderEn: 'e.g. order-api / web-console' },
    change_scope: { label: '本次变更范围', labelEn: 'Change Scope', placeholder: '简述改动模块、数据库/配置变更或 PR 链接', placeholderEn: 'Summarize changed modules, DDL/config updates, or PR' },
    target: { label: '目标对象', labelEn: 'Target', placeholder: '输入目标模块、页面或人群', placeholderEn: 'Enter target module, page, or audience' },
    audience: { label: '目标受众', labelEn: 'Audience', placeholder: '例如：管理层 / 研发 / 终端用户', placeholderEn: 'e.g. leadership / engineers / end users' },
    date_range: { label: '时间范围', labelEn: 'Date Range', placeholder: '例如：本周 / 近 7 天', placeholderEn: 'e.g. this week / last 7 days' },
    error_log: { label: '报错或日志片段', labelEn: 'Error Log', placeholder: '粘贴堆栈或关键报错日志', placeholderEn: 'Paste stack trace or error snippet' },
};

function fnv1aBase36(input: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i += 1) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36).padStart(4, '0').slice(0, 6);
}

/**
 * Produces a server-valid slug matching `/^[a-z0-9][a-z0-9_-]{1,63}$/` deterministically.
 */
export function deriveSafeSlug(
    raw: string | null | undefined,
    kind: MarketplaceKind,
    fallbackSeed?: string,
): string {
    const cleaned = (raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^[-_]+|[-_]+$/g, '')
        .slice(0, 48);

    if (SAFE_SLUG_RE.test(cleaned)) {
        return cleaned;
    }

    const prefix = KIND_SLUG_PREFIX[kind];
    if (cleaned.length === 1 && /^[a-z0-9]$/.test(cleaned)) {
        return `${prefix}-${cleaned}`;
    }

    const seedSource = (fallbackSeed ?? raw ?? '').trim();
    const suffix = seedSource ? fnv1aBase36(seedSource) : 'custom';
    return `${prefix}-${suffix}`;
}

export function hasForbiddenContextMarker(content: string): boolean {
    return FORBIDDEN_CONTEXT_MARKER_RE.test(content);
}

function stripCodeFences(raw: string): string {
    const trimmed = raw.trim();
    const match = trimmed.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$/);
    return match ? match[1].trim() : trimmed;
}

export function tokenizeArgsLine(line: string): string[] {
    return tokenizeShellLine(line);
}

/** The reverse of `tokenizeArgsLine`. */
export function formatArgsText(args: string[]): string {
    return args
        .map((arg) => (/[\s"'\\]/.test(arg) || arg === '' ? `"${arg.replace(/(["\\])/g, '\\$1')}"` : arg))
        .join(' ');
}

function tokenizeShellLine(line: string): string[] {
    const tokens: string[] = [];
    let current = '';
    let quote: '"' | "'" | null = null;
    let escaped = false;

    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (escaped) {
            current += ch;
            escaped = false;
            continue;
        }
        if (ch === '\\' && quote !== "'") {
            escaped = true;
            continue;
        }
        if (quote) {
            if (ch === quote) {
                quote = null;
            } else {
                current += ch;
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (/\s/.test(ch)) {
            if (current.length > 0) {
                tokens.push(current);
                current = '';
            }
            continue;
        }
        current += ch;
    }
    if (current.length > 0) {
        tokens.push(current);
    }
    return tokens;
}

function prettifyNameFromSlug(slug: string): string {
    const base = slug
        .replace(/^@[^/]+\//, '')
        .replace(/@[^@]+$/, '')
        .replace(/^mcp[-_]?server[-_]?/i, '')
        .replace(/^server[-_]/i, '')
        .replace(/[-_]+/g, ' ')
        .trim();
    if (!base) return 'Custom MCP';
    return base
        .split(/\s+/)
        .map((part) => (part.length <= 3 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
        .join(' ');
}

function inferPackageFromArgs(command: string, args: string[]): string | null {
    for (const arg of args) {
        const trimmed = arg.trim();
        if (!trimmed || trimmed.startsWith('-')) continue;
        if (/^https?:\/\//i.test(trimmed)) continue;
        // Skip local filesystem paths unless it's the script itself
        if (trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
            const base = trimmed.split('/').pop() ?? '';
            return base.replace(/\.(mjs|cjs|js|ts|py)$/i, '') || null;
        }
        return trimmed.replace(/^@[^/]+\//, '').replace(/@[^@]+$/, '');
    }
    return command.split('/').pop()?.replace(/\.(exe|cmd|sh)$/i, '') ?? null;
}

function isHttpUrl(raw: string): boolean {
    try {
        const parsed = new URL(raw);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function detectTransportFromUrl(rawUrl: string, explicit?: string): 'http' | 'sse' {
    const lower = (explicit ?? '').trim().toLowerCase();
    if (lower === 'sse') return 'sse';
    if (lower === 'http' || lower === 'streamable-http' || lower === 'streamable_http' || lower === 'streamablehttp') {
        return 'http';
    }
    try {
        const parsed = new URL(rawUrl);
        if (/\/(sse|events)\/?$/i.test(parsed.pathname)) {
            return 'sse';
        }
    } catch {
        // ignore
    }
    return 'http';
}

function collectSecretHints(map: Record<string, string> | undefined): string[] {
    if (!map) return [];
    const hints: string[] = [];
    for (const [k, v] of Object.entries(map)) {
        if (/\$\{secret:[A-Z0-9_.]+\}/.test(v)) continue;
        if (
            /(YOUR_|REPLACE_|<[^>]+>|xxx|changeme|placeholder)/i.test(v)
            || /(token|key|secret|auth|password|cookie)/i.test(k)
        ) {
            hints.push(k);
        }
    }
    return hints;
}

function formatKvLines(map: Record<string, string> | undefined, separator: '=' | ': '): string {
    if (!map) return '';
    return Object.entries(map)
        .filter(([k, v]) => k.trim() && typeof v === 'string' && v.trim())
        .map(([k, v]) => `${k.trim()}${separator}${v.trim()}`)
        .join('\n');
}

function normalizeStringRecord(raw: unknown): Record<string, string> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof v === 'string' && k.trim()) {
            out[k.trim()] = v;
        } else if (typeof v === 'number' || typeof v === 'boolean') {
            out[k.trim()] = String(v);
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

export interface ParsedMcpCandidate {
    name: string;
    serverName: string;
    description?: string;
    transport: 'http' | 'sse' | 'stdio';
    url?: string;
    headersText?: string;
    command?: string;
    argsText?: string;
    envText?: string;
    secretHints: string[];
}

export interface McpQuickImportResult {
    ok: boolean;
    candidates: ParsedMcpCandidate[];
    summary?: string;
    error?: string;
}

function parseSingleMcpObject(
    obj: Record<string, unknown>,
    explicitKey?: string,
): ParsedMcpCandidate | null {
    const rawUrl = [obj.url, obj.serverUrl, obj.httpUrl, obj.endpoint].find(
        (v): v is string => typeof v === 'string' && v.trim().length > 0,
    )?.trim();
    const rawCommand = typeof obj.command === 'string' ? obj.command.trim() : '';
    const rawType = typeof obj.type === 'string'
        ? obj.type
        : typeof obj.transport === 'string'
            ? obj.transport
            : undefined;

    if (rawUrl) {
        if (!isHttpUrl(rawUrl)) {
            return null;
        }
        const headers = normalizeStringRecord(obj.headers);
        let hostSlug = 'remote-mcp';
        try {
            hostSlug = new URL(rawUrl).hostname.replace(/^www\./, '').split('.')[0] || 'remote-mcp';
        } catch {
            // keep default
        }
        const baseKey = explicitKey || (typeof obj.name === 'string' ? obj.name : '') || hostSlug;
        const serverName = deriveSafeSlug(baseKey, 'mcp', rawUrl);
        const displayName = typeof obj.name === 'string' && obj.name.trim()
            ? obj.name.trim()
            : prettifyNameFromSlug(explicitKey || hostSlug);
        return {
            name: displayName,
            serverName,
            description: typeof obj.description === 'string' ? obj.description.trim() : undefined,
            transport: detectTransportFromUrl(rawUrl, rawType),
            url: rawUrl,
            headersText: formatKvLines(headers, ': '),
            secretHints: collectSecretHints(headers),
        };
    }

    if (rawCommand) {
        let args: string[] = [];
        if (Array.isArray(obj.args)) {
            args = obj.args.filter((a): a is string => typeof a === 'string').map((a) => a.trim()).filter(Boolean);
        } else if (typeof obj.args === 'string' && obj.args.trim()) {
            args = tokenizeShellLine(obj.args.trim());
        }
        const env = normalizeStringRecord(obj.env);
        const inferredPkg = inferPackageFromArgs(rawCommand, args);
        const baseKey = explicitKey || (typeof obj.name === 'string' ? obj.name : '') || inferredPkg || rawCommand;
        const serverName = deriveSafeSlug(baseKey, 'mcp', `${rawCommand} ${args.join(' ')}`);
        const displayName = typeof obj.name === 'string' && obj.name.trim()
            ? obj.name.trim()
            : prettifyNameFromSlug(explicitKey || inferredPkg || rawCommand);
        return {
            name: displayName,
            serverName,
            description: typeof obj.description === 'string' ? obj.description.trim() : undefined,
            transport: 'stdio',
            command: rawCommand,
            argsText: formatArgsText(args),
            envText: formatKvLines(env, '='),
            secretHints: collectSecretHints(env),
        };
    }

    return null;
}

function tryParseJson(text: string): unknown | null {
    const trimmed = text.trim();
    if (!trimmed) return null;
    try {
        return JSON.parse(trimmed);
    } catch {
        // Support partial snippet like `"fetch": { "command": "uvx", "args": ["mcp-server-fetch"] }`
        if (/^"[^"]+"\s*:\s*\{/.test(trimmed)) {
            try {
                return JSON.parse(`{${trimmed.replace(/,\s*$/, '')}}`);
            } catch {
                return null;
            }
        }
        return null;
    }
}

/**
 * Parses Claude/Cursor/Codex `mcpServers` JSON, VS Code `servers` JSON,
 * `claude mcp add ...` snippets, `npx`/`uvx` commands, or bare HTTP(S) URLs.
 */
export function parseMcpQuickImport(raw: string, zh = true): McpQuickImportResult {
    const cleaned = stripCodeFences(raw);
    if (!cleaned) {
        return { ok: false, candidates: [], error: zh ? '请粘贴 MCP JSON 配置、启动命令或远程 URL' : 'Paste an MCP JSON config, CLI command, or remote URL' };
    }

    // 1. Try JSON (full file, mcpServers wrapper, single server object, or key-value snippet)
    const parsedJson = tryParseJson(cleaned);
    if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
        const record = parsedJson as Record<string, unknown>;
        const mapSource = (
            record.mcpServers && typeof record.mcpServers === 'object' && !Array.isArray(record.mcpServers)
                ? record.mcpServers
                : record.servers && typeof record.servers === 'object' && !Array.isArray(record.servers)
                    ? record.servers
                    : null
        ) as Record<string, unknown> | null;

        const candidates: ParsedMcpCandidate[] = [];
        if (mapSource) {
            for (const [key, val] of Object.entries(mapSource)) {
                if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
                const cand = parseSingleMcpObject(val as Record<string, unknown>, key);
                if (cand) candidates.push(cand);
            }
        } else {
            const direct = parseSingleMcpObject(record);
            if (direct) {
                candidates.push(direct);
            } else {
                // Map of { "serverA": { command/url... }, ... }
                for (const [key, val] of Object.entries(record)) {
                    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
                    const cand = parseSingleMcpObject(val as Record<string, unknown>, key);
                    if (cand) candidates.push(cand);
                }
            }
        }

        if (candidates.length > 0) {
            const first = candidates[0];
            const summary = candidates.length === 1
                ? (zh
                    ? `已识别 ${first.transport.toUpperCase()} MCP「${first.name}」`
                    : `Detected ${first.transport.toUpperCase()} MCP "${first.name}"`)
                : (zh
                    ? `共识别 ${candidates.length} 个 MCP 服务，已填入「${first.name}」，可点击下方标签切换`
                    : `Found ${candidates.length} MCP servers; loaded "${first.name}" (switch below)`);
            return { ok: true, candidates, summary };
        }
        return {
            ok: false,
            candidates: [],
            error: zh
                ? 'JSON 中未找到有效的 url (http/https) 或 command 字段'
                : 'No valid http(s) url or command found in JSON',
        };
    }

    // 2. Bare HTTP(S) URL
    const firstLine = cleaned.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(firstLine) && !/\s/.test(firstLine)) {
        if (!isHttpUrl(firstLine)) {
            return {
                ok: false,
                candidates: [],
                error: zh ? '远程 MCP 地址仅支持 http:// 或 https://' : 'Remote MCP URL must use http:// or https://',
            };
        }
        const cand = parseSingleMcpObject({ url: firstLine });
        if (cand) {
            return {
                ok: true,
                candidates: [cand],
                summary: zh
                    ? `已识别远程 ${cand.transport.toUpperCase()} MCP（${cand.serverName}）`
                    : `Detected remote ${cand.transport.toUpperCase()} MCP (${cand.serverName})`,
            };
        }
    }

    // 3. Shell / CLI command line (`npx ...`, `uvx ...`, `claude mcp add ...`, `KEY=VAL npx ...`)
    const joinedLine = cleaned
        .replace(/\\\r?\n/g, ' ')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))[0] ?? '';
    const withoutPrompt = joinedLine.replace(/^\$\s+/, '');
    const tokens = tokenizeShellLine(withoutPrompt);
    if (tokens.length === 0) {
        return {
            ok: false,
            candidates: [],
            error: zh ? '未能识别粘贴内容，请贴入 mcpServers JSON、npx/uvx 命令或 https:// 地址' : 'Could not recognize input. Paste mcpServers JSON, an npx/uvx command, or an https:// URL.',
        };
    }

    // Handle `claude mcp add [--transport http|sse] <name> [--] <url|cmd ...>`
    if (tokens[0] === 'claude' && tokens[1] === 'mcp' && tokens[2] === 'add') {
        let explicitTransport: string | undefined;
        const env: Record<string, string> = {};
        const headers: Record<string, string> = {};
        const positional: string[] = [];
        let afterDashDash = false;
        const cmdTokens: string[] = [];

        for (let i = 3; i < tokens.length; i += 1) {
            const tk = tokens[i];
            if (afterDashDash) {
                cmdTokens.push(tk);
                continue;
            }
            if (tk === '--') {
                afterDashDash = true;
                continue;
            }
            if ((tk === '--transport' || tk === '-t') && tokens[i + 1]) {
                explicitTransport = tokens[++i].toLowerCase();
                continue;
            }
            if ((tk === '--env' || tk === '-e') && tokens[i + 1]) {
                const pair = tokens[++i];
                const eq = pair.indexOf('=');
                if (eq > 0) env[pair.slice(0, eq)] = pair.slice(eq + 1);
                continue;
            }
            if ((tk === '--header' || tk === '-H') && tokens[i + 1]) {
                const pair = tokens[++i];
                const colon = pair.indexOf(':');
                if (colon > 0) headers[pair.slice(0, colon).trim()] = pair.slice(colon + 1).trim();
                continue;
            }
            if ((tk === '--scope' || tk === '-s') && tokens[i + 1]) {
                i += 1;
                continue;
            }
            if (tk.startsWith('-')) continue;
            positional.push(tk);
        }

        const explicitName = positional[0];
        const target = cmdTokens.length > 0 ? cmdTokens : positional.slice(1);
        const wantsRemote = explicitTransport === 'http'
            || explicitTransport === 'sse'
            || explicitTransport === 'streamable-http'
            || explicitTransport === 'streamable_http';
        if (wantsRemote && (target.length === 0 || !isHttpUrl(target[0]))) {
            return {
                ok: false,
                candidates: [],
                error: zh ? '远程 MCP 地址仅支持 http:// 或 https://' : 'Remote MCP URL must use http:// or https://',
            };
        }
        if (target.length > 0) {
            if (isHttpUrl(target[0])) {
                const cand = parseSingleMcpObject(
                    { url: target[0], transport: explicitTransport, headers },
                    explicitName,
                );
                if (cand) {
                    return {
                        ok: true,
                        candidates: [cand],
                        summary: zh
                            ? `已从 claude mcp add 识别远程 ${cand.transport.toUpperCase()} MCP「${cand.name}」`
                            : `Parsed remote ${cand.transport.toUpperCase()} MCP "${cand.name}" from CLI`,
                    };
                }
            } else {
                const cand = parseSingleMcpObject(
                    { command: target[0], args: target.slice(1), env },
                    explicitName,
                );
                if (cand) {
                    return {
                        ok: true,
                        candidates: [cand],
                        summary: zh
                            ? `已从 claude mcp add 识别本地 Stdio MCP「${cand.name}」`
                            : `Parsed local Stdio MCP "${cand.name}" from CLI`,
                    };
                }
            }
        }
    }

    // Extract leading ENV=VAL tokens
    const env: Record<string, string> = {};
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
        const pair = tokens[idx];
        const eq = pair.indexOf('=');
        env[pair.slice(0, eq)] = pair.slice(eq + 1);
        idx += 1;
    }
    const cmd = tokens[idx];
    const args = tokens.slice(idx + 1);
    const knownRunners = /^(npx|uvx|node|python3?|deno|bunx|bun|pnpm|yarn|docker|uv|tsx|go)$/i;
    if (cmd && (knownRunners.test(cmd) || args.length > 0)) {
        const cand = parseSingleMcpObject({ command: cmd, args, env });
        if (cand) {
            return {
                ok: true,
                candidates: [cand],
                summary: zh
                    ? `已识别本地 Stdio 命令：${cand.command}${cand.argsText ? ` ${cand.argsText}` : ''}`
                    : `Parsed Stdio command: ${cand.command}${cand.argsText ? ` ${cand.argsText}` : ''}`,
            };
        }
    }

    return {
        ok: false,
        candidates: [],
        error: zh
            ? '未能识别格式，支持粘贴 mcpServers JSON、npx/uvx 启动命令或 https:// 远程地址'
            : 'Unrecognized format. Paste mcpServers JSON, an npx/uvx command, or an https:// URL.',
    };
}

export interface ParsedMarkdownCapability {
    name?: string;
    description?: string;
    slug?: string;
    content: string;
    extractedFromFrontmatter: boolean;
}

function unquoteYamlValue(val: string): string {
    const trimmed = val.trim();
    if (
        (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
        || (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
    ) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}

/**
 * Extracts title, description, slug, and markdown body from an imported or pasted
 * SKILL.md / Workflow / Pinned Context document (with optional YAML frontmatter).
 */
export function parseMarkdownCapabilityImport(
    raw: string,
    kind: 'skill' | 'workflow' | 'context',
    filename?: string,
): ParsedMarkdownCapability {
    const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
    if (!normalized) {
        return { content: '', extractedFromFrontmatter: false };
    }

    let fmName: string | undefined;
    let fmDescription: string | undefined;
    let fmSlug: string | undefined;
    let body = normalized;
    let extractedFromFrontmatter = false;

    const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---\s*(?:\n([\s\S]*))?$/);
    if (fmMatch) {
        const fmBlock = fmMatch[1];
        const rest = (fmMatch[2] ?? '').trim();
        for (const line of fmBlock.split('\n')) {
            const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
            if (!kv) continue;
            const key = kv[1].toLowerCase();
            const val = unquoteYamlValue(kv[2]);
            if (!val || val === '|' || val === '>') continue;
            if ((key === 'name' || key === 'title') && !fmName) {
                fmName = val;
            } else if ((key === 'description' || key === 'desc' || key === 'summary') && !fmDescription) {
                fmDescription = val;
            } else if ((key === 'slug' || key === 'command' || key === 'slashcommand' || key === 'id') && !fmSlug) {
                fmSlug = val;
            }
        }
        if (fmName || fmDescription || fmSlug) {
            extractedFromFrontmatter = true;
            // Keep YAML frontmatter intact for SKILL.md loaders; strip for workflows/contexts.
            body = kind === 'skill' ? normalized : (rest || normalized);
        }
    }

    const inspectBody = fmMatch ? (fmMatch[2] ?? '').trim() : normalized;
    const lines = inspectBody.split('\n');
    let headingName: string | undefined;
    let firstSummary: string | undefined;
    let inFence = false;
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (line.startsWith('```')) {
            inFence = !inFence;
            continue;
        }
        if (inFence || !line) continue;
        const h1 = line.match(/^#{1,2}\s+(.+)$/);
        if (h1 && !headingName) {
            headingName = h1[1].replace(/\s+#+$/, '').trim();
            continue;
        }
        if (!firstSummary && !line.startsWith('#') && !line.startsWith('>') && !line.startsWith('|') && !line.startsWith('- ') && !line.startsWith('* ') && !/^\d+\.\s/.test(line)) {
            firstSummary = line.replace(/[*_`]/g, '').slice(0, 140).trim();
            break;
        }
    }

    const baseFile = filename
        ? filename.replace(/^.*[/\\]/, '').replace(/\.(md|markdown|txt)$/i, '').trim()
        : '';
    const usableFileBase = baseFile && !GENERIC_FILENAMES.has(baseFile.toLowerCase()) ? baseFile : undefined;

    const resolvedName = (fmName || headingName || usableFileBase)?.slice(0, 80);
    const resolvedDesc = (fmDescription || firstSummary)?.slice(0, 240);
    const rawSlugSource = fmSlug || usableFileBase || fmName || headingName;
    const resolvedSlug = rawSlugSource ? deriveSafeSlug(rawSlugSource, kind, resolvedName) : undefined;

    return {
        name: resolvedName,
        description: resolvedDesc,
        slug: resolvedSlug,
        content: body,
        extractedFromFrontmatter,
    };
}

export interface WorkflowPlaceholderScan {
    inputs: MarketplaceWorkflowInputSpec[];
    unsupportedPlaceholders: string[];
}

/**
 * Scans a workflow markdown template for `{{variable}}` placeholders matching
 * the server's `renderWorkflow` syntax (`/\{\{([A-Za-z][A-Za-z0-9_-]*)\}\}/g`).
 */
export function extractWorkflowPlaceholders(markdown: string): WorkflowPlaceholderScan {
    const seen = new Set<string>();
    const inputs: MarketplaceWorkflowInputSpec[] = [];
    const unsupportedSeen = new Set<string>();
    const unsupportedPlaceholders: string[] = [];

    const re = /\{\{\s*([^{}\r\n]{1,64}?)\s*\}\}/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(markdown)) !== null) {
        const rawKey = match[1].trim();
        if (!rawKey) continue;
        if (SAFE_FIELD_KEY_RE.test(rawKey)) {
            if (!seen.has(rawKey) && inputs.length < 12) {
                seen.add(rawKey);
                const known = KNOWN_WORKFLOW_INPUT_LABELS[rawKey.toLowerCase()];
                inputs.push({
                    key: rawKey,
                    label: known ? known.label : rawKey,
                    labelEn: known ? known.labelEn : rawKey,
                    placeholder: known ? known.placeholder : undefined,
                    required: true,
                });
            }
        } else if (!unsupportedSeen.has(rawKey) && unsupportedPlaceholders.length < 6) {
            unsupportedSeen.add(rawKey);
            unsupportedPlaceholders.push(rawKey);
        }
    }

    return { inputs, unsupportedPlaceholders };
}

export interface CustomStarterTemplate {
    id: string;
    kind: MarketplaceKind;
    chipLabel: string;
    chipLabelEn: string;
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    slug?: string;
    content?: string;
    contentEn?: string;
    mcp?: {
        serverName: string;
        transport: 'http' | 'sse' | 'stdio';
        url?: string;
        headersText?: string;
        command?: string;
        argsText?: string;
        envText?: string;
    };
}

export const CUSTOM_STARTER_TEMPLATES: Record<MarketplaceKind, CustomStarterTemplate[]> = {
    skill: [
        {
            id: 'tpl-skill-weekly',
            kind: 'skill',
            chipLabel: '周报/汇报整理',
            chipLabelEn: 'Weekly Report',
            name: '周报与阶段汇报整理',
            nameEn: 'Weekly Report Writer',
            description: '将零散工作记录整理为结论先行的周报与下周计划',
            descriptionEn: 'Turn rough notes into an executive-ready weekly update and next-week plan',
            slug: 'weekly-report-writer',
            content: `# 周报与阶段汇报整理

## 使用场景
当用户提供零散进展、聊天记录、提交记录或数据截图，需要整理成周报或阶段汇报时启用。

## 输出结构
1. **本周核心结论**（1-2 句直奔结果，优先给量化指标或关键里程碑）
2. **重点事项进展**（按事项分组，每条标明状态：已完成 / 进行中 / 待确认）
3. **风险与需协调项**（客观说明阻塞点、影响面及建议方案，不夸大）
4. **下周关键计划**（列出 3-5 条可执行交付目标与预期时间节点）

## 风格约束
- 语言克制、客观、简洁，去掉套话与空泛修饰词。
- 缺失的数据或日期标注「待补充」，绝不编造数字。`,
            contentEn: `# Weekly Report Writer

## When to Use
Activate when turning rough notes, commit logs, or metrics into a concise weekly update.

## Structure
1. **Executive Summary** (1-2 sentences highlighting measurable outcomes or milestones)
2. **Key Progress** (grouped by initiative with status: Done / In Progress / Pending)
3. **Risks & Blockers** (objective scope, impact, and proposed mitigation)
4. **Next Week Plan** (3-5 concrete deliverables with target dates)

## Style Guardrails
- Keep language calm, direct, and factual; skip filler hype.
- Mark missing numbers as TBD instead of inventing data.`,
        },
        {
            id: 'tpl-skill-meeting',
            kind: 'skill',
            chipLabel: '会议纪要与行动项',
            chipLabelEn: 'Meeting Minutes',
            name: '会议纪要与行动项提取',
            nameEn: 'Meeting Minutes & Actions',
            description: '从会议转写或笔记中提炼结论、分工负责人与截止时间',
            descriptionEn: 'Extract decisions, owners, deadlines, and open questions from meeting notes',
            slug: 'meeting-minutes-action',
            content: `# 会议纪要与行动项提取

## 处理步骤
1. 先输出 **核心结论（已拍板）**，最多 5 条。
2. 输出 **行动项表格**：列包含「事项」「负责人」「截止时间」「验收标准」。
3. 单独列出 **待确认与分歧点**，标明需要哪位干系人拍板。
4. 保留原始人名、项目名与关键数字，不擅自改写业务术语。`,
            contentEn: `# Meeting Minutes & Actions

## Steps
1. Summarize **Agreed Decisions** first (up to 5 bullets).
2. Output an **Action Items table** with columns: Task, Owner, Due Date, Acceptance Criteria.
3. List **Open Questions & Disagreements** with who needs to decide.
4. Preserve exact names, metrics, and domain terminology.`,
        },
        {
            id: 'tpl-skill-triage',
            kind: 'skill',
            chipLabel: '报错与接口排查',
            chipLabelEn: 'Bug & API Triage',
            name: '报错与接口问题排查清单',
            nameEn: 'Bug & API Triage Checklist',
            description: '按复现路径、根因定位、影响面与回归验证结构化排错',
            descriptionEn: 'Structured root-cause triage covering repro, impact, minimal fix, and verification',
            slug: 'api-bug-triage',
            content: `# 报错与接口问题排查清单

## 排查顺序
1. **复现条件与输入**：明确环境、请求参数、账号角色与必现/偶现频率。
2. **直接报错与调用链**：定位首条异常堆栈、状态码或超时节点，不凭猜测下结论。
3. **影响范围评估**：确认影响接口、数据一致性及是否需要回滚或止损。
4. **最小修复与验证**：给出改动最小的修复方案、边界用例与回归验证步骤。`,
            contentEn: `# Bug & API Triage Checklist

## Sequence
1. **Repro & Inputs**: environment, request payload, user role, and reproducibility.
2. **Root Cause Trace**: pinpoint the first failing stack frame, HTTP status, or timeout without guessing.
3. **Blast Radius**: identify affected endpoints, data integrity risks, and rollback options.
4. **Minimal Fix & Verification**: propose the smallest safe fix with edge-case regression checks.`,
        },
    ],
    mcp: [
        {
            id: 'tpl-mcp-fetch',
            kind: 'mcp',
            chipLabel: 'Fetch 网页读取 (UVX)',
            chipLabelEn: 'Fetch Web (UVX)',
            name: 'Fetch 网页正文抓取',
            nameEn: 'Web Fetch MCP',
            description: '通过官方 uvx mcp-server-fetch 抓取网页并转为 Markdown，无需密钥',
            descriptionEn: 'Fetch web pages as clean Markdown via uvx mcp-server-fetch (no API key needed)',
            mcp: {
                serverName: 'mcp-fetch',
                transport: 'stdio',
                command: 'uvx',
                argsText: 'mcp-server-fetch',
            },
        },
        {
            id: 'tpl-mcp-memory',
            kind: 'mcp',
            chipLabel: '本地知识图谱 (NPX)',
            chipLabelEn: 'Local Memory (NPX)',
            name: '轻量本地记忆图谱',
            nameEn: 'Local Memory Graph MCP',
            description: '通过官方 npx memory MCP 在工作区内维护实体与关系记录',
            descriptionEn: 'Maintain lightweight entity-relation memory via official npx memory MCP',
            mcp: {
                serverName: 'local-memory',
                transport: 'stdio',
                command: 'npx',
                argsText: '-y @modelcontextprotocol/server-memory',
            },
        },
        {
            id: 'tpl-mcp-http',
            kind: 'mcp',
            chipLabel: '远程 HTTP MCP',
            chipLabelEn: 'Remote HTTP MCP',
            name: '自定义远程 HTTP MCP',
            nameEn: 'Custom Remote HTTP MCP',
            description: '接入企业内部或第三方 Streamable HTTP MCP 接口，鉴权头自动加密存储',
            descriptionEn: 'Connect to an internal or SaaS Streamable HTTP MCP endpoint with encrypted auth headers',
            mcp: {
                serverName: 'custom-http-mcp',
                transport: 'http',
                url: 'https://your-mcp-server.example.com/mcp',
                headersText: 'Authorization: Bearer ${secret:API_TOKEN}',
            },
        },
    ],
    workflow: [
        {
            id: 'tpl-wf-prd',
            kind: 'workflow',
            chipLabel: '需求快速评审',
            chipLabelEn: 'Quick PRD Review',
            name: '需求快速评审',
            nameEn: 'Quick PRD Review',
            description: '按目标闭环、异常分支、研发风险与验收标准评审需求文档',
            descriptionEn: 'Review a PRD for goal clarity, edge cases, engineering risks, and acceptance criteria',
            slug: 'quick-prd-review',
            content: `请对以下需求进行评审：
- 需求文档 / 内容：{{doc_link}}
- 重点关注方向：{{focus}}

请按以下维度输出结构化结论：
1. **目标与范围检查**：是否存在目标不清、口径矛盾或范围膨胀。
2. **遗漏的异常流与权限边界**：空态、并发、失败重试、角色越权。
3. **研发与测试风险**：数据迁移、性能瓶颈、外部依赖与回滚策略。
4. **可执行改进建议**：按 P0（阻塞研发）/ P1（建议补充）/ P2（优化项）分级。`,
            contentEn: `Please review the following product requirement:
- Spec / Content: {{doc_link}}
- Focus Areas: {{focus}}

Provide a structured review covering:
1. **Goals & Scope**: ambiguities, contradictions, or scope creep.
2. **Missing Edge Cases & Permissions**: empty states, concurrency, retries, access control.
3. **Engineering & QA Risks**: schema changes, performance, external dependencies, rollback.
4. **Actionable Recommendations**: prioritized into P0 (blocker), P1 (important), and P2 (nice-to-have).`,
        },
        {
            id: 'tpl-wf-campaign',
            kind: 'workflow',
            chipLabel: '活动数据复盘',
            chipLabelEn: 'Campaign Retro',
            name: '活动效果复盘报告',
            nameEn: 'Campaign Retro Report',
            description: '围绕转化漏斗、归因拆解与下次动作生成活动复盘',
            descriptionEn: 'Generate funnel analysis, attribution breakdown, and next-step actions for a campaign',
            slug: 'quick-campaign-retro',
            content: `请基于以下信息输出一份客观精炼的活动复盘：
- 活动名称与周期：{{campaign_name}}
- 核心数据表现：{{metrics}}

输出要求：
1. **一句话结论**（是否达标及最核心变化）。
2. **漏斗拆解与归因**（找出贡献最大与流失最明显的环节）。
3. **可复用经验 vs 问题清单**（每条附具体证据，不空谈）。
4. **下期优化动作**（明确优先级、预期提升与验证方式）。`,
            contentEn: `Produce a concise, data-driven retrospective for this campaign:
- Campaign & Period: {{campaign_name}}
- Core Metrics: {{metrics}}

Include:
1. **Bottom-line Verdict** (goal attainment and headline shift).
2. **Funnel & Attribution Breakdown** (biggest win and sharpest drop-off).
3. **What Worked vs What Missed** (evidence-backed bullets).
4. **Next Iteration Actions** (prioritized with expected impact and measurement).`,
        },
        {
            id: 'tpl-wf-release',
            kind: 'workflow',
            chipLabel: '发版上线检查',
            chipLabelEn: 'Release Precheck',
            name: '上线前风险自查清单',
            nameEn: 'Release Precheck',
            description: '上线前核对配置、数据库变更、灰度验证与回滚预案',
            descriptionEn: 'Pre-release checklist for configs, migrations, smoke tests, and rollback readiness',
            slug: 'release-precheck',
            content: `请为以下发布生成上线前检查与回归清单：
- 服务 / 项目：{{service_name}}
- 本次变更范围：{{change_scope}}

请逐项输出：
1. **配置 / 密钥 / 数据库变更核对**（兼容性与回滚可行性）。
2. **核心主流程与边界回归用例**（按 P0/P1 标注）。
3. **灰度发布与监控观测指标**（重点看哪些报错、延迟和业务指标）。
4. **一键回滚步骤与止损触发条件**。`,
            contentEn: `Generate a pre-release verification and rollback checklist for:
- Service / Project: {{service_name}}
- Change Scope: {{change_scope}}

Cover:
1. **Config, Secrets & Migration Check** (backward compatibility and reversibility).
2. **Core & Edge-Case Smoke Cases** (prioritized P0/P1).
3. **Rollout & Telemetry Watchlist** (error rates, latency, key business metrics).
4. **Rollback Procedure & Abort Thresholds**.`,
        },
    ],
    context: [
        {
            id: 'tpl-ctx-style',
            kind: 'context',
            chipLabel: '团队沟通与输出风格',
            chipLabelEn: 'Team Output Style',
            name: '团队沟通与输出风格约定',
            nameEn: 'Team Output Style Guide',
            description: '要求所有回复结论先行、客观简洁、禁止空泛营销腔',
            descriptionEn: 'Keep replies concise, structured, conclusion-first, and free of filler hype',
            slug: 'team-output-style',
            content: `# 团队沟通与输出风格约定
- **结论先行**：首段直接给答案、风险或建议，再展开依据。
- **克制客观**：避免感叹号堆砌与空泛营销词；不确定处明确写清假设与待验证项。
- **结构清晰**：优先使用简短条目与 Markdown 表格，方便直接转发团队或文档归档。`,
            contentEn: `# Team Output Style Guide
- **Conclusion First**: lead with the direct answer, risk, or recommendation before details.
- **Calm & Factual**: avoid hype and filler; explicitly flag assumptions or unverified items.
- **Scannable Format**: prefer concise bullets and Markdown tables ready to share.`,
        },
        {
            id: 'tpl-ctx-code',
            kind: 'context',
            chipLabel: '代码与接口约定',
            chipLabelEn: 'Code Conventions',
            name: '代码与接口开发约定',
            nameEn: 'Code & API Conventions',
            description: '固定注入命名规范、向后兼容、错误处理与最小改动原则',
            descriptionEn: 'Inject naming rules, backward compatibility, error handling, and minimal-diff discipline',
            slug: 'team-code-conventions',
            content: `# 代码与接口开发约定
- **向后兼容**：新增接口字段默认可选，禁止未协商直接删改已有返回字段含义。
- **显式错误**：校验失败返回明确错误码与可读提示，禁止吞掉异常或返回模糊 500。
- **最小改动**：修复 bug 时只改相关路径，补充对应单元测试后再交付。`,
            contentEn: `# Code & API Conventions
- **Backward Compatibility**: additive optional fields only; never break existing response contracts silently.
- **Explicit Errors**: validate inputs early with clear error codes and messages; never swallow exceptions.
- **Minimal Diff**: scope fixes tightly and add targeted regression tests before shipping.`,
        },
        {
            id: 'tpl-ctx-glossary',
            kind: 'context',
            chipLabel: '产品业务术语表',
            chipLabelEn: 'Domain Glossary',
            name: '产品核心术语与口径表',
            nameEn: 'Product Domain Glossary',
            description: '统一团队对关键业务名词、指标口径与角色称呼的理解',
            descriptionEn: 'Standardize key domain terms, metric definitions, and user role names across sessions',
            slug: 'product-glossary',
            content: `# 产品核心术语与口径表

| 术语 | 含义与统计口径 | 注意事项 |
| --- | --- | --- |
| 日活 (DAU) | 当日至少完成 1 次有效业务动作的去重用户数 | 不含内部测试账号 |
| 留存率 | 次日/7日再次触发有效动作的用户占比 | 统一按自然日 UTC+8 口径 |
| 主账号 / 成员账号 | 按空间角色区分管理权限与普通使用权限 | 涉及权限时先确认当前角色 |`,
            contentEn: `# Product Domain Glossary

| Term | Definition | Notes |
| --- | --- | --- |
| DAU | Unique users completing >=1 core action per day | Exclude internal QA accounts |
| Retention | Share of cohort returning on Day 1 / Day 7 | Measured by calendar day |
| Admin / Member | Role-based capability boundary in workspace | Confirm actor role before privileged ops |`,
        },
    ],
};
