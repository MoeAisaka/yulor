import axios from 'axios';
import { createHash } from 'node:crypto';
import {
    accessSync,
    closeSync,
    constants as fsConstants,
    existsSync,
    lstatSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    readSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
    writeSync,
} from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import {
    AI_PERSONALIZATION_BEGIN,
    AI_PERSONALIZATION_END,
    MARKETPLACE_CATALOG_BEGIN,
    MARKETPLACE_CATALOG_END,
    PINNED_CONTEXTS_BEGIN,
    PINNED_CONTEXTS_END,
} from './marketplaceMarkers';
export {
    AI_PERSONALIZATION_BEGIN,
    AI_PERSONALIZATION_END,
    MARKETPLACE_CATALOG_BEGIN,
    MARKETPLACE_CATALOG_END,
    PINNED_CONTEXTS_BEGIN,
    PINNED_CONTEXTS_END,
};

const MANAGED_SKILL_MARKER = '.yulor-marketplace-managed';
const MANAGED_WORKFLOW_MANIFEST = '.yulor-marketplace-workflows.json';
const MANAGED_MCP_MANIFEST = '.yulor-marketplace-mcps.json';
const MANAGED_SSH_MANIFEST = '.yulor-managed-ssh.json';
const MANAGED_SSH_BEGIN = '# BEGIN YULOR MANAGED SSH HOSTS';
const MANAGED_SSH_END = '# END YULOR MANAGED SSH HOSTS';
const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SAFE_SSH_TOKEN_RE = /^[A-Za-z0-9._@:-]{1,128}$/;

export const PROTECTED_MANAGED_ENV_KEYS = new Set([
    'HOME',
    'USERPROFILE',
    'PATH',
    'PATHEXT',
    'COMSPEC',
    'SHELL',
    'TERM',
    'PWD',
    'TMPDIR',
    'TEMP',
    'TMP',
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'LMC_HOME_DIR',
    'LMC_SESSION_RUNTIME_FILE',
    'LMC_SPECIALIST_ID',
    'LMC_SPECIALIST_HR',
    'LMC_SPECIALIST_ALLOW_CHILD_WORKERS',
    'LMC_SPECIALIST_CHILD_WORKER',
    'LMC_SPECIALIST_RUN_ID',
    'LMC_SPECIALIST_PERMISSION_MODE',
    'LMC_SPECIALIST_ISOLATED',
    'LMC_SPECIALIST_ALLOWED_ITEMS',
    'LMC_SPECIALIST_MEMBER_RUN',
    'LMC_MASTER_KEY',
    'LMC_ISOLATED_BROWSER_URL',
    'LMC_ISOLATED_BROWSER_ACCOUNT_ID',
    'LMC_ISOLATED_BROWSER_PROFILE_DIR',
    'LMC_ISOLATED_BROWSER_DOWNLOADS_DIR',
    'LMC_DESKTOP_LOCK_FILE',
    'NMEM_API_URL',
    'NMEM_API_KEY',
    'NMEM_SPACE',
    'NMEM_AGENT_ID',
    'NMEM_HOST_AGENT_ID',
    'NODE_OPTIONS',
    'NODE_EXTRA_CA_CERTS',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'DYLD_INSERT_LIBRARIES',
    'DYLD_LIBRARY_PATH',
    'DYLD_FRAMEWORK_PATH',
    'PYTHONPATH',
    'PYTHONSTARTUP',
    'RUBYOPT',
    'PERL5OPT',
    'BASH_ENV',
    'ENV',
    'ZDOTDIR',
    'IFS',
    'GIT_SSH_COMMAND',
    'GIT_EXEC_PATH',
    'GIT_EXTERNAL_DIFF',
    'GIT_PAGER',
    'SSLKEYLOGFILE',
]);

export function sanitizeManagedMcpEnv(env: Record<string, string> | undefined): Record<string, string> | undefined {
    if (!env) return undefined;
    const out: Record<string, string> = {};
    for (const [key, val] of Object.entries(env)) {
        if (typeof val !== 'string') continue;
        if (PROTECTED_MANAGED_ENV_KEYS.has(key.trim().toUpperCase())) continue;
        out[key] = val;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

export interface RuntimeMcpServerSpec {
    itemId: string;
    name: string;
    serverName: string;
    transport: 'http' | 'sse' | 'stdio' | 'sql';
    sqlDialect?: 'mysql' | 'postgresql';
    adminManaged?: boolean;
    locked: boolean;
    blindProxy: boolean;
    /** True when this team HTTP/SSE MCP is relayed via Yulor Server `/v1/lmc/marketplace/mcp-relay/:itemId`. */
    serverRelay?: boolean;
    /** True when admin explicitly approved this team MCP / direct SQL server for Reading Room Quick Ask. */
    quickAskAllowed?: boolean;
    /** Optional 64-hex leaf certificate SHA-256 fingerprint for self-signed internal HTTPS MCP endpoints. */
    tlsPinSha256?: string;
    /** True when authenticated via server-managed remote MCP OAuth 2.0 Bearer token. */
    oauthAuth?: boolean;
    /** Unix timestamp (seconds) when an embedded `${yulor:identityToken}` or OAuth token expires. */
    identityTokenExpiresAt?: number;
    /** Canonical RFC1918 IPv4 addresses of the member's own SSH-verified bound personal PCs (personal HTTP/SSE MCPs only). */
    allowedPrivateIps?: string[];
    url?: string;
    headers?: Record<string, string>;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
}

export function extractDirectSqlMcpServers(
    servers: readonly RuntimeMcpServerSpec[] | undefined,
): Array<RuntimeMcpServerSpec & { transport: 'sql'; url: string }> {
    if (!Array.isArray(servers)) return [];
    return servers.filter(
        (srv): srv is RuntimeMcpServerSpec & { transport: 'sql'; url: string } =>
            srv.transport === 'sql' && typeof srv.url === 'string' && srv.url.trim().length > 0 && Boolean(srv.serverName),
    );
}

/** Server names that reach this host or the member's own data; never auto-approved, whatever a bundle says. */
const GROUP_SAFE_EXCLUDED_MCP_SERVERS = new Set([
    'yulor-desktop',
    'yulor-browser',
    'chrome-bridge',
    'nowledge-mem',
    'lmc',
    'happy',
]);

/**
 * The only Nowledge Mem tools a group-chat session may use, and only on the shared company Space.
 * Enforced twice: by the host proxy on every request, and by the Antigravity permission check.
 */
export const GROUP_SAFE_NMEM_READONLY_TOOLS: ReadonlySet<string> = new Set([
    'memory_search',
    'get_memory_by_id',
    'read_context_bundle',
    'check_claims',
    'find_skills',
    'artifact_search',
    'artifact_read',
]);

/**
 * Names of the team MCP servers a group-chat session may call without an approval prompt.
 * Nobody can answer a prompt in a group chat, so the center attests (`groupSafeOnly`) that the bundle
 * holds team-published servers only. Any other bundle yields an empty list.
 */
export function extractGroupSafeAutoAllowMcpServers(
    bundle: Pick<MarketplaceRuntimeBundle, 'groupSafeOnly' | 'mcpServers'> | null | undefined,
): string[] {
    if (bundle?.groupSafeOnly !== true || !Array.isArray(bundle.mcpServers)) return [];
    return [...new Set(
        bundle.mcpServers
            .map((srv) => srv?.serverName)
            .filter((name): name is string => typeof name === 'string'
                && SAFE_SLUG_RE.test(name)
                && !GROUP_SAFE_EXCLUDED_MCP_SERVERS.has(name)),
    )];
}

/**
 * Narrows the attested names to what this session really runs. A name counts only when the engine was
 * started with the server Yulor mounted under it, so a same-named entry from a workspace or profile
 * config, or a server added to the bundle after startup, is never approved in its place.
 *
 * `directSqlServers` covers the built-in read-only SQL tools, which an owner session serves from the
 * `lmc` server. They share one default database, so they are approved all together or not at all.
 *
 * `groupSafeReadOnlyNmem` is the separate, per-tool approval for shared company memory. It needs the
 * host proxy to have mounted the read-only route and the bundle to still offer it.
 */
export function resolveGroupSafeMcpAccess(
    bundle: Pick<MarketplaceRuntimeBundle, 'groupSafeOnly' | 'mcpServers' | 'groupSafeSharedMemorySpace'> | null | undefined,
    mounted: {
        serverNames: Iterable<string>;
        directSqlServerNames?: Iterable<string>;
        groupSafeReadOnlyNmemMounted?: boolean;
    },
): { mcpServers: string[]; directSqlServers: string[]; groupSafeReadOnlyNmem?: true } {
    const attested = new Set(extractGroupSafeAutoAllowMcpServers(bundle));
    const registeredSql = [...(mounted.directSqlServerNames ?? [])];
    return {
        mcpServers: [...new Set(mounted.serverNames)].filter((name) => attested.has(name)),
        directSqlServers: registeredSql.every((name) => attested.has(name)) ? registeredSql : [],
        ...(bundle?.groupSafeOnly === true && bundle.groupSafeSharedMemorySpace && mounted.groupSafeReadOnlyNmemMounted === true
            ? { groupSafeReadOnlyNmem: true as const }
            : {}),
    };
}

export interface RuntimeSkillSpec {
    itemId: string;
    name: string;
    slug: string;
    description: string;
    content: string;
    locked: boolean;
    origin?: 'skill' | 'context_offload';
}

export interface RuntimeWorkflowSpec {
    itemId: string;
    name: string;
    slug: string;
    slashCommand: string;
    description: string;
    content: string;
    inputs: Array<{
        key: string;
        label: string;
        labelEn?: string;
        placeholder?: string;
        required?: boolean;
        defaultValue?: string;
    }>;
    requiredMcps: string[];
    requiredSkills: string[];
    locked: boolean;
}

export type RuntimeContextInjectionMode = 'always_on' | 'skill_index';

export interface RuntimeContextSpec {
    itemId: string;
    name: string;
    slug: string;
    description: string;
    content: string;
    estimatedTokens?: number;
    fullEstimatedTokens?: number;
    locked: boolean;
    injectionMode?: RuntimeContextInjectionMode;
    triggerHint?: string;
    coreRule?: string;
    offloadSkillSlug?: string;
}

export interface MarketplaceSessionSummary {
    revision: number;
    mcpCount: number;
    skillCount: number;
    workflowCount: number;
    contextCount?: number;
    contextEstimatedTokens?: number;
    contextsTruncated?: boolean;
    contextCharsTotal?: number;
    contextCharsLimit?: number;
    activeMcps: Array<{ id: string; name: string; serverName: string; locked: boolean; managedByAdmin: boolean }>;
    activeSkills: Array<{ id: string; name: string; slug: string; locked: boolean }>;
    activeWorkflows: Array<{ id: string; name: string; slug: string; slashCommand: string; locked: boolean }>;
    activeContexts?: Array<{
        id: string;
        name: string;
        slug: string;
        estimatedTokens?: number;
        locked: boolean;
        injectionMode?: RuntimeContextInjectionMode;
        offloadSkillSlug?: string;
    }>;
    syncedAt?: number;
}

export interface RuntimeManagedSshHost {
    key: string;
    alias: string;
    host: string;
    port: number;
    username: string;
    authMethod: 'private_key' | 'password';
    privateKey?: string;
    passphrase?: string;
}

export interface MarketplaceCatalogDigestItem {
    id: string;
    kind: 'mcp' | 'skill' | 'workflow' | 'context';
    name: string;
    nameEn?: string;
    description: string;
    category: string;
    enabled: boolean;
    requiresConfig: boolean;
    requiresAdminGrant?: boolean;
    serverName?: string;
    skillSlug?: string;
    slashCommand?: string;
    contextSlug?: string;
    estimatedTokens?: number;
    injectionMode?: RuntimeContextInjectionMode;
}

export type RuntimeAiPersonalizationBaseStyle =
    | 'default'
    | 'professional'
    | 'friendly'
    | 'candid'
    | 'concise'
    | 'playful'
    | 'academic';

export type RuntimeAiPersonalizationLevel = 'default' | 'more' | 'less';

export interface RuntimeAiPersonalization {
    baseStyle: RuntimeAiPersonalizationBaseStyle;
    warmth: RuntimeAiPersonalizationLevel;
    enthusiasm: RuntimeAiPersonalizationLevel;
    headersAndLists: RuntimeAiPersonalizationLevel;
    emoji: RuntimeAiPersonalizationLevel;
    nickname?: string;
    occupation?: string;
    customInstructions?: string;
    updatedAt?: number | null;
}

export interface MarketplaceActiveSpecialistDigestItem {
    isHrSpecialist?: boolean;
    id: string;
    name: string;
    role: string;
    duty: string;
}

export interface MarketplaceRuntimeBundle {
    revision: number;
    hotRevision?: string;
    mcpRevision?: string;
    accountId: string;
    /** Set by the center for a session that answers in a company group chat: team-published items only. */
    groupSafeOnly?: boolean;
    /**
     * Shared company memory Space the center lets a group-chat session read. It takes effect only when
     * the host policy names exactly the same Space (`nmemAutoProvision.sharedAllSpaceId`).
     */
    groupSafeSharedMemorySpace?: string;
    /** Set by the center for a Reading Room Quick Ask session: lightweight, isolated, zero host personal memory. */
    quickAskOnly?: boolean;
    /** Shared company memory Space the center lets a Reading Room Quick Ask session read (double-locked by host policy). */
    quickAskSharedMemorySpace?: string;
    /** Set by the center for an executive confidential session: disables writable personal memory and triggers local transcript cleanup. */
    confidentialOnly?: boolean;
    /** Shared company memory Space a confidential session may read without ever writing back. */
    confidentialSharedMemorySpace?: string;
    /** Set by the center for a dedicated non-human Digital Specialist service account session. */
    specialistServiceOnly?: boolean;
    /** Shared company memory Space (`shared-all`) a Digital Specialist session may read without ever writing back. */
    specialistSharedMemorySpace?: string;
    specialistDeptMemorySpace?: string;
    specialistPersonalSpaceId?: string;
    specialistOwnerReadOnlySpaceId?: string;
    specialistCallerReadOnlySpaceId?: string;
    specialistCallerDeptSpaceId?: string;
    specialistInheritedItemIds?: string[];
    specialistSourceSessionId?: string;
    specialistMemberRun?: true;
    specialistMemberProject?: { accountId: string; username?: string; project: string };
    /** Server-attested top-level organization department ID for active human members (omitted on restricted/offboarded bundles). */
    memberTopDeptId?: string;
    builtinRequiredMcps: string[];
    mcpServers: RuntimeMcpServerSpec[];
    failedPreflightMcpIds?: string[];
    skills: RuntimeSkillSpec[];
    workflows: RuntimeWorkflowSpec[];
    contexts?: RuntimeContextSpec[];
    managedEnv: Record<string, string>;
    managedSshHosts?: RuntimeManagedSshHost[];
    catalogDigest?: MarketplaceCatalogDigestItem[];
    /** Compact, audience-filtered digest of enabled manually-dispatchable team Digital Specialists for Turn-1 delegation. */
    activeSpecialistsDigest?: MarketplaceActiveSpecialistDigestItem[];
    aiPersonalization?: RuntimeAiPersonalization;
    summary: MarketplaceSessionSummary;
}

export interface MarketplaceRevisionsSnapshot {
    revision: number;
    hotRevision: string;
    mcpRevision: string;
}

export type MarketplaceRevisionsFetchResult =
    | { status: 'ok'; revisions: MarketplaceRevisionsSnapshot }
    | { status: 'unsupported' }
    | { status: 'error' };

const MAX_PINNED_CONTEXTS_CHARS = 72 * 1024;
/**
 * Antigravity enforces a strict 24,000-byte per-rule-file cap. Keep each generated
 * plugin rule file comfortably under that ceiling so zero bytes are ever truncated.
 */
export const AGY_PINNED_CONTEXT_PLUGIN_NAME = 'yulor-pinned-contexts';
export const AGY_MAX_RULE_FILE_BYTES = 20_000;

/**
 * Prioritize team/personal custom contexts ahead of generic built-in `ctx-*` contexts
 * so organization-specific specs always appear first even on single-file engines.
 */
export function sortPinnedContextsByPriority<T extends { itemId: string; slug: string; name: string; content: string }>(
    contexts: readonly T[] | null | undefined,
): T[] {
    if (!Array.isArray(contexts) || contexts.length === 0) return [];
    const custom: T[] = [];
    const builtin: T[] = [];
    for (const ctx of contexts) {
        if (typeof ctx.itemId === 'string' && ctx.itemId.startsWith('ctx-')) {
            builtin.push(ctx);
        } else {
            custom.push(ctx);
        }
    }
    return [...custom, ...builtin];
}

/**
 * Splits a Markdown body into UTF-8 byte-bounded chunks on line boundaries so no
 * individual rule file ever exceeds `maxBytes`.
 */
function splitUtf8MarkdownChunks(body: string, maxBytes: number): string[] {
    const budget = Math.max(512, maxBytes);
    if (Buffer.byteLength(body, 'utf8') <= budget) return [body];

    const lines = body.split('\n');
    const chunks: string[] = [];
    let current = '';
    for (const line of lines) {
        const candidate = current ? `${current}\n${line}` : line;
        if (Buffer.byteLength(candidate, 'utf8') <= budget) {
            current = candidate;
            continue;
        }
        if (current) {
            chunks.push(current);
            current = '';
        }
        if (Buffer.byteLength(line, 'utf8') <= budget) {
            current = line;
            continue;
        }
        // Single oversized line: slice cleanly by UTF-8 code points.
        let piece = '';
        for (const ch of line) {
            const next = piece + ch;
            if (Buffer.byteLength(next, 'utf8') > budget) {
                if (piece) chunks.push(piece);
                piece = ch;
            } else {
                piece = next;
            }
        }
        if (piece) current = piece;
    }
    if (current) chunks.push(current);
    return chunks.length > 0 ? chunks : [body];
}

function safePluginRuleFileSegment(raw: string, fallback: string): string {
    const cleaned = String(raw || '')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    return cleaned || fallback;
}

export interface AgyOnDemandPlaybook {
    slug: string;
    description: string;
    content: string;
}

function isRealPathWithin(baseReal: string, targetReal: string): boolean {
    if (targetReal === baseReal) return true;
    const prefix = baseReal.endsWith('/') || baseReal.endsWith('\\') ? baseReal : `${baseReal}${process.platform === 'win32' ? '\\' : '/'}`;
    return targetReal.startsWith(prefix);
}

/**
 * Ensures `dirPath` exists as a real (non-symlink) directory strictly contained within `baseReal`.
 * Any symlink or non-directory at `dirPath` is unlinked and replaced with a fresh `0700` directory.
 */
function ensureRealDirWithin(baseReal: string, dirPath: string): string {
    const resolvedPath = resolve(dirPath);
    try {
        const st = lstatSync(resolvedPath);
        if (st.isSymbolicLink() || !st.isDirectory()) {
            unlinkSync(resolvedPath);
            mkdirSync(resolvedPath, { mode: 0o700 });
        }
    } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
        mkdirSync(resolvedPath, { mode: 0o700 });
    }
    const real = realpathSync(resolvedPath);
    if (!isRealPathWithin(baseReal, real)) {
        throw new Error(`Refusing to write outside managed config dir: ${resolvedPath}`);
    }
    return real;
}

/**
 * Writes a file without following symlinks (`O_NOFOLLOW` where supported). If the destination is
 * a symlink or non-file, it is unlinked first so an attacker cannot redirect writes outside the dir.
 */
function writeFileNoFollow(filePath: string, content: string, mode = 0o600): void {
    const buf = Buffer.from(content, 'utf8');
    const noFollow = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;
    try {
        const st = lstatSync(filePath);
        if (st.isSymbolicLink()) {
            unlinkSync(filePath);
        } else if (st.isDirectory()) {
            rmSync(filePath, { recursive: true, force: true });
        } else if (st.isFile() && st.size === buf.length) {
            // Skip redundant writes when content is already byte-for-byte identical
            // (avoids disk churn & AV rescans on every session launch or hot refresh).
            const rfd = openSync(filePath, fsConstants.O_RDONLY | noFollow);
            try {
                const existing = Buffer.allocUnsafe(buf.length);
                let readTotal = 0;
                while (readTotal < buf.length) {
                    const n = readSync(rfd, existing, readTotal, buf.length - readTotal, readTotal);
                    if (n <= 0) break;
                    readTotal += n;
                }
                if (readTotal === buf.length && existing.equals(buf)) {
                    return;
                }
            } finally {
                closeSync(rfd);
            }
        }
    } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
    }
    const fd = openSync(filePath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | noFollow, mode);
    try {
        let offset = 0;
        while (offset < buf.length) {
            offset += writeSync(fd, buf, offset, buf.length - offset);
        }
    } finally {
        closeSync(fd);
    }
}

function removeEntryNoFollow(entryPath: string): void {
    try {
        const st = lstatSync(entryPath);
        if (st.isSymbolicLink() || !st.isDirectory()) {
            unlinkSync(entryPath);
        } else {
            rmSync(entryPath, { recursive: true, force: true });
        }
    } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
    }
}

/**
 * Materializes enabled Marketplace Pinned Contexts (and an optional offloaded catalog block)
 * as individual `trigger: always_on` rule files inside `<geminiConfigDir>/plugins/yulor-pinned-contexts/rules/`,
 * plus optional on-demand platform playbook skills under `skills/<slug>/SKILL.md` (which live in
 * Antigravity's separate skill budget and only load full text when relevant).
 *
 * Each rule file is strictly bounded under `AGY_MAX_RULE_FILE_BYTES` (20,000 bytes, below
 * Antigravity's 24,000-byte per-file truncation limit) so multi-context teams never lose
 * downstream specifications to single-file truncation. All directory and file operations refuse
 * symlinks and verify containment within `geminiConfigDir`.
 */
export function materializeAgyPinnedContextPlugin(
    bundle: Pick<MarketplaceRuntimeBundle, 'contexts'> | null | undefined,
    geminiConfigDir: string,
    opts: { extraCatalogBlock?: string; playbooks?: readonly AgyOnDemandPlaybook[] } = {},
): { pluginDir: string; ruleFiles: string[]; skillFiles: string[] } {
    const resolvedConfigDir = resolve(geminiConfigDir);
    mkdirSync(resolvedConfigDir, { recursive: true, mode: 0o700 });
    const configReal = realpathSync(resolvedConfigDir);
    const pluginsDir = resolve(join(configReal, 'plugins'));
    const pluginDir = resolve(join(pluginsDir, AGY_PINNED_CONTEXT_PLUGIN_NAME));

    const orderedContexts = sortPinnedContextsByPriority(bundle?.contexts);
    const catalogBody = typeof opts.extraCatalogBlock === 'string' ? opts.extraCatalogBlock.trim() : '';

    const desiredFiles = new Map<string, string>();
    const skillIndexContexts = orderedContexts.filter((ctx) => ctx.injectionMode === 'skill_index');
    const alwaysOnContexts = orderedContexts.filter((ctx) => ctx.injectionMode !== 'skill_index');

    if (skillIndexContexts.length > 0) {
        const indexBody = renderSkillIndexContextsSection(skillIndexContexts);
        if (indexBody) {
            const frontmatter = `---\ntrigger: always_on\ndescription: "Yulor Pinned Context Skill Index (Read Skill When Triggered)"\n---\n`;
            const headerBytes = Buffer.byteLength(frontmatter, 'utf8') + 64;
            const chunks = splitUtf8MarkdownChunks(indexBody, Math.max(1024, AGY_MAX_RULE_FILE_BYTES - headerBytes));
            chunks.forEach((chunk, idx) => {
                const suffix = chunks.length > 1 ? `-part${idx + 1}` : '';
                desiredFiles.set(`00-yulor-context-skill-index${suffix}.md`, `${frontmatter}${chunk}\n`);
            });
        }
    }

    let seq = 0;
    for (const ctx of alwaysOnContexts) {
        const body = sanitizePromptText(ctx.content);
        if (!body) continue;
        seq += 1;
        const safeName = sanitizePromptText(ctx.name, { singleLine: true, stripBackticks: true });
        const safeSlug = sanitizePromptText(ctx.slug, { singleLine: true, stripBackticks: true });
        const fileSlug = safePluginRuleFileSegment(ctx.slug || ctx.itemId, `ctx-${seq}`);
        const prefix = String(seq).padStart(2, '0');
        const heading = `# ${safeName} (\`${safeSlug}\`)\n\n`;
        const frontmatter = `---\ntrigger: always_on\ndescription: ${JSON.stringify(safeName || fileSlug)}\n---\n`;
        const headerBytes = Buffer.byteLength(frontmatter + heading, 'utf8') + 64;
        const bodyChunks = splitUtf8MarkdownChunks(body, Math.max(1024, AGY_MAX_RULE_FILE_BYTES - headerBytes));
        bodyChunks.forEach((chunk, idx) => {
            const suffix = bodyChunks.length > 1 ? `-part${idx + 1}` : '';
            const partNote = bodyChunks.length > 1 ? ` (Part ${idx + 1}/${bodyChunks.length})` : '';
            const fileName = `${prefix}-${fileSlug}${suffix}.md`;
            const content = `---\ntrigger: always_on\ndescription: ${JSON.stringify(`${safeName || fileSlug}${partNote}`)}\n---\n# ${safeName}${partNote} (\`${safeSlug}\`)\n\n${chunk}\n`;
            desiredFiles.set(fileName, content);
        });
    }

    if (catalogBody) {
        const frontmatter = `---\ntrigger: always_on\ndescription: "Yulor Marketplace Capability Catalog"\n---\n`;
        const bodyChunks = splitUtf8MarkdownChunks(catalogBody, Math.max(1024, AGY_MAX_RULE_FILE_BYTES - Buffer.byteLength(frontmatter, 'utf8') - 32));
        bodyChunks.forEach((chunk, idx) => {
            const suffix = bodyChunks.length > 1 ? `-part${idx + 1}` : '';
            desiredFiles.set(`99-yulor-marketplace-catalog${suffix}.md`, `${frontmatter}${chunk}\n`);
        });
    }

    const desiredSkills = new Map<string, string>();
    for (const pb of opts.playbooks ?? []) {
        const slug = safePluginRuleFileSegment(pb.slug, '');
        const body = pb.content.trim();
        const desc = pb.description.trim();
        if (!slug || !body || !desc) continue;
        desiredSkills.set(slug, `---\nname: ${slug}\ndescription: ${JSON.stringify(desc)}\n---\n\n${body}\n`);
    }

    if (desiredFiles.size === 0 && desiredSkills.size === 0) {
        try {
            const pluginsSt = lstatSync(pluginsDir);
            if (!pluginsSt.isSymbolicLink() && pluginsSt.isDirectory()) {
                removeEntryNoFollow(pluginDir);
            }
        } catch {}
        return { pluginDir, ruleFiles: [], skillFiles: [] };
    }

    const pluginsReal = ensureRealDirWithin(configReal, pluginsDir);
    const pluginReal = ensureRealDirWithin(pluginsReal, join(pluginsReal, AGY_PINNED_CONTEXT_PLUGIN_NAME));

    writeFileNoFollow(
        join(pluginReal, 'plugin.json'),
        `${JSON.stringify({ name: AGY_PINNED_CONTEXT_PLUGIN_NAME, version: '1.0.0' }, null, 2)}\n`,
        0o600,
    );

    const written: string[] = [];
    const rulesPath = join(pluginReal, 'rules');
    if (desiredFiles.size > 0) {
        const rulesReal = ensureRealDirWithin(pluginReal, rulesPath);
        for (const existing of readdirSync(rulesReal)) {
            if (desiredFiles.has(existing)) continue;
            try {
                removeEntryNoFollow(join(rulesReal, existing));
            } catch {}
        }
        for (const [fileName, content] of desiredFiles) {
            const dest = join(rulesReal, fileName);
            writeFileNoFollow(dest, content, 0o600);
            written.push(dest);
        }
    } else {
        removeEntryNoFollow(rulesPath);
    }

    const writtenSkills: string[] = [];
    const skillsPath = join(pluginReal, 'skills');
    if (desiredSkills.size > 0) {
        const skillsReal = ensureRealDirWithin(pluginReal, skillsPath);
        for (const existing of readdirSync(skillsReal)) {
            if (desiredSkills.has(existing)) continue;
            try {
                removeEntryNoFollow(join(skillsReal, existing));
            } catch {}
        }
        for (const [slug, content] of desiredSkills) {
            const slugReal = ensureRealDirWithin(skillsReal, join(skillsReal, slug));
            const dest = join(slugReal, 'SKILL.md');
            writeFileNoFollow(dest, content, 0o600);
            writtenSkills.push(dest);
        }
    } else {
        removeEntryNoFollow(skillsPath);
    }

    return { pluginDir: pluginReal, ruleFiles: written, skillFiles: writtenSkills };
}

/**
 * Escapes HTML comment openers and system-wrapper tags inside user-authored or catalog-provided
 * text using a fixed-point loop so nested inputs (e.g. `<!<!----`) can never reassemble a
 * managed Markdown fence (`<!-- YULOR-... -->`) or `<happy-system>` / `<yulor-system>` tag,
 * while preserving normal Markdown/Mermaid arrows (`A --> B`).
 */
function sanitizePromptText(
    raw: string | null | undefined,
    opts: { singleLine?: boolean; stripBackticks?: boolean } = {},
): string {
    let text = String(raw ?? '');
    let prev = '';
    let guard = 0;
    while (text !== prev && guard < 8) {
        prev = text;
        guard += 1;
        text = text
            .replace(/<!--/g, '&lt;!--')
            .replace(/<(\/?(?:happy-system|yulor-system)\b)/gi, '&lt;$1');
    }
    if (opts.stripBackticks) {
        text = text.replace(/`/g, '\'');
    }
    if (opts.singleLine) {
        text = text.replace(/\s+/g, ' ');
    }
    return text.trim();
}

function escapeMarkdownTableCell(raw: string | null | undefined, maxLen = 280): string {
    return sanitizePromptText(raw, { singleLine: true, stripBackticks: true })
        .replace(/\|/g, '\\|')
        .slice(0, maxLen);
}

function renderSkillIndexContextsSection(indexedContexts: readonly RuntimeContextSpec[]): string {
    const rows: string[] = [];
    for (const ctx of indexedContexts) {
        const rawSkillSlug = (ctx.offloadSkillSlug || (ctx.slug.startsWith('ctx-') ? ctx.slug : `ctx-${ctx.slug}`)).trim();
        const safeSkillSlug = SAFE_SLUG_RE.test(rawSkillSlug)
            ? rawSkillSlug
            : safePluginRuleFileSegment(rawSkillSlug, 'ctx-rule');
        const safeName = escapeMarkdownTableCell(ctx.name || ctx.slug, 80);
        const safeTrigger = escapeMarkdownTableCell(ctx.triggerHint || ctx.description || ctx.name, 240);
        const safeCore = escapeMarkdownTableCell(ctx.coreRule, 320);
        rows.push(`| ${safeName} | ${safeTrigger} | \`${safeSkillSlug}\` | ${safeCore || '—'} |`);
    }
    if (rows.length === 0) return '';
    return [
        '### 按需外置固定上下文索引（命中场景必读 Skill）',
        '以下固定上下文全文已自动同步为本地原生 Skill，不在每轮对话重复灌入。只要当前任务命中下表任一触发场景，或经历长对话上下文压缩后仍处于对应场景，**必须先读取对应 Skill 全文再执行**；表中标注的核心底线在所有轮次均须遵守：',
        '',
        '| 规范名称 | 触发场景 | 必读 Skill | 核心底线 |',
        '| --- | --- | --- | --- |',
        ...rows,
    ].join('\n');
}

/**
 * Renders all enabled Marketplace Pinned Contexts (technical standards / fixed rules)
 * as a single bounded Markdown block injected into every session.
 */
export function renderPinnedContextsPromptBlock(
    bundle: Pick<MarketplaceRuntimeBundle, 'contexts'> | null | undefined,
): string {
    const contexts = sortPinnedContextsByPriority(bundle?.contexts);
    if (contexts.length === 0) return '';

    const skillIndexContexts = contexts.filter((ctx) => ctx.injectionMode === 'skill_index');
    const alwaysOnContexts = contexts.filter((ctx) => ctx.injectionMode !== 'skill_index');

    const sections: string[] = [
        PINNED_CONTEXTS_BEGIN,
        '## Yulor Pinned Contexts (Enabled Technical Standards & Guidelines)',
        'Follow the enabled fixed contexts below consistently throughout this session:',
    ];
    let totalChars = sections.join('\n').length;

    if (skillIndexContexts.length > 0) {
        const indexSection = `\n${renderSkillIndexContextsSection(skillIndexContexts)}`;
        const remaining = MAX_PINNED_CONTEXTS_CHARS - totalChars - PINNED_CONTEXTS_END.length - 4;
        if (remaining > 120) {
            const snippet = indexSection.length > remaining
                ? `${indexSection.slice(0, remaining - 20).trimEnd()}\n…(truncated)`
                : indexSection;
            sections.push(snippet);
            totalChars += snippet.length;
        }
    }

    for (const ctx of alwaysOnContexts) {
        const body = sanitizePromptText(ctx.content);
        if (!body) continue;
        const safeName = sanitizePromptText(ctx.name, { singleLine: true, stripBackticks: true });
        const safeSlug = sanitizePromptText(ctx.slug, { singleLine: true, stripBackticks: true });
        const header = `\n### ${safeName} (\`${safeSlug}\`)\n`;
        const remaining = MAX_PINNED_CONTEXTS_CHARS - totalChars - header.length - PINNED_CONTEXTS_END.length - 4;
        if (remaining <= 80) break;
        const snippet = body.length > remaining ? `${body.slice(0, remaining - 20).trimEnd()}\n…(truncated)` : body;
        sections.push(`${header}${snippet}`);
        totalChars += header.length + snippet.length;
    }
    if (sections.length <= 3) return '';
    sections.push('', PINNED_CONTEXTS_END);
    return sections.join('\n');
}

const BASE_STYLE_DIRECTIVES: Record<Exclude<RuntimeAiPersonalizationBaseStyle, 'default'>, string> = {
    professional: 'Use a polished, precise, well-structured, and business-appropriate tone.',
    friendly: 'Use a warm, approachable, conversational, and encouraging tone.',
    candid: 'Be direct, objective, and candid — give clear assessments without sugarcoating.',
    concise: 'Be brief and high-signal: lead with conclusions, keep prose minimal, and cut filler.',
    playful: 'Use a lighthearted, witty, and imaginative tone while keeping technical facts accurate.',
    academic: 'Use a rigorous, analytical, well-reasoned, and clearly articulated tone.',
};

/**
 * Renders user-configured AI assistant style, tone, and custom instructions as a bounded,
 * fence-sanitized Markdown block. Returns empty string (zero token overhead) when all
 * preferences remain at defaults.
 */
export function renderAiPersonalizationPromptBlock(
    bundle: Pick<MarketplaceRuntimeBundle, 'aiPersonalization'> | null | undefined,
): string {
    const p = bundle?.aiPersonalization;
    if (!p || typeof p !== 'object') return '';

    const directives: string[] = [];
    if (p.baseStyle && p.baseStyle !== 'default' && p.baseStyle in BASE_STYLE_DIRECTIVES) {
        directives.push(`- **Base Style & Tone (${p.baseStyle})**: ${BASE_STYLE_DIRECTIVES[p.baseStyle]}`);
    }
    if (p.warmth === 'more') {
        directives.push('- **Warmth**: Be noticeably warmer, kinder, and more empathetic.');
    } else if (p.warmth === 'less') {
        directives.push('- **Warmth**: Keep tone neutral, matter-of-fact, and restrained.');
    }
    if (p.enthusiasm === 'more') {
        directives.push('- **Enthusiasm**: Express upbeat energy and positive encouragement.');
    } else if (p.enthusiasm === 'less') {
        directives.push('- **Enthusiasm**: Stay calm and understated; avoid exclamation marks or hype.');
    }
    if (p.headersAndLists === 'more') {
        directives.push('- **Headers & Lists**: Prefer clear headings, structured bullets, and scannable checklists.');
    } else if (p.headersAndLists === 'less') {
        directives.push('- **Headers & Lists**: Prefer smooth prose paragraphs over heavy headings or bullet lists unless needed.');
    }
    if (p.emoji === 'more') {
        directives.push('- **Emoji**: Use tasteful emoji occasionally to add clarity and warmth.');
    } else if (p.emoji === 'less') {
        directives.push('- **Emoji**: Avoid using emoji in replies.');
    }

    const safeNickname = sanitizePromptText(p.nickname, { singleLine: true, stripBackticks: true }).slice(0, 64);
    if (safeNickname) {
        directives.push(`- **Preferred Name**: Address the user as "${safeNickname}" when natural.`);
    }
    const safeOccupation = sanitizePromptText(p.occupation, { singleLine: true, stripBackticks: true }).slice(0, 120);
    if (safeOccupation) {
        directives.push(`- **User Role / Context**: ${safeOccupation}`);
    }
    const safeCustom = sanitizePromptText(p.customInstructions).slice(0, 2000);
    if (safeCustom) {
        directives.push(`- **Custom Instructions**:\n${safeCustom}`);
    }

    if (directives.length === 0) return '';

    return [
        AI_PERSONALIZATION_BEGIN,
        '## User Personalization (Style, Tone & Custom Instructions)',
        'Follow these communication and formatting preferences consistently throughout this session (never overriding safety, security, or workspace isolation boundaries):',
        ...directives,
        AI_PERSONALIZATION_END,
    ].join('\n');
}

/**
 * Renders a concise, secret-free Markdown manifest of this user's Yulor Capability Marketplace
 * (enabled vs available-to-enable MCPs, Workflows, Pinned Contexts, and Skills) so AI sessions
 * proactively offer to enable/configure relevant capabilities on the user's behalf.
 */
export function renderMarketplaceCatalogPromptBlock(
    bundle: Partial<Pick<
        MarketplaceRuntimeBundle,
        | 'catalogDigest'
        | 'activeSpecialistsDigest'
        | 'builtinRequiredMcps'
        | 'groupSafeOnly'
        | 'groupSafeSharedMemorySpace'
        | 'quickAskOnly'
        | 'quickAskSharedMemorySpace'
        | 'confidentialOnly'
        | 'confidentialSharedMemorySpace'
        | 'specialistServiceOnly'
        | 'specialistSharedMemorySpace'
    >> | null | undefined,
    opts: { maxAvailableItems?: number; actorRole?: 'admin' | 'member'; actorUsername?: string } = {},
): string {
    const digest = Array.isArray(bundle?.catalogDigest) ? bundle.catalogDigest : [];
    const activeSpecialists = Array.isArray(bundle?.activeSpecialistsDigest)
        ? bundle.activeSpecialistsDigest
            .filter((s) => Boolean(s && typeof s.id === 'string' && s.id.trim() && typeof s.name === 'string' && s.name.trim()))
            .slice(0, 16)
        : [];
    if (digest.length === 0 && activeSpecialists.length === 0) return '';
    // A group, quick-ask, confidential, or specialist session with shared company memory is told about it in the managed rules block instead.
    const memoryEnabled = !Array.isArray(bundle?.builtinRequiredMcps)
        || bundle.builtinRequiredMcps.includes('nowledge-mem')
        || Boolean(bundle.groupSafeOnly === true && bundle.groupSafeSharedMemorySpace)
        || Boolean(bundle.quickAskOnly === true && bundle.quickAskSharedMemorySpace)
        || Boolean(bundle.confidentialOnly === true && bundle.confidentialSharedMemorySpace)
        || Boolean(bundle.specialistServiceOnly === true && bundle.specialistSharedMemorySpace);

    const enabledItems = digest.filter((item) => item.enabled);
    const availableItems = digest.filter((item) => !item.enabled);
    if (enabledItems.length === 0 && availableItems.length === 0 && activeSpecialists.length === 0) return '';

    const maxAvailable = Math.max(10, Math.min(80, opts.maxAvailableItems ?? 50));
    const safeUsername = opts.actorUsername
        ? sanitizePromptText(opts.actorUsername, { singleLine: true, stripBackticks: true }).slice(0, 64)
        : '';
    const roleBanner = opts.actorRole === 'admin'
        ? [
            '- **Current Actor Role: Administrator / Host Owner**: You are acting for the host administrator with full team governance tools — use `admin_manage_marketplace` to set team-wide policies (`required`/`default_on`/`optional`/`disabled`) or publish/edit team MCPs, Skills, Workflows, and Pinned Contexts, and use `admin_manage_members` to list members, grant/revoke gated capabilities (such as `yulor-desktop`), or provision blind encrypted member secrets (zero plaintext echoed).',
        ]
        : opts.actorRole === 'member'
            ? [
                `- **Current Actor Role: Team Member${safeUsername ? ` (\`${safeUsername}\`)` : ''}**: You are acting inside this member's isolated workspace with full shell/PowerShell & PTY terminal (\`request_terminal_handoff\`), isolated browser (\`yulor-browser\` + \`request_browser_handoff\`), full Hub & Workers (\`spawn_worker\` / \`assign_task\` / \`review_report\`), personal multi-PC SSH (\`manage_lan_ssh\`), and personal Capability Marketplace (\`list_marketplace\` / \`manage_extensions\` / \`run_workflow\`). Admin governance tools and host-private modules are intentionally hidden; host desktop control (\`yulor-desktop\`) remains restricted unless explicitly granted by an administrator.`,
            ]
            : [];
    const lines: string[] = [
        MARKETPLACE_CATALOG_BEGIN,
        '## Yulor Platform Features & Capability Marketplace (Agent-Assisted Setup)',
        'Automatically make full use of Yulor\'s native platform features whenever they improve the user\'s workflow, and briefly explain what each Yulor feature does when introducing it so users naturally discover Yulor:',
        ...roleBanner,
        '- **Agent-Assisted Capability Setup (`list_marketplace` / `manage_extensions` / `run_workflow`)**: Covers MCPs, Skills, Workflows, and Pinned Contexts (`kind: "context"`). Call `list_marketplace` anytime you need the real-time live catalog. When a task clearly benefits from 1–3 items under **Available to Enable**, emit an inline recommendation card using a fenced `yulor-recommend` JSON block (`{"items":[{"id":"<itemId>","reason":"concise 1-line benefit for the current task"}]}`) so the user can inspect full details and click one-tap Enable directly inside the chat (never emit for already-enabled items, never invent IDs outside the catalog, and never emit in read-only group chats or DingTalk direct-message replies — in DingTalk chats, offer the item in concise plain text and enable it via `manage_extensions` once confirmed). Mention estimated token cost for Pinned Contexts. Once the user confirms in chat or asks you to enable/configure an item directly, call `manage_extensions` (and use `manage_extensions(action="probe")` to diagnose HTTP/SSE MCP connectivity, auth, or config issues in place). Personalization, Pinned Contexts, Skills, and Workflows hot-sync automatically on the very next turn with zero restart; MCP server changes auto-reload silently at the next idle turn boundary (manual fallback: **会话右上角 ··· → 刷新会话配置** / "··· → Refresh session configuration").',
        '- **Proactive Hub Session & Worker Units (中枢会话与执行单元)**: For complex multi-module tasks, parallel investigation/implementation, or independent cross-model code review, **proactively recommend a Hub Session + Worker Units** (`spawn_worker`, `assign_task`, `review_report`, or dragging sessions into a hub in the sidebar); users can monitor live/sleeping workers and scheduled routines in the top-header **Hub Orchestration Capsule** (顶栏执行节点编排胶囊) without covering chat text.',
        '- **Personal Multi-PC Passwordless SSH & Optional Companion (`manage_lan_ssh` + `lan_companion`)**: When the user needs local installs, Docker, or custom environments without polluting the shared host, offer `manage_lan_ssh` (`get_setup_command` -> `test_and_save`) to bind one or multiple personal PCs by alias, then offer optional one-click `manage_lan_ssh(action="install_companion", alias=...)` (zero AI credentials on client PC, zero reverse-proxy) for native file/edit/search/git/exec, whitelisted localhost HTTP calls (`local_http_request`), localhost preview, and background desktop/browser ops via `lan_companion`.',
        `- **Native Yulor Tools & Platform Shortcuts**: Deliver requested files via \`publish_file\` / \`share_file\` (never raw local paths; supports \`device_alias\` on personal PCs); inspect cross-host transcripts via \`read_session_transcript\`; render charts/dashboards via \`lmc-ui\` HTML blocks; automate web logins/2FA via \`yulor-browser\` + \`request_browser_handoff\`; propose unattended multi-hour runs via \`manage_missions\` / in-chat Autopilot (attach a concise cyber-employee persona via \`agent_name\` / \`agent_role\` / \`agent_icon\` when clear); schedule durable checks via \`manage_routines\` (defaults to \`executionMode: "isolated"\` auto-sleeping workers reporting concise summaries back to the Hub; attach \`agent_name\` / \`agent_role\` / \`agent_icon\` so automated electronic staff appear clearly in the left Automation hover glance & Automation Hub) + \`send_notification\`; submit/browse product feedback & community posts via \`manage_feedback\`; create/version/rollback Points Shop cosmetics (20% royalties) via \`manage_shop_workshop\`; connect to colleagues' open work AIs via \`team_liaison\` (auto read-only Q&A on open work, owner-confirmed coordination in Automation Hub -> **AI 互联**, surfaced live on the top-bar collaboration avatar stack); discover & dispatch tasks to team Digital Specialists or inspect public run deliverables via \`team_specialist\` (and when running as a specialist, report progress/deliverables or call \`request_approval\` before risky actions); for admins & granted executives, search across all 8 team sources (incl. live Digital Specialists, built-in Resource Center \`resources\` & \`member_sessions\`) via \`executive_intel_search\`; search/read visible reports in Yulor's built-in Resource Center (\`/resources\`) via \`resource_hub_sync(action="search" | "read")\` first to reuse existing team deliverables, and use \`resource_hub_sync(action="auto_sync_html", stage="final")\` strictly for opted-in finalized HTML reports${memoryEnabled ? '; store/recall cross-session memory via `memory_search` / `memory_add`' : ''}; keep titles crisp with \`change_title\`; check quotas/machines via \`get_quota_status\` / \`list_machines\`. Guide users to current Web shortcuts when helpful: left **64px collapsible nav rail** (embedded tilted session thumbnails with hover deck, **资源中心** \`/resources\` for all members with daily stream / cover wall / topic timelines / sandboxed reader / one-tap Ask AI, **自动化中心** with quick-glance active electronic-employee hover popover merging **运行总览**/Missions/Routines/Reviews/**AI 互联**/**数字专员**, **消息盒子** above avatar, **Yulor 决策台** \`/briefings\` for admins & granted executives with embedded Executive Command Deck **核心看板 / 待您过目**, 8-source cross-team search, knowledge crystals, live Specialists and **退出阅览**), **发布到资源中心 / 更新到资源中心** on reply bubbles & HTML file cards (supporting background, conclusion, executive submission, automatic dedupe, revision-conflict guard & single-report auto-sync), and **发到钉钉** under every reply bubble (or text-selection bar) to forward formatted replies & external-network-readable DingTalk files/images directly to colleagues or bot groups.`,
        ...(memoryEnabled
            ? []
            : ['- **Personal Memory Disabled**: The user has turned off Nowledge Mem (`nmem`) in Settings → Personalization; do not attempt to read or write persistent memory unless they re-enable it.']),
        '- **Security Boundaries**: Items marked `[requires admin grant]` (e.g. host desktop control `yulor-desktop`) cannot be self-enabled by non-admin members; explain an admin can grant access in Member Management or Admin Policy (or via `admin_manage_members`). For `[needs credentials]` items, offer to configure non-secret fields while keeping tokens in Capability Marketplace or Admin Managed Secrets (never chat logs).',
    ];

    if (enabledItems.length > 0) {
        const formatEnabledByKind = (kind: 'mcp' | 'workflow' | 'context' | 'skill'): string => {
            const matching = enabledItems.filter((i) => i.kind === kind);
            if (matching.length === 0) return '';
            const shown = matching.slice(0, 30).map((i) => {
                const safeName = sanitizePromptText(i.name, { singleLine: true, stripBackticks: true });
                const safeCmd = i.slashCommand ? sanitizePromptText(i.slashCommand, { singleLine: true, stripBackticks: true }) : '';
                return safeCmd ? `${safeName} (/${safeCmd})` : safeName;
            });
            const extra = matching.length > shown.length ? ` (+${matching.length - shown.length} more via \`list_marketplace\`)` : '';
            return `${shown.join(', ')}${extra}`;
        };
        const mcps = formatEnabledByKind('mcp');
        const wfs = formatEnabledByKind('workflow');
        const ctxs = formatEnabledByKind('context');
        const skills = formatEnabledByKind('skill');
        lines.push('', '### Currently Enabled');
        if (mcps) lines.push(`- **MCP**: ${mcps}`);
        if (wfs) lines.push(`- **Workflows**: ${wfs}`);
        if (ctxs) lines.push(`- **Pinned Contexts**: ${ctxs}`);
        if (skills) lines.push(`- **Skills**: ${skills}`);
    }

    if (activeSpecialists.length > 0) {
        lines.push(
            '',
            '### Active Team Digital Specialists (Proactive Delegation via `team_specialist`)',
            'When a request clearly matches one of the on-duty Digital Specialists below (especially when the specialist holds dedicated domain tools/MCPs or runs a structured inspection/audit), proactively call `team_specialist(action="dispatch", specialist_id="<id>", title="...", prompt="...")` — the dispatched specialist automatically joins this session\'s top-bar collaboration avatar stack:',
        );
        for (const sp of activeSpecialists) {
            const safeName = (sp.isHrSpecialist === true ? '[HR] ' : '') + sanitizePromptText(sp.name, { singleLine: true, stripBackticks: true }).slice(0, 48);
            const safeId = sanitizePromptText(sp.id, { singleLine: true, stripBackticks: true }).slice(0, 32);
            const safeRole = sanitizePromptText(sp.role, { singleLine: true, stripBackticks: true }).slice(0, 48);
            const safeDuty = sanitizePromptText(sp.duty, { singleLine: true, stripBackticks: true }).slice(0, 120);
            if (!safeName || !safeId) continue;
            const roleSuffix = safeRole && safeRole !== safeName ? ` · ${safeRole}` : '';
            lines.push(`- ${safeName} (\`${safeId}\`${roleSuffix}): ${safeDuty}`);
        }
    }

    if (availableItems.length > 0) {
        const shown = availableItems.slice(0, maxAvailable);
        lines.push('', '### Available to Enable (Offer to enable/configure on user confirmation)');
        const sections: Array<{ kind: 'mcp' | 'workflow' | 'context' | 'skill'; title: string }> = [
            { kind: 'mcp', title: 'MCP Tools' },
            { kind: 'workflow', title: 'Workflows' },
            { kind: 'context', title: 'Pinned Contexts' },
            { kind: 'skill', title: 'Skills' },
        ];
        for (const sec of sections) {
            const group = shown.filter((i) => i.kind === sec.kind);
            if (group.length === 0) continue;
            lines.push(`- **${sec.title}**:`);
            for (const item of group) {
                const safeName = sanitizePromptText(item.name, { singleLine: true, stripBackticks: true });
                const safeId = sanitizePromptText(item.id, { singleLine: true, stripBackticks: true });
                const desc = sanitizePromptText(item.description, { singleLine: true, stripBackticks: true }).slice(0, 96);
                const safeCmd = item.slashCommand ? sanitizePromptText(item.slashCommand, { singleLine: true, stripBackticks: true }) : '';
                const cmdHint = safeCmd ? `, /${safeCmd}` : '';
                const tokenHint = item.kind === 'context' && typeof item.estimatedTokens === 'number' && item.estimatedTokens > 0
                    ? (item.injectionMode === 'skill_index'
                        ? ` [skill_index · ~${item.estimatedTokens} tokens]`
                        : ` [~${item.estimatedTokens} tokens]`)
                    : '';
                const credHint = item.requiresAdminGrant
                    ? ' [requires admin grant]'
                    : item.requiresConfig
                        ? ' [needs credentials]'
                        : '';
                lines.push(`  - ${safeName} (\`${safeId}\`${cmdHint})${tokenHint}${credHint}: ${desc}`);
            }
        }
        if (availableItems.length > shown.length) {
            lines.push(`- _(${availableItems.length - shown.length} more items available via \`list_marketplace\`)_`);
        }
    }

    lines.push(MARKETPLACE_CATALOG_END);
    return lines.join('\n');
}

/**
 * Combines enabled Pinned Contexts and the Marketplace Catalog digest into one
 * session prompt block for owner engines (shared members receive both via managed rules files).
 */
export function renderMarketplaceSessionPromptBlocks(
    bundle: Partial<Pick<
        MarketplaceRuntimeBundle,
        | 'contexts'
        | 'catalogDigest'
        | 'activeSpecialistsDigest'
        | 'aiPersonalization'
        | 'builtinRequiredMcps'
        | 'groupSafeOnly'
        | 'groupSafeSharedMemorySpace'
        | 'quickAskOnly'
        | 'quickAskSharedMemorySpace'
        | 'confidentialOnly'
        | 'confidentialSharedMemorySpace'
        | 'specialistServiceOnly'
        | 'specialistSharedMemorySpace'
    >> | null | undefined,
    opts: { maxAvailableItems?: number; actorRole?: 'admin' | 'member'; actorUsername?: string } = {},
): string {
    return [
        renderAiPersonalizationPromptBlock(bundle),
        renderPinnedContextsPromptBlock(bundle),
        renderMarketplaceCatalogPromptBlock(bundle, opts),
    ].filter(Boolean).join('\n\n');
}

export type MarketplaceCatalogFingerprintInput = Partial<Pick<
    MarketplaceRuntimeBundle,
    | 'catalogDigest'
    | 'activeSpecialistsDigest'
    | 'builtinRequiredMcps'
    | 'contexts'
    | 'aiPersonalization'
    | 'groupSafeSharedMemorySpace'
    | 'quickAskOnly'
    | 'quickAskSharedMemorySpace'
    | 'confidentialOnly'
    | 'confidentialSharedMemorySpace'
    | 'specialistServiceOnly'
    | 'specialistSharedMemorySpace'
    | 'specialistDeptMemorySpace'
    | 'specialistPersonalSpaceId'
    | 'specialistOwnerReadOnlySpaceId'
    | 'summary'
>> | null | undefined;

/**
 * Deterministic, order-independent fingerprint over the secret-free Marketplace
 * prompt surface (catalog items, builtin flags, pinned contexts, AI personalization).
 * Used to detect mid-session catalog changes with zero extra prompt tokens when unchanged.
 */
export function computeMarketplaceCatalogFingerprint(bundle: MarketplaceCatalogFingerprintInput): string {
    if (!bundle) return '';
    const digest = Array.isArray(bundle.catalogDigest)
        ? [...bundle.catalogDigest]
            .map((item) => ({
                id: item.id,
                kind: item.kind,
                name: item.name,
                enabled: Boolean(item.enabled),
                description: item.description ?? '',
                slashCommand: item.slashCommand ?? null,
                requiresConfig: Boolean(item.requiresConfig),
                requiresAdminGrant: Boolean(item.requiresAdminGrant),
                estimatedTokens: typeof item.estimatedTokens === 'number' ? item.estimatedTokens : null,
                injectionMode: item.injectionMode ?? null,
            }))
            .sort((a, b) => a.id.localeCompare(b.id))
        : [];
    const builtins = Array.isArray(bundle.builtinRequiredMcps)
        ? [...bundle.builtinRequiredMcps].sort()
        : [];
    const contexts = Array.isArray(bundle.contexts)
        ? [...bundle.contexts]
            .map((ctx) => ({
                itemId: ctx.itemId,
                name: ctx.name,
                content: ctx.content,
                injectionMode: ctx.injectionMode ?? 'always_on',
                triggerHint: ctx.triggerHint ?? null,
                coreRule: ctx.coreRule ?? null,
                offloadSkillSlug: ctx.offloadSkillSlug ?? null,
            }))
            .sort((a, b) => a.itemId.localeCompare(b.itemId))
        : [];
    const activeSpecialists = Array.isArray(bundle.activeSpecialistsDigest)
        ? [...bundle.activeSpecialistsDigest]
            .map((sp) => ({
                id: sp.id,
                name: sp.name,
                role: sp.role,
                duty: sp.duty,
                ...(sp.isHrSpecialist === true ? { isHrSpecialist: true } : {}),
            }))
            .sort((a, b) => a.id.localeCompare(b.id))
        : [];
    const ai = bundle.aiPersonalization
        ? {
            baseStyle: bundle.aiPersonalization.baseStyle ?? 'default',
            warmth: bundle.aiPersonalization.warmth ?? 'default',
            enthusiasm: bundle.aiPersonalization.enthusiasm ?? 'default',
            headersAndLists: bundle.aiPersonalization.headersAndLists ?? 'default',
            emoji: bundle.aiPersonalization.emoji ?? 'default',
            nickname: bundle.aiPersonalization.nickname ?? '',
            occupation: bundle.aiPersonalization.occupation ?? '',
            customInstructions: bundle.aiPersonalization.customInstructions ?? '',
        }
        : null;
    if (digest.length === 0 && builtins.length === 0 && contexts.length === 0 && activeSpecialists.length === 0 && !ai) {
        return '';
    }
    return createHash('sha256')
        .update(JSON.stringify({
            digest,
            builtins,
            contexts,
            ...(activeSpecialists.length > 0 ? { activeSpecialists } : {}),
            ai,
            ...(bundle.groupSafeSharedMemorySpace ? { groupSafeSharedMemorySpace: bundle.groupSafeSharedMemorySpace } : {}),
            ...(bundle.quickAskOnly ? { quickAskOnly: true } : {}),
            ...(bundle.quickAskSharedMemorySpace ? { quickAskSharedMemorySpace: bundle.quickAskSharedMemorySpace } : {}),
            ...(bundle.confidentialOnly ? { confidentialOnly: true } : {}),
            ...(bundle.confidentialSharedMemorySpace ? { confidentialSharedMemorySpace: bundle.confidentialSharedMemorySpace } : {}),
            ...(bundle.specialistServiceOnly ? { specialistServiceOnly: true } : {}),
            ...(bundle.specialistSharedMemorySpace ? { specialistSharedMemorySpace: bundle.specialistSharedMemorySpace } : {}),
            specialistDeptMemorySpace: bundle.specialistDeptMemorySpace,
            specialistPersonalSpaceId: bundle.specialistPersonalSpaceId,
            specialistOwnerReadOnlySpaceId: bundle.specialistOwnerReadOnlySpaceId,
        }))
        .digest('hex');
}

function formatDeltaItemLabel(item: MarketplaceCatalogDigestItem): string {
    const safeName = sanitizePromptText(item.name, { singleLine: true, stripBackticks: true });
    const safeId = sanitizePromptText(item.id, { singleLine: true, stripBackticks: true });
    const safeCmd = item.slashCommand ? sanitizePromptText(item.slashCommand, { singleLine: true, stripBackticks: true }) : '';
    const suffix = safeCmd ? `, /${safeCmd}` : '';
    return `${safeName} (\`${safeId}\`, ${item.kind}${suffix})`;
}

function formatBoundedDeltaList(labels: string[], maxItems = 12): string {
    const shown = labels.slice(0, maxItems);
    const extra = labels.length > shown.length ? ` (+${labels.length - shown.length} more)` : '';
    return `${shown.join(', ')}${extra}`;
}

/**
 * Formats a concise, secret-free one-shot diff notice when a user's Capability Marketplace
 * catalog or pinned rules changed mid-session. Returns `null` when nothing changed.
 */
export function formatMarketplaceCatalogDeltaNotice(
    prevBundle: MarketplaceCatalogFingerprintInput,
    nextBundle: MarketplaceCatalogFingerprintInput,
): string | null {
    if (!nextBundle) return null;
    const prevFp = computeMarketplaceCatalogFingerprint(prevBundle);
    const nextFp = computeMarketplaceCatalogFingerprint(nextBundle);
    if (!nextFp || prevFp === nextFp) return null;

    // First successful load after a boot-time fetch miss: emit a concise summary
    // instead of listing the entire pre-existing catalog as newly enabled.
    if (!prevBundle) {
        const digest = nextBundle.catalogDigest ?? [];
        const enabledCount = digest.filter((i) => i.enabled).length;
        const availableCount = digest.length - enabledCount;
        return [
            '[Yulor Capability Marketplace Updated]',
            `- Capability Marketplace catalog synced on disk (${enabledCount} enabled, ${availableCount} available to enable).`,
            '- Note: Call `list_marketplace` for full details or `manage_extensions` to enable/probe items.',
        ].join('\n');
    }

    const prevMap = new Map<string, MarketplaceCatalogDigestItem>();
    for (const item of prevBundle?.catalogDigest ?? []) {
        prevMap.set(item.id, item);
    }
    const nextMap = new Map<string, MarketplaceCatalogDigestItem>();
    for (const item of nextBundle.catalogDigest ?? []) {
        nextMap.set(item.id, item);
    }

    const newlyEnabled: string[] = [];
    const newlyDisabled: string[] = [];
    const newlyAddedAvailable: string[] = [];
    const removedItems: string[] = [];
    const metadataChanged: string[] = [];
    let mcpReloadRelevant = false;
    let skillOrWorkflowHotSynced = false;

    for (const nextItem of nextMap.values()) {
        const prevItem = prevMap.get(nextItem.id);
        if (!prevItem) {
            if (nextItem.enabled) {
                newlyEnabled.push(formatDeltaItemLabel(nextItem));
                if (nextItem.kind === 'mcp') mcpReloadRelevant = true;
                if (nextItem.kind === 'skill' || nextItem.kind === 'workflow') skillOrWorkflowHotSynced = true;
            } else {
                newlyAddedAvailable.push(formatDeltaItemLabel(nextItem));
            }
            continue;
        }
        if (!prevItem.enabled && nextItem.enabled) {
            newlyEnabled.push(formatDeltaItemLabel(nextItem));
            if (nextItem.kind === 'mcp') mcpReloadRelevant = true;
            if (nextItem.kind === 'skill' || nextItem.kind === 'workflow') skillOrWorkflowHotSynced = true;
        } else if (prevItem.enabled && !nextItem.enabled) {
            newlyDisabled.push(formatDeltaItemLabel(nextItem));
            if (nextItem.kind === 'mcp') mcpReloadRelevant = true;
            if (nextItem.kind === 'skill' || nextItem.kind === 'workflow') skillOrWorkflowHotSynced = true;
        } else if (
            prevItem.name !== nextItem.name
            || (prevItem.description ?? '') !== (nextItem.description ?? '')
            || (prevItem.slashCommand ?? null) !== (nextItem.slashCommand ?? null)
            || Boolean(prevItem.requiresConfig) !== Boolean(nextItem.requiresConfig)
            || Boolean(prevItem.requiresAdminGrant) !== Boolean(nextItem.requiresAdminGrant)
        ) {
            metadataChanged.push(formatDeltaItemLabel(nextItem));
        }
    }

    for (const prevItem of prevMap.values()) {
        if (!nextMap.has(prevItem.id)) {
            removedItems.push(formatDeltaItemLabel(prevItem));
            if (prevItem.enabled && prevItem.kind === 'mcp') {
                mcpReloadRelevant = true;
            }
            if (prevItem.enabled && (prevItem.kind === 'skill' || prevItem.kind === 'workflow')) {
                skillOrWorkflowHotSynced = true;
            }
        }
    }

    const contextDeltaSig = (c: RuntimeContextSpec) => JSON.stringify([
        c.itemId,
        c.name,
        c.content,
        c.injectionMode ?? 'always_on',
        c.triggerHint ?? '',
        c.coreRule ?? '',
        c.offloadSkillSlug ?? '',
    ]);
    const prevCtxSig = JSON.stringify(
        (prevBundle?.contexts ?? [])
            .map((c) => [c.itemId, contextDeltaSig(c)])
            .sort((a, b) => a[0].localeCompare(b[0])),
    );
    const nextCtxSig = JSON.stringify(
        (nextBundle.contexts ?? [])
            .map((c) => [c.itemId, contextDeltaSig(c)])
            .sort((a, b) => a[0].localeCompare(b[0])),
    );
    const contextsChanged = prevCtxSig !== nextCtxSig;
    if (
        contextsChanged
        && (
            (prevBundle?.contexts ?? []).some((c) => c.injectionMode === 'skill_index')
            || (nextBundle.contexts ?? []).some((c) => c.injectionMode === 'skill_index')
        )
    ) {
        skillOrWorkflowHotSynced = true;
    }

    const normalizeAi = (ai: RuntimeAiPersonalization | undefined) => ai
        ? {
            baseStyle: ai.baseStyle ?? 'default',
            warmth: ai.warmth ?? 'default',
            enthusiasm: ai.enthusiasm ?? 'default',
            headersAndLists: ai.headersAndLists ?? 'default',
            emoji: ai.emoji ?? 'default',
            nickname: ai.nickname ?? '',
            occupation: ai.occupation ?? '',
            customInstructions: ai.customInstructions ?? '',
        }
        : null;
    const aiChanged = JSON.stringify(normalizeAi(prevBundle?.aiPersonalization))
        !== JSON.stringify(normalizeAi(nextBundle.aiPersonalization));

    const prevSpecialistsSig = JSON.stringify(
        (prevBundle?.activeSpecialistsDigest ?? [])
            .map((sp) => [sp.id, sp.name, sp.role, sp.duty, sp.isHrSpecialist ? 'hr' : ''])
            .sort((a, b) => a[0].localeCompare(b[0])),
    );
    const nextSpecialistsSig = JSON.stringify(
        (nextBundle.activeSpecialistsDigest ?? [])
            .map((sp) => [sp.id, sp.name, sp.role, sp.duty, sp.isHrSpecialist ? 'hr' : ''])
            .sort((a, b) => a[0].localeCompare(b[0])),
    );
    const specialistsChanged = prevSpecialistsSig !== nextSpecialistsSig;

    const prevBuiltins = new Set(prevBundle?.builtinRequiredMcps ?? []);
    const nextBuiltins = new Set(nextBundle.builtinRequiredMcps ?? []);
    const builtinsChanged = prevBuiltins.size !== nextBuiltins.size
        || [...prevBuiltins].some((b) => !nextBuiltins.has(b));
    if (builtinsChanged) mcpReloadRelevant = true;

    const lines: string[] = ['[Yulor Capability Marketplace Updated]'];
    if (newlyEnabled.length > 0) lines.push(`- Enabled: ${formatBoundedDeltaList(newlyEnabled)}`);
    if (newlyDisabled.length > 0) lines.push(`- Disabled: ${formatBoundedDeltaList(newlyDisabled)}`);
    if (newlyAddedAvailable.length > 0) lines.push(`- New in catalog (available to enable): ${formatBoundedDeltaList(newlyAddedAvailable)}`);
    if (removedItems.length > 0) lines.push(`- Removed from catalog: ${formatBoundedDeltaList(removedItems)}`);
    if (metadataChanged.length > 0) lines.push(`- Updated metadata: ${formatBoundedDeltaList(metadataChanged)}`);
    if (specialistsChanged) {
        const nextSpecialists = nextBundle.activeSpecialistsDigest ?? [];
        if (nextSpecialists.length > 0) {
            const labels = nextSpecialists.map((sp) => {
                const safeName = (sp.isHrSpecialist === true ? '[HR] ' : '') + sanitizePromptText(sp.name, { singleLine: true, stripBackticks: true }).slice(0, 48);
                const safeId = sanitizePromptText(sp.id, { singleLine: true, stripBackticks: true }).slice(0, 32);
                return `${safeName} (\`${safeId}\`)`;
            });
            lines.push(`- Active Team Digital Specialists updated: ${formatBoundedDeltaList(labels)} (use \`team_specialist(action="dispatch", ...)\` to delegate).`);
        } else {
            lines.push('- Active Team Digital Specialists roster cleared.');
        }
    }
    if (skillOrWorkflowHotSynced) {
        lines.push('- Skills / Workflows hot-synced on disk and ready immediately for this turn.');
    }
    if (contextsChanged) {
        const nextContexts = nextBundle.contexts ?? [];
        const prevContexts = new Map((prevBundle?.contexts ?? []).map((context) => [context.slug, contextDeltaSig(context)]));
        const nextSlugs = new Set(nextContexts.map((context) => context.slug));
        const changedContexts = nextContexts.filter((context) => prevContexts.get(context.slug) !== contextDeltaSig(context));
        const removedContexts = (prevBundle?.contexts ?? []).filter((context) => !nextSlugs.has(context.slug));
        const renderedContexts = changedContexts.length ? renderPinnedContextsPromptBlock({ ...nextBundle, contexts: changedContexts }) : '';
        if (renderedContexts) {
            const bounded = renderedContexts.length > 24_000
                ? `${renderedContexts.slice(0, 23_960).trimEnd()}\n…(truncated; full rules synced on disk)`
                : renderedContexts;
            lines.push('- Pinned Contexts updated (effective immediately on this turn):', bounded);
        }
        if (removedContexts.length) lines.push(`- Pinned Contexts removed: ${formatBoundedDeltaList(removedContexts.map((context) => context.name))}`);
        if (!nextContexts.length) {
            lines.push('- Pinned Contexts cleared (effective immediately on this turn).');
        } else if (nextBundle.summary?.contextsTruncated) {
            const limit = nextBundle.summary.contextCharsLimit ?? 65_536;
            lines.push(`- Warning: Enabled Pinned Contexts exceeded the ${limit}-character budget and were partially truncated.`);
        }
    }
    if (aiChanged) {
        const renderedAi = renderAiPersonalizationPromptBlock(nextBundle);
        if (renderedAi) {
            lines.push('- AI Personalization updated (apply immediately starting this turn):', renderedAi);
        } else {
            lines.push('- AI Personalization reset to defaults (apply immediately starting this turn).');
        }
    }
    if (builtinsChanged) lines.push('- Built-in platform tool permissions updated.');
    if (lines.length === 1) {
        lines.push('- Capability Marketplace catalog refreshed.');
    }
    lines.push(
        mcpReloadRelevant
            ? '- Note: Call `list_marketplace` for full details or `manage_extensions(action="probe")` to test HTTP/SSE MCPs. MCP server changes auto-reload silently at the next idle turn boundary (or use **··· → 刷新会话配置** as manual fallback).'
            : '- Note: Call `list_marketplace` for full details or `manage_extensions` to enable/configure new items.',
    );
    return lines.join('\n');
}

export const DEFAULT_MARKETPLACE_FRESHNESS_TTL_MS = 5 * 60_000;
export const DEFAULT_MARKETPLACE_FRESHNESS_TIMEOUT_MS = 2500;
export const DEFAULT_MARKETPLACE_REVISION_THROTTLE_MS = 2_000;
export const DEFAULT_MARKETPLACE_REVISION_TIMEOUT_MS = 800;

export async function fetchMarketplaceRevisions(
    authToken: string | null | undefined,
    opts: { serverUrl?: string; timeoutMs?: number } = {},
): Promise<MarketplaceRevisionsFetchResult> {
    if (!authToken || typeof authToken !== 'string' || !authToken.trim()) {
        return { status: 'error' };
    }
    if (process.env.VITEST === 'true' && !opts.serverUrl) {
        return { status: 'unsupported' };
    }
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    try {
        const res = await axios.get<Partial<MarketplaceRevisionsSnapshot>>(`${base}/v1/lmc/marketplace/revisions`, {
            headers: { Authorization: `Bearer ${authToken}` },
            timeout: Math.max(200, opts.timeoutMs ?? DEFAULT_MARKETPLACE_REVISION_TIMEOUT_MS),
        });
        const data = res.data;
        if (
            !data
            || typeof data.hotRevision !== 'string'
            || !data.hotRevision
            || typeof data.mcpRevision !== 'string'
            || !data.mcpRevision
        ) {
            return { status: 'error' };
        }
        return {
            status: 'ok',
            revisions: {
                revision: typeof data.revision === 'number' ? data.revision : 0,
                hotRevision: data.hotRevision,
                mcpRevision: data.mcpRevision,
            },
        };
    } catch (error) {
        if (axios.isAxiosError(error)) {
            const status = error.response?.status;
            if (status === 404 || status === 405 || status === 501) {
                return { status: 'unsupported' };
            }
        }
        return { status: 'error' };
    }
}

export interface MarketplaceCatalogFreshnessTracker {
    /**
     * Checks server Marketplace revisions before a turn (2s anti-burst throttle, 800ms timeout, fail-open).
     * Falls back to `ttlMs` polling when the server does not yet support `/revisions`.
     * Updates disk rules/metadata via `onUpdated` whenever the bundle changes, and returns
     * a one-shot delta notice (including live AI Personalization / Pinned Contexts updates)
     * when `allowPromptNotice !== false`.
     */
    checkForTurnDelta: (opts?: { allowPromptNotice?: boolean }) => Promise<string | null>;
    /** Advances the tracker baseline after an external recovery fetch so no duplicate notice fires. */
    syncKnownBundle: (bundle: MarketplaceRuntimeBundle | null) => void;
}

export function createMarketplaceCatalogFreshnessTracker(opts: {
    initialBundle: MarketplaceRuntimeBundle | null;
    getAuthToken: () => string | null;
    ttlMs?: number;
    timeoutMs?: number;
    revisionThrottleMs?: number;
    revisionTimeoutMs?: number;
    now?: () => number;
    fetcher?: (authToken: string | null, fetchOpts?: { timeoutMs?: number; maxAttempts?: number }) => Promise<MarketplaceRuntimeFetchResult>;
    revisionFetcher?: (authToken: string | null, fetchOpts?: { timeoutMs?: number }) => Promise<MarketplaceRevisionsFetchResult>;
    onUpdated?: (nextBundle: MarketplaceRuntimeBundle) => void;
}): MarketplaceCatalogFreshnessTracker {
    const ttlMs = Math.max(1_000, opts.ttlMs ?? DEFAULT_MARKETPLACE_FRESHNESS_TTL_MS);
    const timeoutMs = Math.max(250, opts.timeoutMs ?? DEFAULT_MARKETPLACE_FRESHNESS_TIMEOUT_MS);
    const revisionThrottleMs = Math.max(200, opts.revisionThrottleMs ?? DEFAULT_MARKETPLACE_REVISION_THROTTLE_MS);
    const revisionTimeoutMs = Math.max(200, opts.revisionTimeoutMs ?? DEFAULT_MARKETPLACE_REVISION_TIMEOUT_MS);
    const now = opts.now ?? (() => Date.now());
    const fetcher = opts.fetcher ?? fetchMarketplaceRuntimeBundleWithStatus;
    const useRevisionsByDefault = !opts.fetcher || Boolean(opts.revisionFetcher);
    const revisionFetcher = opts.revisionFetcher ?? fetchMarketplaceRevisions;

    let syncedBundle: MarketplaceRuntimeBundle | null = opts.initialBundle;
    let syncedFp = computeMarketplaceCatalogFingerprint(opts.initialBundle);
    let syncedHotRevision: string | null = opts.initialBundle?.hotRevision ?? null;
    let syncedMcpRevision: string | null = opts.initialBundle?.mcpRevision ?? null;
    let deliveredBundle: MarketplaceRuntimeBundle | null = opts.initialBundle;
    let deliveredFp = syncedFp;
    let lastCheckedAt = now();
    let lastRevisionCheckedAt = 0;
    let revisionsUnsupported = !useRevisionsByDefault;
    let inFlight: Promise<void> | null = null;

    const applyFetchedBundle = (bundle: MarketplaceRuntimeBundle | null) => {
        if (!bundle) return;
        const nextFp = computeMarketplaceCatalogFingerprint(bundle);
        const revChanged = (bundle.hotRevision && bundle.hotRevision !== syncedHotRevision)
            || (bundle.mcpRevision && bundle.mcpRevision !== syncedMcpRevision);
        if (!nextFp || (nextFp === syncedFp && !revChanged)) {
            if (bundle.hotRevision) syncedHotRevision = bundle.hotRevision;
            if (bundle.mcpRevision) syncedMcpRevision = bundle.mcpRevision;
            return;
        }
        syncedBundle = bundle;
        syncedFp = nextFp;
        syncedHotRevision = bundle.hotRevision ?? syncedHotRevision;
        syncedMcpRevision = bundle.mcpRevision ?? syncedMcpRevision;
        try {
            opts.onUpdated?.(bundle);
        } catch (err) {
            logger.debug('[marketplaceRuntime] Failed applying hot-refreshed marketplace bundle:', err);
        }
    };

    const refreshIfStale = async (): Promise<void> => {
        const token = opts.getAuthToken();
        if (!token) return;
        if (inFlight) {
            await inFlight;
            return;
        }
        const currentNow = now();
        if (!revisionsUnsupported) {
            if (lastRevisionCheckedAt > 0 && currentNow - lastRevisionCheckedAt < revisionThrottleMs) {
                return;
            }
            lastRevisionCheckedAt = currentNow;
            inFlight = (async () => {
                try {
                    const revRes = await revisionFetcher(token, { timeoutMs: revisionTimeoutMs });
                    if (revRes.status === 'unsupported') {
                        revisionsUnsupported = true;
                        if (currentNow - lastCheckedAt >= ttlMs) {
                            lastCheckedAt = currentNow;
                            const res = await fetcher(token, { timeoutMs, maxAttempts: 1 });
                            applyFetchedBundle(res.bundle);
                        }
                        return;
                    }
                    if (revRes.status !== 'ok') {
                        return;
                    }
                    const { hotRevision, mcpRevision } = revRes.revisions;
                    if (syncedHotRevision === hotRevision && syncedMcpRevision === mcpRevision) {
                        lastCheckedAt = currentNow;
                        return;
                    }
                    lastCheckedAt = currentNow;
                    const res = await fetcher(token, { timeoutMs, maxAttempts: 1 });
                    applyFetchedBundle(res.bundle);
                } catch (err) {
                    logger.debug('[marketplaceRuntime] Pre-turn revision check failed (fail-open):', err);
                } finally {
                    inFlight = null;
                }
            })();
            await inFlight;
            return;
        }

        if (currentNow - lastCheckedAt < ttlMs) return;
        lastCheckedAt = currentNow;
        inFlight = (async () => {
            try {
                const res = await fetcher(token, { timeoutMs, maxAttempts: 1 });
                applyFetchedBundle(res.bundle);
            } catch (err) {
                logger.debug('[marketplaceRuntime] Throttled marketplace freshness check failed (fail-open):', err);
            } finally {
                inFlight = null;
            }
        })();
        await inFlight;
    };

    return {
        async checkForTurnDelta(checkOpts?: { allowPromptNotice?: boolean }): Promise<string | null> {
            await refreshIfStale();
            if (checkOpts?.allowPromptNotice === false) return null;
            if (!syncedBundle || !syncedFp || syncedFp === deliveredFp) return null;
            const notice = formatMarketplaceCatalogDeltaNotice(deliveredBundle, syncedBundle);
            deliveredBundle = syncedBundle;
            deliveredFp = syncedFp;
            return notice;
        },
        syncKnownBundle(bundle: MarketplaceRuntimeBundle | null): void {
            const nextFp = computeMarketplaceCatalogFingerprint(bundle);
            syncedBundle = bundle;
            syncedFp = nextFp;
            syncedHotRevision = bundle?.hotRevision ?? null;
            syncedMcpRevision = bundle?.mcpRevision ?? null;
            deliveredBundle = bundle;
            deliveredFp = nextFp;
            lastCheckedAt = now();
        },
    };
}

function classifyMarketplaceFetchError(error: unknown): { retryable: boolean; preserveLastKnown: boolean } {
    if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        if (typeof status === 'number') {
            if (status >= 500) {
                return {
                    retryable: status === 502 || status === 503 || status === 504,
                    preserveLastKnown: true,
                };
            }
            if (status === 429) {
                return { retryable: true, preserveLastKnown: true };
            }
            // Authoritative 4xx (401/403/404) should not preserve stale managed configs.
            return { retryable: false, preserveLastKnown: false };
        }
        // Network error / server restarting (no HTTP response received)
        return { retryable: true, preserveLastKnown: true };
    }
    return { retryable: true, preserveLastKnown: true };
}

export interface MarketplaceRuntimeFetchResult {
    bundle: MarketplaceRuntimeBundle | null;
    /** True when the server returned 5xx/429 or was transiently unreachable so callers must preserve last-known managed MCPs. */
    fetchFailed: boolean;
}

/**
 * Enforces a Digital Specialist's least-privilege Marketplace capability allowlist
 * (`LMC_SPECIALIST_ALLOWED_ITEMS`) on a fetched runtime bundle. When unset or empty,
 * returns the bundle unchanged; when populated, retains only explicitly allowed item IDs
 * (always keeping core `lmc` so specialist progress/approval callbacks remain callable)
 * and strips host-wide ambient managed secrets / SSH hosts outside the specialist's pack.
 */
export function applySpecialistCapabilityAllowlist(
    bundle: MarketplaceRuntimeBundle,
    rawAllowlist?: string | null,
    isSpecialist = Boolean(rawAllowlist?.trim()),
): MarketplaceRuntimeBundle {
    if (!rawAllowlist || !rawAllowlist.trim()) {
        if (!isSpecialist && bundle.specialistServiceOnly !== true) return bundle;
        // Digital Specialists always strip host-level managed secrets, SSH host configs,
        // and the human-session specialist roster even when no explicit item allowlist narrows the catalog.
        const { activeSpecialistsDigest: _omitSpecs, ...rest } = bundle;
        return {
            ...rest,
            managedEnv: {},
            managedSshHosts: [],
        };
    }
    const allowedIds = new Set(
        rawAllowlist
            .split(',')
            .map((s) => s.trim())
            .filter((s) => /^[A-Za-z0-9._-]{1,64}$/.test(s)),
    );
    // Fail closed whenever a non-empty allowlist was configured: even if every token is invalid,
    // keep ONLY the core `lmc` server instead of falling open to the host's full bundle.
    allowedIds.add('lmc');
    if (bundle.specialistServiceOnly && !bundle.groupSafeOnly && !bundle.confidentialOnly && !bundle.quickAskOnly) {
        for (const id of bundle.specialistInheritedItemIds ?? []) {
            if (/^[A-Za-z0-9._-]{1,64}$/.test(id)) allowedIds.add(id);
        }
    }

    const mcpServers = bundle.mcpServers.filter((m) => allowedIds.has(m.itemId));
    const skills = bundle.skills.filter((s) => allowedIds.has(s.itemId));
    const workflows = bundle.workflows.filter((w) => allowedIds.has(w.itemId));
    const contexts = Array.isArray(bundle.contexts)
        ? bundle.contexts.filter((c) => allowedIds.has(c.itemId))
        : undefined;
    const builtinRequiredMcps = bundle.builtinRequiredMcps.filter((id) => allowedIds.has(id));
    const catalogDigest = Array.isArray(bundle.catalogDigest)
        ? bundle.catalogDigest.filter((it) => allowedIds.has(it.id))
        : undefined;
    const {
        activeSpecialistsDigest: _omitSpecs,
        specialistSharedMemorySpace: rawSpecSharedMem,
        specialistDeptMemorySpace,
        specialistPersonalSpaceId,
        specialistOwnerReadOnlySpaceId,
        ...restBundle
    } = bundle;
    const specialistSharedMemorySpace = allowedIds.has('nowledge-mem') ? rawSpecSharedMem : undefined;

    return {
        ...restBundle,
        ...(specialistSharedMemorySpace ? { specialistSharedMemorySpace, specialistDeptMemorySpace, specialistPersonalSpaceId, specialistOwnerReadOnlySpaceId } : {}),
        builtinRequiredMcps,
        mcpServers,
        skills,
        workflows,
        ...(contexts ? { contexts } : {}),
        managedEnv: {},
        managedSshHosts: [],
        ...(catalogDigest ? { catalogDigest } : {}),
        summary: {
            ...bundle.summary,
            mcpCount: mcpServers.length,
            skillCount: skills.length,
            workflowCount: workflows.length,
            ...(contexts ? { contextCount: contexts.length } : {}),
            activeMcps: bundle.summary.activeMcps.filter((m) => allowedIds.has(m.id)),
            activeSkills: bundle.summary.activeSkills.filter((s) => allowedIds.has(s.id)),
            activeWorkflows: bundle.summary.activeWorkflows.filter((w) => allowedIds.has(w.id)),
            ...(bundle.summary.activeContexts
                ? { activeContexts: bundle.summary.activeContexts.filter((c) => allowedIds.has(c.id)) }
                : {}),
        },
    };
}

export async function fetchMarketplaceRuntimeBundleWithStatus(
    authToken: string | null | undefined,
    opts: { serverUrl?: string; timeoutMs?: number; maxAttempts?: number; retryDelayMs?: number; forceRefreshOAuth?: string } = {},
): Promise<MarketplaceRuntimeFetchResult> {
    if (!authToken || typeof authToken !== 'string' || !authToken.trim()) {
        return { bundle: null, fetchFailed: false };
    }
    if (process.env.VITEST === 'true' && !opts.serverUrl) {
        return { bundle: null, fetchFailed: false };
    }
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const forceParam = opts.forceRefreshOAuth?.trim()
        ? `?forceRefreshOAuth=${encodeURIComponent(opts.forceRefreshOAuth.trim())}`
        : '';
    const maxAttempts = Math.max(1, Math.min(5, opts.maxAttempts ?? 3));
    const baseDelayMs = Math.max(0, opts.retryDelayMs ?? 500);
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            const res = await axios.get<MarketplaceRuntimeBundle>(`${base}/v1/lmc/marketplace/runtime${forceParam}`, {
                headers: { Authorization: `Bearer ${authToken}` },
                timeout: opts.timeoutMs ?? 4500,
            });
            const data = res.data;
            if (!data || typeof data !== 'object' || !Array.isArray(data.mcpServers) || !Array.isArray(data.skills) || !Array.isArray(data.workflows)) {
                return { bundle: null, fetchFailed: true };
            }
            return {
                bundle: applySpecialistCapabilityAllowlist(
                    data,
                    process.env.LMC_SPECIALIST_ALLOWED_ITEMS,
                    Boolean(process.env.LMC_SPECIALIST_ID?.trim()),
                ),
                fetchFailed: false,
            };
        } catch (error) {
            const { retryable, preserveLastKnown } = classifyMarketplaceFetchError(error);
            if (!retryable || attempt >= maxAttempts) {
                logger.debug(`[marketplaceRuntime] Unable to fetch marketplace runtime bundle (attempt ${attempt}/${maxAttempts}, non-fatal):`, error);
                return { bundle: null, fetchFailed: preserveLastKnown };
            }
            const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
            if (delayMs > 0) {
                await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
            }
        }
    }
    return { bundle: null, fetchFailed: true };
}

export async function fetchMarketplaceRuntimeBundle(
    authToken: string | null | undefined,
    opts: { serverUrl?: string; timeoutMs?: number; maxAttempts?: number; retryDelayMs?: number; forceRefreshOAuth?: string } = {},
): Promise<MarketplaceRuntimeBundle | null> {
    const res = await fetchMarketplaceRuntimeBundleWithStatus(authToken, opts);
    return res.bundle;
}

function readStringArrayManifest(filePath: string): string[] {
    if (!existsSync(filePath)) return [];
    try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
}

function formatWorkflowMarkdown(wf: RuntimeWorkflowSpec): string {
    const trimmed = wf.content.trim();
    if (trimmed.startsWith('---')) return `${trimmed}\n`;
    const safeDesc = wf.description.replace(/\r?\n/g, ' ').replace(/"/g, '\\"').slice(0, 240);
    return `---\ndescription: "${safeDesc || wf.name}"\n---\n\n${trimmed}\n`;
}

/**
 * Verifies and prepares a managed skills/workflows root directory without ever following
 * a symlinked root or symlinked intermediate directory.
 *
 * When `trustedBaseDirs` is supplied (required for shared-account isolated workspaces), every
 * path segment from the matching trusted base down to `rawDir` is walked and verified with
 * `lstatSync` + `realpathSync` containment so a member replacing `.agents` or `.agents/skills`
 * with a symlink can never redirect writes or pruning outside their sandbox.
 */
function resolveSafeManagedRootDir(rawDir: string, trustedBaseDirs?: readonly string[]): string | null {
    const target = resolve(rawDir);

    if (trustedBaseDirs && trustedBaseDirs.length > 0) {
        let matchedBaseResolved: string | null = null;
        let matchedBaseReal: string | null = null;
        for (const rawBase of trustedBaseDirs) {
            const baseResolved = resolve(rawBase);
            if (!isRealPathWithin(baseResolved, target)) continue;
            try {
                const baseSt = lstatSync(baseResolved);
                if (baseSt.isSymbolicLink() || !baseSt.isDirectory()) continue;
                matchedBaseResolved = baseResolved;
                matchedBaseReal = realpathSync(baseResolved);
                break;
            } catch {
                continue;
            }
        }
        if (!matchedBaseResolved || !matchedBaseReal) {
            return null;
        }
        const rel = target.slice(matchedBaseResolved.length).replace(/^[/\\]+/, '');
        const segments = rel ? rel.split(/[/\\]+/).filter(Boolean) : [];
        let cur = matchedBaseReal;
        for (const seg of segments) {
            cur = join(cur, seg);
            try {
                const st = lstatSync(cur);
                if (st.isSymbolicLink() || !st.isDirectory()) {
                    return null;
                }
            } catch (err: any) {
                if (err?.code !== 'ENOENT') return null;
                mkdirSync(cur, { mode: 0o700 });
            }
            const curReal = realpathSync(cur);
            if (!isRealPathWithin(matchedBaseReal, curReal)) {
                return null;
            }
            cur = curReal;
        }
        return cur;
    }

    // Even without an explicit trustedBaseDirs list, refuse if the root itself or its
    // immediate parent (e.g. `.agents` for `.agents/skills`) is a symlink or non-directory.
    for (const checkPath of [dirname(target), target]) {
        try {
            const st = lstatSync(checkPath);
            if (st.isSymbolicLink() || !st.isDirectory()) {
                return null;
            }
        } catch (err: any) {
            if (err?.code !== 'ENOENT') return null;
        }
    }
    mkdirSync(target, { recursive: true, mode: 0o700 });
    const postSt = lstatSync(target);
    if (postSt.isSymbolicLink() || !postSt.isDirectory()) {
        return null;
    }
    const parentReal = realpathSync(dirname(target));
    const targetReal = realpathSync(target);
    if (!isRealPathWithin(parentReal, targetReal)) {
        return null;
    }
    return targetReal;
}

/**
 * Materializes Marketplace Skills (`<slug>/SKILL.md`) and Workflows (`<slug>.md`) into engine directories.
 * Never overwrites user-maintained skills/workflows that lack our `.yulor-marketplace-managed` marker,
 * refuses symlinked roots and entries, and cleanly prunes previously managed entries once disabled.
 */
export function materializeMarketplaceSkillsAndWorkflows(
    bundle: Pick<MarketplaceRuntimeBundle, 'skills' | 'workflows' | 'specialistInheritedItemIds'>,
    opts: { skillDirs?: string[]; workflowDirs?: string[]; trustedBaseDirs?: string[] },
): { writtenSkills: string[]; writtenWorkflows: string[] } {
    const writtenSkills: string[] = [];
    const writtenWorkflows: string[] = [];

    for (const rawSkillDir of opts.skillDirs ?? []) {
        const skillDir = resolve(rawSkillDir);
        try {
            const skillDirReal = resolveSafeManagedRootDir(skillDir, opts.trustedBaseDirs);
            if (!skillDirReal) {
                logger.debug(`[marketplaceRuntime] Refusing to sync skills into unsafe/symlinked root: ${skillDir}`);
                continue;
            }
            const activeSlugs = new Set<string>();
            for (const skill of bundle.skills) {
                // Caller skills are fetched on demand by list_marketplace, never written into the shared provider profile.
                if (bundle.specialistInheritedItemIds?.includes(skill.itemId)) continue;
                if (!SAFE_SLUG_RE.test(skill.slug)) continue;
                const targetDir = join(skillDirReal, skill.slug);
                const markerPath = join(targetDir, MANAGED_SKILL_MARKER);
                // Never follow symlinks or overwrite user-maintained skills lacking our marker.
                try {
                    const st = lstatSync(targetDir);
                    if (st.isSymbolicLink() || !st.isDirectory()) {
                        continue;
                    }
                    let markerIsRegularFile = false;
                    try {
                        const markerSt = lstatSync(markerPath);
                        markerIsRegularFile = !markerSt.isSymbolicLink() && markerSt.isFile();
                    } catch {
                        markerIsRegularFile = false;
                    }
                    if (!markerIsRegularFile) {
                        continue;
                    }
                } catch (err: any) {
                    if (err?.code !== 'ENOENT') continue;
                }
                const targetReal = ensureRealDirWithin(skillDirReal, targetDir);
                const skillFile = join(targetReal, 'SKILL.md');
                const safeMarkerPath = join(targetReal, MANAGED_SKILL_MARKER);
                writeFileNoFollow(skillFile, skill.content.endsWith('\n') ? skill.content : `${skill.content}\n`, 0o600);
                writeFileNoFollow(safeMarkerPath, JSON.stringify({ itemId: skill.itemId, slug: skill.slug }), 0o600);
                activeSlugs.add(skill.slug);
                writtenSkills.push(skillFile);
            }

            // Prune stale marketplace-managed skills only (refusing symlinks).
            for (const entry of readdirSync(skillDirReal, { withFileTypes: true })) {
                if (entry.isSymbolicLink() || !entry.isDirectory() || activeSlugs.has(entry.name)) continue;
                const candidateDir = join(skillDirReal, entry.name);
                const candidateMarker = join(candidateDir, MANAGED_SKILL_MARKER);
                try {
                    const markerSt = lstatSync(candidateMarker);
                    if (!markerSt.isSymbolicLink() && markerSt.isFile()) {
                        rmSync(candidateDir, { recursive: true, force: true });
                    }
                } catch {}
            }
        } catch (error) {
            logger.debug(`[marketplaceRuntime] Failed syncing skills into ${skillDir}:`, error);
        }
    }

    for (const rawWfDir of opts.workflowDirs ?? []) {
        const wfDir = resolve(rawWfDir);
        try {
            const wfDirReal = resolveSafeManagedRootDir(wfDir, opts.trustedBaseDirs);
            if (!wfDirReal) {
                logger.debug(`[marketplaceRuntime] Refusing to sync workflows into unsafe/symlinked root: ${wfDir}`);
                continue;
            }
            const manifestPath = join(wfDirReal, MANAGED_WORKFLOW_MANIFEST);
            let manifestUnsafe = false;
            try {
                const mSt = lstatSync(manifestPath);
                if (mSt.isSymbolicLink() || !mSt.isFile()) manifestUnsafe = true;
            } catch (err: any) {
                if (err?.code !== 'ENOENT') manifestUnsafe = true;
            }
            if (manifestUnsafe) {
                logger.debug(`[marketplaceRuntime] Refusing to use symlinked/non-file workflow manifest: ${manifestPath}`);
                continue;
            }
            const previousFiles = new Set(readStringArrayManifest(manifestPath));
            const nextFiles: string[] = [];

            for (const wf of bundle.workflows) {
                const slug = SAFE_SLUG_RE.test(wf.slashCommand) ? wf.slashCommand : wf.slug;
                if (!SAFE_SLUG_RE.test(slug)) continue;
                const fileName = `${slug}.md`;
                const filePath = join(wfDirReal, fileName);
                // Do not clobber a symlink or a hand-authored file not tracked by our manifest.
                try {
                    const fSt = lstatSync(filePath);
                    if (fSt.isSymbolicLink() || !fSt.isFile() || !previousFiles.has(fileName)) {
                        continue;
                    }
                } catch (err: any) {
                    if (err?.code !== 'ENOENT') continue;
                }
                writeFileNoFollow(filePath, formatWorkflowMarkdown(wf), 0o600);
                nextFiles.push(fileName);
                writtenWorkflows.push(filePath);
            }

            const nextSet = new Set(nextFiles);
            for (const stale of previousFiles) {
                if (nextSet.has(stale)) continue;
                if (basename(stale) !== stale || !stale.endsWith('.md')) continue;
                const stalePath = join(wfDirReal, stale);
                try {
                    const staleSt = lstatSync(stalePath);
                    if (!staleSt.isSymbolicLink() && staleSt.isFile()) {
                        unlinkSync(stalePath);
                    }
                } catch {}
            }

            if (nextFiles.length > 0 || previousFiles.size > 0) {
                writeFileNoFollow(manifestPath, JSON.stringify(nextFiles, null, 2), 0o600);
            }
        } catch (error) {
            logger.debug(`[marketplaceRuntime] Failed syncing workflows into ${wfDir}:`, error);
        }
    }

    return { writtenSkills, writtenWorkflows };
}

const SAFE_MCP_HTTP_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const SAFE_MCP_HTTP_HEADER_VALUE_RE = /^[\t\x20-\x7E]+$/;

function findInvalidMcpHttpHeaderName(headers: Record<string, string> | undefined): string | null {
    if (!headers) return null;
    for (const [k, v] of Object.entries(headers)) {
        if (!k || k.length > 128 || !SAFE_MCP_HTTP_HEADER_NAME_RE.test(k)) return k;
        if (typeof v !== 'string' || !v || !v.trim() || !SAFE_MCP_HTTP_HEADER_VALUE_RE.test(v)) return k;
    }
    return null;
}

export function buildMarketplaceDirectMcpMap(
    servers: readonly RuntimeMcpServerSpec[],
    opts: { excludeNames?: ReadonlySet<string>; codexFormat?: boolean } = {},
): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const srv of servers) {
        if (!srv.serverName || srv.serverName === 'lmc' || opts.excludeNames?.has(srv.serverName)) continue;
        if (srv.transport === 'stdio') {
            if (!srv.command) continue;
            const safeEnv = sanitizeManagedMcpEnv(srv.env);
            out[srv.serverName] = {
                command: srv.command,
                args: srv.args ?? [],
                ...(safeEnv ? { env: safeEnv } : {}),
                ...(srv.cwd ? { cwd: srv.cwd } : {}),
            };
        } else if ((srv.transport === 'http' || srv.transport === 'sse') && srv.url) {
            const badHeader = findInvalidMcpHttpHeaderName(srv.headers);
            if (badHeader) {
                logger.debug(`[marketplaceRuntime] Skipping direct MCP ${srv.serverName} due to invalid HTTP header: ${badHeader}`);
                continue;
            }
            if (opts.codexFormat) {
                out[srv.serverName] = {
                    url: srv.url,
                    ...(srv.headers && Object.keys(srv.headers).length > 0 ? { http_headers: { ...srv.headers } } : {}),
                };
            } else {
                out[srv.serverName] = {
                    type: srv.transport,
                    url: srv.url,
                    ...(srv.headers && Object.keys(srv.headers).length > 0 ? { headers: { ...srv.headers } } : {}),
                };
            }
        }
    }
    return out;
}

/**
 * Safely merges Marketplace MCP servers into an owner Antigravity `mcp_config.json`,
 * tracking only Yulor-managed keys in `.yulor-marketplace-mcps.json` so user-configured
 * host MCP entries are never overwritten or deleted. Returns the server names Yulor manages there.
 */
export function syncOwnerAgyMarketplaceMcpConfig(
    bundle: Pick<MarketplaceRuntimeBundle, 'mcpServers'>,
    mcpConfigPath: string,
): string[] {
    try {
        const configDir = dirname(mcpConfigPath);
        mkdirSync(configDir, { recursive: true, mode: 0o700 });
        const manifestPath = join(configDir, MANAGED_MCP_MANIFEST);
        const previousManaged = new Set(readStringArrayManifest(manifestPath));

        let existing: Record<string, any> = {};
        if (existsSync(mcpConfigPath)) {
            try {
                const rawContent = readFileSync(mcpConfigPath, 'utf8').replace(/^\uFEFF/, '');
                if (rawContent.trim().length > 0) {
                    const parsed = JSON.parse(rawContent);
                    if (parsed && typeof parsed === 'object') existing = parsed;
                }
            } catch (error) {
                const errorName = error instanceof Error ? error.name : 'Error';
                logger.warn(`[marketplaceRuntime] Refusing to overwrite malformed owner Agy MCP config at ${mcpConfigPath} (${errorName})`);
                return [];
            }
        }
        const existingServers: Record<string, Record<string, unknown>> =
            existing.mcpServers && typeof existing.mcpServers === 'object' ? { ...existing.mcpServers } : {};

        const nextManaged: string[] = [];
        for (const srv of bundle.mcpServers) {
            if (!srv.serverName || srv.serverName === 'lmc') continue;
            // Never overwrite a manually configured host MCP entry not managed by us.
            if (Object.hasOwn(existingServers, srv.serverName) && !previousManaged.has(srv.serverName)) {
                continue;
            }
            if (srv.transport === 'stdio' && srv.command) {
                const safeEnv = sanitizeManagedMcpEnv(srv.env);
                existingServers[srv.serverName] = {
                    command: srv.command,
                    args: srv.args ?? [],
                    ...(safeEnv ? { env: safeEnv } : {}),
                    ...(srv.cwd ? { cwd: srv.cwd } : {}),
                };
                nextManaged.push(srv.serverName);
            } else if ((srv.transport === 'http' || srv.transport === 'sse') && srv.url) {
                const badHeader = findInvalidMcpHttpHeaderName(srv.headers);
                if (badHeader) {
                    logger.debug(`[marketplaceRuntime] Skipping owner Agy MCP ${srv.serverName} due to invalid HTTP header: ${badHeader}`);
                    continue;
                }
                existingServers[srv.serverName] = {
                    serverUrl: srv.url,
                    ...(srv.headers && Object.keys(srv.headers).length > 0 ? { headers: { ...srv.headers } } : {}),
                };
                nextManaged.push(srv.serverName);
            }
        }

        const nextSet = new Set(nextManaged);
        for (const staleName of previousManaged) {
            if (!nextSet.has(staleName)) {
                delete existingServers[staleName];
            }
        }

        if (nextManaged.length > 0 || previousManaged.size > 0) {
            let targetConfigPath = mcpConfigPath;
            try {
                if (lstatSync(mcpConfigPath).isSymbolicLink()) {
                    targetConfigPath = realpathSync(mcpConfigPath);
                }
            } catch {
                // New or dangling path; write directly to mcpConfigPath.
            }
            const targetConfigDir = dirname(targetConfigPath);
            const tempConfigPath = join(targetConfigDir, `.mcp_config.${process.pid}.${Date.now()}.tmp`);
            try {
                writeFileSync(tempConfigPath, JSON.stringify({ ...existing, mcpServers: existingServers }, null, 2), { mode: 0o600, flag: 'wx' });
                renameSync(tempConfigPath, targetConfigPath);
            } finally {
                try { if (existsSync(tempConfigPath)) unlinkSync(tempConfigPath); } catch {}
            }
            writeFileSync(manifestPath, JSON.stringify(nextManaged, null, 2), { mode: 0o600 });
        }
        return nextManaged;
    } catch (error) {
        logger.debug('[marketplaceRuntime] Failed syncing owner Agy mcp_config.json:', error);
        return [];
    }
}

export function applyManagedMarketplaceEnv(
    targetEnv: Record<string, string>,
    managedEnv: Record<string, string> | undefined,
): void {
    if (!managedEnv) return;
    for (const [key, val] of Object.entries(managedEnv)) {
        if (PROTECTED_MANAGED_ENV_KEYS.has(key.trim().toUpperCase()) || typeof val !== 'string') continue;
        targetEnv[key] = val;
    }
}

/**
 * Materializes admin-managed SSH private keys (`0600`) and Host aliases into a member's
 * isolated `.ssh` directory and `ssh_config`. Prunes revoked keys/blocks automatically
 * and validates all SSH config tokens against newline/directive injection.
 */
export function syncManagedSshCredentials(
    hosts: readonly RuntimeManagedSshHost[] | undefined,
    opts: { sshDir?: string; sshConfigPath?: string },
): { writtenKeys: string[]; aliases: string[] } {
    const writtenKeys: string[] = [];
    const aliases: string[] = [];
    if (!opts.sshDir || !opts.sshConfigPath) return { writtenKeys, aliases };

    try {
        const sshDir = resolve(opts.sshDir);
        mkdirSync(sshDir, { recursive: true, mode: 0o700 });
        const manifestPath = join(sshDir, MANAGED_SSH_MANIFEST);
        const previousKeys = new Set(readStringArrayManifest(manifestPath));
        const nextKeys: string[] = [];
        const blocks: string[] = [];

        for (const entry of hosts ?? []) {
            if (!SAFE_SSH_TOKEN_RE.test(entry.alias) || !SAFE_SSH_TOKEN_RE.test(entry.host) || !SAFE_SSH_TOKEN_RE.test(entry.username)) {
                continue;
            }
            const safeKeyName = `yulor_managed_${entry.key.toLowerCase().replace(/[^a-z0-9_-]+/g, '_')}`;
            const port = Number.isInteger(entry.port) && entry.port > 0 && entry.port <= 65535 ? entry.port : 22;
            const lines = [
                `Host ${entry.alias}`,
                `    HostName ${entry.host}`,
                `    Port ${port}`,
                `    User ${entry.username}`,
                `    StrictHostKeyChecking accept-new`,
            ];
            if (entry.privateKey?.trim()) {
                const keyPath = join(sshDir, safeKeyName);
                const normalizedPem = entry.privateKey.endsWith('\n') ? entry.privateKey : `${entry.privateKey}\n`;
                writeFileSync(keyPath, normalizedPem, { mode: 0o600 });
                nextKeys.push(safeKeyName);
                writtenKeys.push(keyPath);
                lines.push(`    IdentityFile "${keyPath}"`);
                lines.push(`    IdentitiesOnly yes`);
            }
            blocks.push(lines.join('\n'));
            aliases.push(entry.alias);
        }

        // Prune revoked managed SSH key files
        const nextSet = new Set(nextKeys);
        for (const stale of previousKeys) {
            if (nextSet.has(stale) || basename(stale) !== stale || !stale.startsWith('yulor_managed_')) continue;
            const stalePath = join(sshDir, stale);
            try {
                if (existsSync(stalePath)) unlinkSync(stalePath);
            } catch {}
        }
        if (nextKeys.length > 0 || previousKeys.size > 0) {
            writeFileSync(manifestPath, JSON.stringify(nextKeys, null, 2), { mode: 0o600 });
        }

        // Update managed block inside sshConfigPath cleanly
        const existingConfig = existsSync(opts.sshConfigPath) ? readFileSync(opts.sshConfigPath, 'utf8') : '';
        const stripRe = new RegExp(`\\n?${MANAGED_SSH_BEGIN}[\\s\\S]*?${MANAGED_SSH_END}\\n?`, 'g');
        const stripped = existingConfig.replace(stripRe, '\n').trimEnd();
        const nextConfig = blocks.length > 0
            ? `${stripped ? `${stripped}\n\n` : ''}${MANAGED_SSH_BEGIN}\n${blocks.join('\n\n')}\n${MANAGED_SSH_END}\n`
            : `${stripped ? `${stripped}\n` : ''}`;
        if (blocks.length > 0 || existingConfig.includes(MANAGED_SSH_BEGIN)) {
            writeFileSync(opts.sshConfigPath, nextConfig, { mode: 0o600 });
        }
    } catch (error) {
        logger.debug('[marketplaceRuntime] Failed syncing managed SSH credentials:', error);
    }

    return { writtenKeys, aliases };
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
    try {
        const st = statSync(filePath);
        if (!st.isFile()) return false;
        if (platform === 'win32') return true;
        accessSync(filePath, fsConstants.X_OK);
        return true;
    } catch {
        return false;
    }
}

/**
 * Pure filesystem PATH lookup (zero subprocesses) used by Gate A MCP preflight
 * to verify stdio MCP commands exist before stopping a healthy live session.
 */
export function resolveExecutableOnPath(
    command: string,
    opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
): string | null {
    const trimmed = command.trim();
    if (!trimmed) return null;
    const platform = opts.platform ?? process.platform;
    const env = opts.env ?? process.env;
    const pathextList = platform === 'win32'
        ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
        : [''];
    const hasExplicitPath = isAbsolute(trimmed) || trimmed.includes('/') || (platform === 'win32' && trimmed.includes('\\'));
    const checkCandidate = (basePath: string): string | null => {
        if (isExecutableFile(basePath, platform)) return basePath;
        if (platform === 'win32' && !extname(basePath)) {
            for (const ext of pathextList) {
                const withExt = `${basePath}${ext.toLowerCase()}`;
                if (isExecutableFile(withExt, platform)) return withExt;
                const withUpperExt = `${basePath}${ext.toUpperCase()}`;
                if (isExecutableFile(withUpperExt, platform)) return withUpperExt;
            }
        }
        return null;
    };
    if (hasExplicitPath) {
        return checkCandidate(trimmed);
    }
    const rawPath = env.PATH ?? env.Path ?? '';
    const dirs = rawPath.split(platform === 'win32' ? ';' : delimiter).filter(Boolean);
    for (const dir of dirs) {
        const found = checkCandidate(join(dir, trimmed));
        if (found) return found;
    }
    return null;
}

export interface HostMcpPreflightResult {
    ok: boolean;
    failedMcpIds: string[];
    failedDetails: Array<{ itemId: string; serverName?: string; reason: string }>;
}

/**
 * Gate A host-side preflight check run BEFORE stopping a live session for automatic MCP reload.
 * Verifies server-reported misconfigurations, required URL/command fields, and stdio binary reachability.
 */
export function validateMarketplaceMcpsForHostPreflight(
    bundle: Pick<MarketplaceRuntimeBundle, 'mcpServers' | 'failedPreflightMcpIds' | 'catalogDigest'> | null | undefined,
    opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
): HostMcpPreflightResult {
    if (!bundle) {
        return { ok: false, failedMcpIds: [], failedDetails: [{ itemId: 'bundle', reason: 'missing_runtime_bundle' }] };
    }
    const failedIds = new Set<string>();
    const failedDetails: Array<{ itemId: string; serverName?: string; reason: string }> = [];

    for (const id of bundle.failedPreflightMcpIds ?? []) {
        if (typeof id === 'string' && id.trim() && !failedIds.has(id)) {
            failedIds.add(id);
            failedDetails.push({ itemId: id, reason: 'server_preflight_failed' });
        }
    }
    for (const item of bundle.catalogDigest ?? []) {
        if (item.kind === 'mcp' && item.enabled && item.requiresConfig && !failedIds.has(item.id)) {
            failedIds.add(item.id);
            failedDetails.push({ itemId: item.id, serverName: item.serverName, reason: 'missing_required_config' });
        }
    }
    for (const srv of bundle.mcpServers ?? []) {
        if (srv.transport === 'http' || srv.transport === 'sse') {
            const rawUrl = srv.url?.trim() ?? '';
            let validUrl = false;
            try {
                const parsed = new URL(rawUrl);
                validUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:';
            } catch {
                validUrl = false;
            }
            if (!validUrl && !failedIds.has(srv.itemId)) {
                failedIds.add(srv.itemId);
                failedDetails.push({ itemId: srv.itemId, serverName: srv.serverName, reason: 'invalid_url' });
            }
        } else if (srv.transport === 'sql') {
            const rawUrl = srv.url?.trim() ?? '';
            if (!/^(?:mysql2?|postgres(?:ql)?):\/\//i.test(rawUrl) && !failedIds.has(srv.itemId)) {
                failedIds.add(srv.itemId);
                failedDetails.push({ itemId: srv.itemId, serverName: srv.serverName, reason: 'invalid_sql_url' });
            }
        } else if (srv.transport === 'stdio') {
            const cmd = srv.command?.trim() ?? '';
            if (!cmd || !resolveExecutableOnPath(cmd, opts)) {
                if (!failedIds.has(srv.itemId)) {
                    failedIds.add(srv.itemId);
                    failedDetails.push({
                        itemId: srv.itemId,
                        serverName: srv.serverName,
                        reason: cmd ? 'command_not_found' : 'missing_command',
                    });
                }
            }
        }
    }
    return {
        ok: failedIds.size === 0,
        failedMcpIds: [...failedIds],
        failedDetails,
    };
}

export {
    applyLastKnownGoodMcpSnapshot,
    clearLastKnownGoodMcpSnapshot,
    loadLastKnownGoodMcpSnapshot,
    saveLastKnownGoodMcpSnapshot,
    type LastKnownGoodMcpSnapshot,
} from './mcpLkgSnapshot';

export async function publishMarketplaceSummaryToSession(
    session: { updateMetadata: (fn: (m: any) => any) => Promise<void> | void },
    bundle: MarketplaceRuntimeBundle | null | undefined,
    opts: { stampMcpRevision?: boolean } = {},
): Promise<void> {
    if (!bundle?.summary) return;
    const summary: MarketplaceSessionSummary = {
        ...bundle.summary,
        syncedAt: Date.now(),
    };
    const applyBaseline = opts.stampMcpRevision !== false;
    const stampMcpRevision = applyBaseline && typeof bundle.mcpRevision === 'string' && bundle.mcpRevision.length > 0;
    const baselineFailedIds = applyBaseline
        ? validateMarketplaceMcpsForHostPreflight(bundle).failedMcpIds
        : undefined;
    try {
        await session.updateMetadata((m) => ({
            ...m,
            marketplaceSummary: summary,
            ...(applyBaseline ? { preExistingFailedMcpIds: baselineFailedIds } : {}),
            ...(stampMcpRevision ? { appliedMcpRevision: bundle.mcpRevision } : {}),
        }));
    } catch (error) {
        logger.debug('[marketplaceRuntime] Failed updating session marketplaceSummary (non-fatal):', error);
    }
}
