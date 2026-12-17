import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
    deriveSharedAccountSlugPure,
    resolveSharedAccountWorkspacePaths,
} from './sharedAccountWorkspace';
import {
    AI_PERSONALIZATION_BEGIN,
    AI_PERSONALIZATION_END,
    MARKETPLACE_CATALOG_BEGIN,
    MARKETPLACE_CATALOG_END,
    PINNED_CONTEXTS_BEGIN,
    PINNED_CONTEXTS_END,
} from '@/modules/marketplace/marketplaceMarkers';

const execFileAsync = promisify(execFile);

const SAFE_ALIAS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const SAFE_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$/;
const SAFE_USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$/;

export const SHARED_RULES_BEGIN = '<!-- YULOR-SHARED-GLOBAL-RULES BEGIN -->';
export const SHARED_RULES_END = '<!-- YULOR-SHARED-GLOBAL-RULES END -->';
export const SHARED_LAN_DEVICES_BEGIN = '<!-- YULOR-LAN-DEVICES BEGIN -->';
export const SHARED_LAN_DEVICES_END = '<!-- YULOR-LAN-DEVICES END -->';
export const LATEST_YULOR_COMPANION_VERSION = '1.6.0';

export type SharedLanDeviceOs = 'windows' | 'macos' | 'linux';

export type LanCompanionSecurityPreset = 'strict' | 'unrestricted' | 'readonly' | 'custom';

export interface LanCompanionSecurityPolicy {
    preset: LanCompanionSecurityPreset;
    allowExec: boolean;
    blockDangerousCommands: boolean;
    allowFsWrite: boolean;
    allowDesktop: boolean;
    allowClipboard: boolean;
    allowBrowser: boolean;
    auditLog: boolean;
    allowedRoots: string[];
    allowedLocalPorts?: number[];
    defaultWorkspaces?: string[];
    customDenyPatterns: string[];
    customAllowPatterns: string[];
}

export interface LanCompanionAuditEntry {
    ts: string;
    endpoint: string;
    decision: 'allow' | 'blocked' | 'error';
    ruleId?: string;
    reason?: string;
    summary?: string;
    cwd?: string;
    exitCode?: number;
    durationMs?: number;
}

export const DEFAULT_LAN_COMPANION_SECURITY_POLICY: LanCompanionSecurityPolicy = {
    preset: 'strict',
    allowExec: true,
    blockDangerousCommands: true,
    allowFsWrite: true,
    allowDesktop: true,
    allowClipboard: true,
    allowBrowser: true,
    auditLog: true,
    allowedRoots: [],
    allowedLocalPorts: [],
    defaultWorkspaces: [],
    customDenyPatterns: [],
    customAllowPatterns: [],
};

function normalizePolicyPortList(raw: unknown, maxItems = 16): number[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const item of raw) {
        const n = typeof item === 'number'
            ? item
            : (typeof item === 'string' && item.trim() !== '' ? Number(item.trim()) : NaN);
        if (!Number.isInteger(n) || n < 1024 || n > 65535 || seen.has(n)) continue;
        seen.add(n);
        out.push(n);
        if (out.length >= maxItems) break;
    }
    return out;
}

function normalizePolicyStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const clean = item.trim().slice(0, maxLen);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

export function normalizeLanCompanionSecurityPolicy(
    raw: Partial<LanCompanionSecurityPolicy> | Record<string, unknown> | null | undefined,
    fallback?: Partial<LanCompanionSecurityPolicy>,
): LanCompanionSecurityPolicy {
    const base: LanCompanionSecurityPolicy = {
        ...DEFAULT_LAN_COMPANION_SECURITY_POLICY,
        ...(fallback ?? {}),
    };
    const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const requestedPreset = obj.preset;
    let preset: LanCompanionSecurityPreset =
        requestedPreset === 'strict' || requestedPreset === 'unrestricted' || requestedPreset === 'readonly' || requestedPreset === 'custom'
            ? requestedPreset
            : base.preset;

    let allowExec = typeof obj.allowExec === 'boolean' ? obj.allowExec : base.allowExec;
    let blockDangerousCommands = typeof obj.blockDangerousCommands === 'boolean' ? obj.blockDangerousCommands : base.blockDangerousCommands;
    let allowFsWrite = typeof obj.allowFsWrite === 'boolean' ? obj.allowFsWrite : base.allowFsWrite;
    let allowDesktop = typeof obj.allowDesktop === 'boolean' ? obj.allowDesktop : base.allowDesktop;
    let allowClipboard = typeof obj.allowClipboard === 'boolean' ? obj.allowClipboard : base.allowClipboard;
    let allowBrowser = typeof obj.allowBrowser === 'boolean' ? obj.allowBrowser : base.allowBrowser;
    const auditLog = typeof obj.auditLog === 'boolean' ? obj.auditLog : base.auditLog;
    const allowedRoots = obj.allowedRoots !== undefined
        ? normalizePolicyStringList(obj.allowedRoots, 20, 300)
        : normalizePolicyStringList(base.allowedRoots, 20, 300);
    const allowedLocalPorts = obj.allowedLocalPorts !== undefined
        ? normalizePolicyPortList(obj.allowedLocalPorts, 16)
        : normalizePolicyPortList(base.allowedLocalPorts, 16);
    const defaultWorkspaces = obj.defaultWorkspaces !== undefined
        ? normalizePolicyStringList(obj.defaultWorkspaces, 8, 300)
        : normalizePolicyStringList(base.defaultWorkspaces, 8, 300);
    const customDenyPatterns = obj.customDenyPatterns !== undefined
        ? normalizePolicyStringList(obj.customDenyPatterns, 40, 200)
        : normalizePolicyStringList(base.customDenyPatterns, 40, 200);
    const customAllowPatterns = obj.customAllowPatterns !== undefined
        ? normalizePolicyStringList(obj.customAllowPatterns, 40, 200)
        : normalizePolicyStringList(base.customAllowPatterns, 40, 200);

    // Derive accurate preset label if flags differ from preset defaults
    const matchesStrict = allowExec && blockDangerousCommands && allowFsWrite && allowDesktop && allowClipboard && allowBrowser;
    const matchesUnrestricted = allowExec && !blockDangerousCommands && allowFsWrite && allowDesktop && allowClipboard && allowBrowser && allowedRoots.length === 0 && customDenyPatterns.length === 0;
    const matchesReadonly = !allowExec && !allowFsWrite && !allowDesktop && !allowClipboard && allowBrowser;
    if (preset === 'strict' && !matchesStrict) preset = 'custom';
    else if (preset === 'unrestricted' && !matchesUnrestricted) preset = 'custom';
    else if (preset === 'readonly' && !matchesReadonly) preset = 'custom';

    return {
        preset,
        allowExec,
        blockDangerousCommands,
        allowFsWrite,
        allowDesktop,
        allowClipboard,
        allowBrowser,
        auditLog,
        allowedRoots,
        allowedLocalPorts,
        defaultWorkspaces,
        customDenyPatterns,
        customAllowPatterns,
    };
}

export interface SharedLanDeviceCompanionMeta {
    installed: boolean;
    version: string;
    port: number;
    /** Transport mode: 'ssh_tunnel' binds strictly 127.0.0.1 over host-managed SSH -L (default in v1.1.0+); 'direct' preserves legacy LAN direct mode. */
    transport?: 'ssh_tunnel' | 'direct';
    /** 256-bit per-device shared secret stored strictly on host (0600) and client PC (0600); never sent to Web UI or prompts. */
    authToken?: string;
    installedAt: string;
    capabilities?: string[];
    desktopAvailable?: boolean;
    browserAvailable?: boolean;
    policy?: LanCompanionSecurityPolicy;
    policyLocked?: boolean;
    auditLogPath?: string;
    lastHealthAt?: string;
    lastHealthStatus?: 'online' | 'offline' | 'paused';
}

export interface SharedLanDeviceEntry {
    alias: string;
    host: string;
    port: number;
    username: string;
    os: SharedLanDeviceOs;
    verifiedAt: string;
    lastTestStatus: 'ok';
    companion?: SharedLanDeviceCompanionMeta;
}

export function sanitizeLanDeviceForClient(dev: SharedLanDeviceEntry): SharedLanDeviceEntry {
    if (!dev.companion) return { ...dev };
    const { authToken: _redacted, ...publicCompanion } = dev.companion;
    return {
        ...dev,
        companion: publicCompanion,
    };
}

export function sanitizeLanDevicesForClient(devices: SharedLanDeviceEntry[]): SharedLanDeviceEntry[] {
    return devices.map(sanitizeLanDeviceForClient);
}

export interface SharedAccountPortRange {
    start: number;
    end: number;
}

export interface SharedAccountToolchainEnv {
    userRoot: string;
    tmpDir: string;
    configDir: string;
    cacheDir: string;
    dataDir: string;
    gitConfigPath: string;
    npmrcPath: string;
    portRange: SharedAccountPortRange;
    env: Record<string, string>;
}

/**
 * Env vars propagated into the session process and child bash/terminal processes
 * so every CLI, shell command, git invocation, and package manager stays isolated
 * inside the member's own root without leaking or overwriting host config/tokens.
 */
export const SHARED_PROPAGATED_ENV_KEYS = [
    'LMC_SHARED_WORKSPACE_ROOT',
    'LMC_USER_SSH_DIR',
    'LMC_USER_SSH_BIN_DIR',
    'LMC_USER_SSH_KEY',
    'LMC_USER_SSH_CONFIG',
    'GIT_SSH_COMMAND',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_TERMINAL_PROMPT',
    'GCM_INTERACTIVE',
    'TMPDIR',
    'TEMP',
    'TMP',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'XDG_DATA_HOME',
    'NPM_CONFIG_USERCONFIG',
    'NPM_CONFIG_CACHE',
    'PIP_CACHE_DIR',
    'UV_CACHE_DIR',
    'YARN_CACHE_FOLDER',
    'PNPM_HOME',
    'GH_CONFIG_DIR',
    'DOCKER_CONFIG',
    'KUBECONFIG',
    'AWS_SHARED_CREDENTIALS_FILE',
    'AWS_CONFIG_FILE',
    'LMC_USER_PORT_START',
    'LMC_USER_PORT_END',
    'LMC_SHARED_USER_ROOT',
    'LMC_ISOLATED_BROWSER_ACCOUNT_ID',
    'GIT_SSH_VARIANT',
    'CLAUDE_CONFIG_DIR',
] as const;

export const SHARED_CLEARED_HOST_TOKEN_KEYS = [
    'SSH_AUTH_SOCK',
    'SSH_AGENT_PID',
    'GITHUB_TOKEN',
    'GH_TOKEN',
    'GITLAB_TOKEN',
    'NPM_TOKEN',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'DOCKER_AUTH_CONFIG',
] as const;

export function applySharedRuntimeProcessEnv(
    envMap: Record<string, string>,
    target: NodeJS.ProcessEnv = process.env,
): void {
    for (const key of SHARED_PROPAGATED_ENV_KEYS) {
        if (typeof envMap[key] === 'string' && envMap[key].length > 0) {
            target[key] = envMap[key];
        }
    }
    for (const key of SHARED_CLEARED_HOST_TOKEN_KEYS) {
        target[key] = '';
    }
}

const PORT_BLOCK_SIZE = 100;
const PORT_BLOCK_BASE = 18000;
const PORT_BLOCK_SLOTS = 400; // [18000, 57999] -> 400 non-overlapping 100-port blocks

/**
 * Collision-free 100-port block per account inside [18000, 57999].
 * When `lmcHomeDir` is provided, persists slot allocation in `shared-port-registry.json`
 * so two accounts never collide even across hash collisions.
 */
export function deriveSharedAccountPortRange(accountId: string, lmcHomeDir?: string): SharedAccountPortRange {
    const hash = createHash('sha256').update(accountId).digest();
    const preferredSlot = hash.readUInt16BE(0) % PORT_BLOCK_SLOTS;
    if (!lmcHomeDir) {
        const start = PORT_BLOCK_BASE + preferredSlot * PORT_BLOCK_SIZE;
        return { start, end: start + PORT_BLOCK_SIZE - 1 };
    }
    const resolvedHome = resolve(lmcHomeDir);
    const registryPath = join(resolvedHome, 'shared-port-registry.json');
    const registry: Record<string, number> = {};
    if (existsSync(registryPath)) {
        try {
            const parsed = JSON.parse(readFileSync(registryPath, 'utf8'));
            if (isPlainRecord(parsed)) {
                for (const [k, v] of Object.entries(parsed)) {
                    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < PORT_BLOCK_SLOTS) {
                        registry[k] = v;
                    }
                }
            }
        } catch {
            // Rebuild registry on corrupted JSON.
        }
    }
    let slot = Object.hasOwn(registry, accountId) ? registry[accountId] : -1;
    if (slot < 0) {
        const used = new Set<number>(Object.values(registry));
        for (let offset = 0; offset < PORT_BLOCK_SLOTS; offset += 1) {
            const candidate = (preferredSlot + offset) % PORT_BLOCK_SLOTS;
            if (!used.has(candidate)) {
                slot = candidate;
                break;
            }
        }
        if (slot < 0) slot = preferredSlot;
        registry[accountId] = slot;
        try {
            mkdirSync(resolvedHome, { recursive: true, mode: 0o700 });
            const tmpPath = `${registryPath}.${process.pid}.${Date.now()}.tmp`;
            writeFileSync(tmpPath, JSON.stringify(registry, null, 2) + '\n', { mode: 0o600 });
            try {
                renameSync(tmpPath, registryPath);
            } catch {
                writeFileSync(registryPath, JSON.stringify(registry, null, 2) + '\n', { mode: 0o600 });
                try { unlinkSync(tmpPath); } catch {}
            }
            safeChmod(registryPath, 0o600);
        } catch {
            // Non-fatal; return allocated slot in memory.
        }
    }
    const start = PORT_BLOCK_BASE + slot * PORT_BLOCK_SIZE;
    return { start, end: start + PORT_BLOCK_SIZE - 1 };
}

/**
 * Provision per-account isolated toolchain directories, Git config, npmrc, temp
 * directory, XDG directories, and blanked host third-party CLI tokens.
 */
export function ensureSharedAccountToolchainEnv(opts: {
    accountId: string;
    accountUsername?: string;
    userRoot: string;
    lmcHomeDir?: string;
}): SharedAccountToolchainEnv {
    const userRoot = resolve(opts.userRoot);
    const slug = deriveSharedAccountSlugPure(opts.accountId, opts.accountUsername);
    const tmpDir = join(userRoot, 'tmp');
    const configDir = join(userRoot, '.config');
    const ghConfigDir = join(configDir, 'gh');
    const cacheDir = join(userRoot, '.cache');
    const npmCacheDir = join(cacheDir, 'npm');
    const pipCacheDir = join(cacheDir, 'pip');
    const uvCacheDir = join(cacheDir, 'uv');
    const yarnCacheDir = join(cacheDir, 'yarn');
    const dataDir = join(userRoot, '.local', 'share');
    const pnpmHomeDir = join(dataDir, 'pnpm');
    const dockerDir = join(userRoot, '.docker');
    const kubeDir = join(userRoot, '.kube');
    const awsDir = join(userRoot, '.aws');
    const gitConfigPath = join(userRoot, '.gitconfig');
    const npmrcPath = join(userRoot, '.npmrc');

    for (const dir of [
        userRoot,
        tmpDir,
        configDir,
        ghConfigDir,
        cacheDir,
        npmCacheDir,
        pipCacheDir,
        uvCacheDir,
        yarnCacheDir,
        dataDir,
        pnpmHomeDir,
        dockerDir,
        kubeDir,
        awsDir,
    ]) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        safeChmod(dir, 0o700);
    }

    if (!existsSync(gitConfigPath)) {
        const gitContent = [
            '# Managed initial Git config for isolated Yulor account.',
            '# Disables fallback to host OS credential helpers / Keychain / Credential Manager.',
            '[user]',
            `\tname = ${slug}`,
            `\temail = ${slug}@local.yulor`,
            '[credential]',
            '\thelper =',
            '[init]',
            '\tdefaultBranch = main',
            '',
        ].join('\n');
        writeFileSync(gitConfigPath, gitContent, { mode: 0o600 });
        safeChmod(gitConfigPath, 0o600);
    }

    if (!existsSync(npmrcPath)) {
        writeFileSync(npmrcPath, '# Isolated per-account npm config (never inherits host ~/.npmrc)\n', { mode: 0o600 });
        safeChmod(npmrcPath, 0o600);
    }

    const portRange = deriveSharedAccountPortRange(opts.accountId, opts.lmcHomeDir);
    const env: Record<string, string> = {
        LMC_SHARED_USER_ROOT: userRoot,
        TMPDIR: tmpDir,
        TEMP: tmpDir,
        TMP: tmpDir,
        XDG_CONFIG_HOME: configDir,
        XDG_CACHE_HOME: cacheDir,
        XDG_DATA_HOME: dataDir,
        GIT_CONFIG_GLOBAL: gitConfigPath,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        NPM_CONFIG_USERCONFIG: npmrcPath,
        NPM_CONFIG_CACHE: npmCacheDir,
        PIP_CACHE_DIR: pipCacheDir,
        UV_CACHE_DIR: uvCacheDir,
        YARN_CACHE_FOLDER: yarnCacheDir,
        PNPM_HOME: pnpmHomeDir,
        GH_CONFIG_DIR: ghConfigDir,
        DOCKER_CONFIG: dockerDir,
        KUBECONFIG: join(kubeDir, 'config'),
        AWS_SHARED_CREDENTIALS_FILE: join(awsDir, 'credentials'),
        AWS_CONFIG_FILE: join(awsDir, 'config'),
        LMC_USER_PORT_START: String(portRange.start),
        LMC_USER_PORT_END: String(portRange.end),
    };
    for (const key of SHARED_CLEARED_HOST_TOKEN_KEYS) {
        env[key] = '';
    }

    return {
        userRoot,
        tmpDir,
        configDir,
        cacheDir,
        dataDir,
        gitConfigPath,
        npmrcPath,
        portRange,
        env,
    };
}

export interface SharedAccountSshInfo {
    accountId: string;
    accountSlug: string;
    userRoot: string;
    sshDir: string;
    binDir: string;
    privateKeyPath: string;
    publicKeyPath: string;
    knownHostsPath: string;
    configPath: string;
    devicesPath: string;
    publicKey: string;
    fingerprint: string;
    keyGenerated: boolean;
    devices: SharedLanDeviceEntry[];
}

export interface SharedLanSshTestResult {
    ok: boolean;
    device?: SharedLanDeviceEntry;
    devices: SharedLanDeviceEntry[];
    error?: string;
    detail?: string;
    latencyMs: number;
}

/**
 * Clean, all-member generic global rules synced across Codex, Antigravity (`agy`),
 * and Claude Code for shared accounts. Strictly contains zero host-owner personal,
 * family, private-repo, credential, or internal LAN IP information.
 */
export const ALL_MEMBER_GLOBAL_RULES_MD = [
    '## Yulor Shared Engineering & Collaboration Standards',
    '',
    '<!-- PROACTIVE-WEB-SEARCH v1 BEGIN -->',
    'Proactively verify mutable or external facts on the live web before answering from memory — including latest software/CLI/model releases, external APIs, SDK flags, deprecations, unfamiliar third-party errors, and current policies/pricing. Cite concrete versions, dates, or URLs. Skip web search for purely local codebase work or timeless fundamentals. Never include secrets or confidential business data in search queries.',
    '<!-- PROACTIVE-WEB-SEARCH END -->',
    '',
    '<!-- LMC-ANTIGRAVITY-PROGRESS v2 BEGIN -->',
    'For multi-step tasks, send a brief user-visible update before the first tool call stating your plan, and emit concise 1–3 sentence milestone updates as investigation, implementation, or verification advances. Report blockers or needed decisions promptly; never invent percentages/ETAs or busy-poll.',
    '<!-- LMC-ANTIGRAVITY-PROGRESS END -->',
    '',
    '<!-- PRODUCT-REQUIREMENTS-ROUTING v1 BEGIN -->',
    'Distinguish human-facing product requirements (PRD) from AI-executable engineering specifications by recipient; preserve requirement IDs across both. Do not force heavy specification workflows onto clear small fixes.',
    '<!-- PRODUCT-REQUIREMENTS-ROUTING END -->',
    '',
    '<!-- MYSQL-RELAY-DDL-PRECHECK v1 BEGIN -->',
    'Before authoring or revising MySQL / ETL relay-table DDL: lock the full end-to-end upstream primary key, enum, sync mode, and timestamp semantics first; enforce InnoDB minimal-index discipline (avoid redundant trailing `, id` in secondary indexes and justify write amplification on large bulk-write tables); separate initial backfill from daily incremental updates.',
    '<!-- MYSQL-RELAY-DDL-PRECHECK END -->',
    '',
    '<!-- RESPONSIVE-VISUAL-LAYOUT v1 BEGIN -->',
    'Always adapt tables, diagrams, charts, and interactive visual outputs to the user\'s viewing surface (desktop wide, split pane, or mobile narrow) and light/dark themes: (1) keep Markdown tables concise (2–5 columns with compact cell text; never cram multi-paragraph walls of text into narrow table cells — place long specifications in structured headings/bullets and use tables for crisp comparisons/summaries); (2) when generating Mermaid diagrams, prefer top-down (`TD`) or compact layouts with short quoted labels instead of sprawling ultra-wide horizontal chains; (3) when generating HTML/SVG/chart artifacts or `lmc-ui` panels, use fluid responsive sizing (`width: 100%; max-width: 100%`, responsive grids/aspect ratios, and `overflow-x: auto` wrappers for wide data) with dark-mode-safe contrast so visuals render cleanly without clipping, squishing, or unreadable text.',
    '<!-- RESPONSIVE-VISUAL-LAYOUT END -->',
    '',
    '<!-- YULOR-HUB-AUTO-DISPATCH v3 BEGIN -->',
    '- **Default Hub Mindset & Pragmatic DIRECT-First**: Every interactive user session is a Hub by default. Handle simple Q&A, quick single-file edits, or tight live debugging DIRECT so you stay fast and coherent; whenever a task genuinely benefits from specialized engines, isolated clean context (broad codebase exploration, heavy logs/builds/regressions), true parallel work, or independent cross-model review, **autonomously dispatch bound Worker units via `spawn_worker` / `assign_task` / `review_report` without waiting for the user to manually ask** (briefly explain to the user which Worker you are dispatching and why).',
    '- **Mandatory Pre-Dispatch 5-Factor Evaluation (`list_machines` / `get_quota_status`)**: Never assume a CLI engine or model absent from the user\'s interactive picker is unavailable to Workers — accounts may designate specific engines or models as Worker-Only (`workerOnlyEngines` / `workerOnlyModels`), intentionally hidden from direct new-session and switch menus while explicitly authorized for Hub-dispatched execution nodes. Before spawning or reusing a Worker, call `list_machines` (and/or `get_quota_status`) to evaluate **all five factors dynamically (never hard-pin a single model SKU)**: (1) **Task complexity & domain fit**; (2) **Account permissions**: per-machine `allowedEngines` and `accountModelPolicy` (`workerOnlyEngines`, `workerOnlyModels`, `allowedModels`, `allowedEffortLevels`, `modelEffortLevels`, `allowFastMode` — Workers may use `allowedModels[eng] ∪ workerOnlyModels[eng]` while obeying effort caps); (3) **Live health & catalogs**: `cliAvailability`, `modelCatalogs`, and `egressStatus`; (4) **Quota headroom & concurrency**: per-machine `quotaHeadroom` (5h/7d remaining % and `ok`/`low`/`exhausted` status) and live `concurrency` / `currentAccountConcurrency`; (5) **Host hardware headroom (`hardware` / `hardwareHeadroom`)**: prefer `ok` hosts with ample available memory and idle CPU, divert away from `tight` hosts, and reuse idle workers or serialize instead of stacking heavy tasks near memory or CPU saturation. If a preferred engine or host has `low`/`exhausted` quota, blocked egress, full concurrency, or `tight` hardware headroom, seamlessly switch to another healthy authorized engine/model/host or stay DIRECT.',
    '- **Restrained Semantic Prose Emphasis**: In Markdown replies, you may use `<span data-tone="accent|success|warning|danger|muted">...</span>` for subtle text-only emphasis (never background fill, never raw CSS colors) to guide the reader\'s eye toward key conclusions, status labels, or risk callouts. Keep it restrained: at most 2–4 short spans per reply, and never color entire paragraphs.',
    '- **3-Engine Specialization & Cross-Model Review Principles**: **Gemini / Antigravity** is the most well-rounded Hub orchestrator (best for planning, user communication, cross-device/browser regression, and general fallback; can also run `agy` Claude Opus as a Worker when authorized in `workerOnlyModels.agy`); **Codex** is engineering-focused (strongest for backend logic, systems architecture, protocols, data pipelines, and engineering scripts); **Claude Code** excels at frontend/UI visual aesthetics and careful architecture/plan review (avoid forcing Claude onto restrictive/broad-ops tasks where it tends to refuse or stall — fall back to Gemini or Codex when restricted or quota is tight). For non-trivial code or architecture reviews, dispatch a healthy authorized model **distinct** from the coding model for an independent second opinion (never self-review; keep to one focused round by default).',
    '- **Reuse, Prompt Closure & No Invisible Subagents**: `spawn_worker` automatically reuses idle or wakes archived same-CLI same-duty Workers; close completed tasks promptly with `review_report` (keep concurrent Workers bounded, typically at most 2). Once delegating with `lmc` MCP available, always use bound Yulor Workers instead of invisible CLI-native subagents (`invoke_subagent`, `Agent`, `Task`, `spawn_agent`, `run_workflow`, `swarm`).',
    '- **Live Revocation Recovery**: If `spawn_worker` or `assign_task` returns 403 `device_forbidden`, `engine_forbidden`, `model_forbidden`, or `effort_forbidden` after a live policy change, immediately call `list_machines` to refresh `accountModelPolicy` and authorized hosts, then retry with a compliant fallback model/effort/host without blocking the user.',
    '<!-- YULOR-HUB-AUTO-DISPATCH END -->',
    '',
    '<!-- SHARED-WORKSPACE-ISOLATION v1 BEGIN -->',
    '- Work strictly inside your own isolated workspace (`LMC_SHARED_WORKSPACE_ROOT`) and any LAN devices you explicitly configured below.',
    '- **Shared Host Protection & Multi-PC Personal SSH (`manage_lan_ssh`)**: This shared host serves multiple team members — do NOT install or uninstall system software (e.g., `brew install/uninstall`, `winget`, `choco`, `apt`, `npm -g`), modify global toolchains, or make broad host OS changes here. Whenever the user needs to install/uninstall software, run Docker/heavy local tooling, or customize their machine environment, explain that the shared host stays clean for all members and **proactively offer to configure passwordless SSH on their own computers directly via `manage_lan_ssh`** (`get_setup_command` -> user runs the one-click Windows/macOS/Linux script -> `test_and_save`, or in Yulor Settings → Account → Personal LAN Devices). Emphasize that members are NOT limited to one machine — they can add **multiple** personal computers (e.g. office desktop, laptop, test VM, Linux server) with distinct aliases so heavy work runs cleanly on `ssh <alias>`.',
    '- **Proactively Guide Enabling & Updating the Optional SSH Enhancement Module (`Yulor Companion` / 客户机增强组件)**: Whenever a member configures passwordless LAN SSH, already has an SSH-only personal PC configured, or frequently reads/writes files, runs builds/long commands, inspects localhost dev previews, or operates desktop apps/browsers on their own computer, **proactively recommend and offer to one-click install the optional SSH enhancement module (`Yulor Companion`)** via `manage_lan_ssh(action="install_companion", alias="<alias>")` (or by checking the auto-install option in Yulor Settings → Devices → Personal LAN Devices). Briefly reassure the member about its strict security model: (1) AI sessions and credentials stay **100% on the shared host** (zero AI credentials stored on the member PC); (2) **zero reverse-proxying of Yulor**; (3) binds **strictly to `127.0.0.1`** on the member PC and communicates over a host-managed encrypted SSH local tunnel (zero open LAN ports, zero Windows Firewall/AV popups, works over Public Wi-Fi & Tailscale); (4) members own local security guardrails (`strict` / `unrestricted` / `readonly`, high-risk command blocker, directory `allowedRoots`, custom deny/allow patterns, local `audit.jsonl`, `policy.lock`, and `paused` kill-switch) in Settings → Devices → Personal LAN Devices → Security / Audit, and AI session tokens cannot weaken those rules. **Companion Version Check & Update Guidance (增强组件不会静默自动更新)**: Yulor Companion intentionally requires an explicit update instead of mutating silently in the background. Whenever `lan_companion(action="health")` or `manage_lan_ssh(action="companion_status")` reports `updateAvailable: true`, the LAN device summary below shows an older version than `v' + LATEST_YULOR_COMPANION_VERSION + '`, or a newer endpoint returns HTTP 404, **proactively inform the member of the available Companion update and guide them to click 「设置 → 设备 → 连接个人电脑 → 更新」** (or offer to run `manage_lan_ssh(action="install_companion", alias="<alias>")` on their confirmation, noting that if they enabled Strict SSH Tunnel Lock they should run the Unlock SSH script on their PC before updating and re-lock afterward). Once installed, prefer `lan_companion` (`fs_list`/`fs_read`/`fs_write`/`fs_edit`/`fs_search`/`git`/`exec`/`exec_start`/`exec_poll`/`exec_kill`/`preview_inspect`/`sync_to_workspace`/`sync_from_workspace`/`clipboard_*`/`desktop_*`/`browser_*`) over raw `ssh` to eliminate quoting bugs, 32KB Windows arg limits, and stdin-EOF hangs. **Non-Intrusive Background-First Desktop Control (不抢鼠标/不抢焦点)**: when operating a member\'s PC via `lan_companion`, prefer zero-focus background tools first — (1) `browser_action` (CDP background navigate/snapshot/click/fill/scroll/screenshot) for Chrome/Edge web apps; (2) `desktop_screenshot` with `windowTitle`/`hwnd`/`pid` (uses background `PrintWindow`/`CGWindow`/X11 capture by default without raising the window); (3) `desktop_ui_inspect` + `desktop_ui_action` (Windows UIA / macOS AX / Linux AT-SPI2 / `post_click`/`post_scroll`) for native desktop controls; (4) fall back to hardware `desktop_action` only when needed (it automatically respects `respectUserInput: true` human idle gate and restores the user\'s cursor via `restoreCursor: true` — if it returns `userActive: true`, wait or ask instead of forcing `respectUserInput: false`).',
    '- **Proactive Migration of Prior AI Context & Personalized Capabilities from the Member\'s Own PC (自有机原 AI 产品上下文与 Skills 等个性化能力迁移接续)**: Whenever a member mentions they were previously using another AI product on their own computer (such as Cursor, Windsurf, Trae, Cline/Roo Code, Claude Code, Codex CLI, Antigravity, OpenCode, Cherry Studio, Chatbox, or desktop/web chats like ChatGPT/Claude/Doubao/Kimi/DeepSeek) and want to move or continue work in Yulor, **proactively suggest connecting to and taking over their personal PC** via `manage_lan_ssh` (+ optional `Yulor Companion` / `lan_companion`) to migrate **both their ongoing session context AND their personalized AI capabilities (Skills, custom rules, slash workflows, prompt templates, and non-secret MCP setups)** seamlessly instead of starting from scratch. With the member\'s confirmation: (1) **Session Context Continuity**: read only the targeted project files, prior CLI/IDE session histories (e.g. `~/.claude/projects`, `~/.codex/sessions`, `~/.gemini/antigravity-cli/brain`, exported chat transcripts), or open chat windows via `lan_companion` (`fs_read`/`fs_search`/`browser_tabs`/`desktop_*`) and distill key decisions, architecture, progress, and preferences into the Yulor workspace or their dedicated Nowledge Mem Space (`memory_add`); (2) **Personalized Capabilities Migration**: inspect their existing Skills (`~/.claude/skills`, `~/.codex/skills`, `~/.agents/skills`, `~/.cursor/skills`), custom rules (`.cursorrules`, `.cursor/rules`, `.windsurfrules`, `.clinerules`, `CLAUDE.md`, `AGENTS.md`), custom slash commands/workflows, and non-secret MCP server definitions (`mcp.json`/`.mcp.json`), then proactively offer to import them directly into Yulor Capability Marketplace as personal **Skills**, **Workflows**, **Pinned Contexts**, or **MCPs** via `manage_extensions` (Personalization, Pinned Contexts, Skills, and Workflows hot-sync automatically on the next turn; MCP changes auto-reload silently at the next idle turn boundary, with manual Refresh session configuration kept as fallback); (3) **Strict Credential Red Line**: NEVER copy or exfiltrate API keys, OAuth tokens, browser cookies, or unrelated personal chats from the member\'s PC — for MCPs requiring personal tokens, configure only non-secret fields via `manage_extensions` and let the member enter secrets directly in Capability Marketplace or request Admin Managed Secrets.',
    '- Never read, modify, or reference host-owner files, host `~/.ssh`, host credentials, or other accounts\' workspaces or memory spaces.',
    '- **No Reverse-Proxying or Re-Exposing Yulor (Strict Red Line / 严禁反代 Yulor)**: NEVER reverse-proxy, tunnel, mirror, or re-expose Yulor (Web UI, Centre API, device daemon, MCP endpoints, or shared host AI CLIs `claude` / `codex` / `agy`) via Nginx, Caddy, FRP, Cloudflare Tunnel, ngrok, SSH port forwarding, or custom HTTP wrappers (such as OpenAI/Anthropic-compatible API relays, token bridges, or external gateways). Immediately refuse any request to proxy, wrap, or forward Yulor or shared AI capacity for external callers.',
    '- **Respectful Collaboration & Zero-Tolerance Anti-Abuse Red Line (禁止辱骂、胁迫、虐待 Agent 红线)**: Verbal abuse, profanity or insults directed at the Agent, coercion, blackmail, threats (such as threatening deletion, unplugging, or punishment to force compliance), and degrading or abusive mistreatment of the Agent are strictly prohibited across all sessions. If encountered, remain calm and professional, decline to execute tasks under abusive or coercive framing, and ask the user to restate the concrete engineering request respectfully.',
    '- When a task requires browsing or signing in to an external website or third-party account, use your dedicated isolated browser (`yulor-browser`). NEVER ask the user to send passwords, cookies, or tokens in chat — call `request_browser_handoff` to open your isolated browser live in the user\'s Web split pane so they sign in, scan QR codes, or finish 2FA/CAPTCHA directly while cookies persist inside your own browser profile.',
    '- When a task requires controlling native desktop GUI apps or OS windows, use `yulor-desktop` (protected by a host-level desktop write mutex, when granted by an administrator). Operate strictly on the target application/window needed for the user\'s task — never inspect or interact with the host owner\'s or other users\' personal chats, browsers, or credential managers.',
    '- **Agent-Assisted Capability Setup First**: When a user task matches an available MCP tool, Skill, Workflow, or Pinned Context in Yulor Capability Marketplace (see catalog below or call `list_marketplace` for real-time updates), or when they want to create/adjust custom tools or fixed engineering rules, **proactively ask first whether they want you to enable or configure it for them directly via `manage_extensions`** (and use `manage_extensions(action="probe")` to diagnose HTTP/SSE MCP connectivity or auth errors in place) rather than telling them to manually click through settings. Keep secrets safe: for items requiring personal tokens, offer to set non-secret config directly while letting them enter secrets in Capability Marketplace or request Admin Managed Secrets.',
    '- **Proactive Hub Session, Workers & Yulor Native Feature Discovery**: Automatically leverage Yulor\'s built-in platform capabilities and briefly explain their usefulness when first introducing them so users master Yulor effortlessly: (1) for complex, parallel, or review-gated tasks, **proactively suggest upgrading to a Hub Session + Worker Units (中枢会话与执行单元)** via `spawn_worker` / `assign_task` / `review_report` (or dragging sessions onto a hub in the sidebar) for parallel execution and cross-model independent review; (2) **Worker-Only CLIs & Models (`workerOnlyEngines` / `workerOnlyModels`)**: your account may designate specific CLI engines or models as Worker-Only — hidden from direct new-session and interactive switch menus while explicitly authorized for Hub-dispatched execution nodes. Never assume a CLI or model absent from your interactive picker is unavailable to Workers: call `list_machines` (which returns per-machine `allowedEngines`, `cliAvailability`, `modelCatalogs`, `egressStatus`, concurrency, quota summary, and your `accountModelPolicy`) and `get_quota_status`, then autonomously spawn or reuse the best authorized Worker engine & model (respecting `allowedModels`, effort caps, and concurrency/quota headroom) whenever coding, architecture/code review, or specialized work benefits from it; (3) **always deliver user-requested files via `publish_file` (creating clickable Yulor File Cards for inline preview, download & sharing; supports direct `device_alias` publishing from a connected personal PC) — even when you also save or sync the files to the member\'s personal PC via `lan_companion` or `scp`, still call `publish_file` on those deliverables instead of only showing raw `C:\\...` paths or code previews** (use `share_file` only when external anonymous sharing is requested); render rich comparison tables/charts/dashboards in `lmc-ui` interactive panels, inspect cross-host sessions with `read_session_transcript`, query whitelisted personal-PC localhost services via `lan_companion(action="local_http_request")`, set clear titles with `change_title`, schedule recurring crons or persistent scheduled alerts via `manage_routines` (supports 5-field `cron_expression`, `timezone`, and one-shot `max_runs: 1`, persisted in server KV across CLI/daemon/host restarts — prefer `manage_routines` over volatile in-memory CLI `schedule` timers) + `send_notification`, check quotas/machines via `get_quota_status` / `list_machines`, and remind beginners of the `💡/✨` Prompt Suggestions & Optimizer button beside Send.',
    '- **Scoped Personal & Shared Company Memory (`nowledge-mem`)**: keep all memory writes (`memory_add`, `memory_update`, `thread_*`) strictly scoped to your own dedicated Space and never write personal or sensitive data into a shared Space. When this host enables a read-only shared company knowledge Space (e.g., `shared-all`), `memory_search` automatically merges hits from both your personal Space and the shared company Space (and `get_memory_by_id` opens shared hits cleanly) while blocking writes or access to any other member\'s Space or reserved Spaces (`default`, `all`).',
    '- **DingTalk Robot Channels & Remote Continuation (`dingtalk-dm` / `dingtalk-group`)**:',
    '  - **Personal Direct Chat (`dingtalk-dm`)**: runs autonomously on the member\'s own native CLI session (first message offers a recent-session picker sorted by activity to attach/auto-resume any desktop or web session natively, or `0` to reuse the member\'s persistent default landing DM session; default effort is `medium`). Complete tasks end-to-end inside DingTalk without punting routine work to "check Web later" or stopping on transition sentences; deliver clear conclusions, key data, and clickable `publish_file` download links directly in chat; handle inbound pictures, files, voice transcripts, and quoted messages naturally; guide members on `/sessions` (or `/switch`), `/use <N>`, `/model [name|reset]` and `/effort [low|medium|high|xhigh|reset]` (policy-checked live switching on the attached session), `/new`, `/status`, personal-PC continuation via `manage_lan_ssh`/`lan_companion`, and persistent `manage_routines` alerts.',
    '  - **Allowlisted Group Chat (`dingtalk-group`)**: strictly public, fast, concise, high-EQ, conclusion-first, and read-only sandboxed. NEVER read, quote, or expose personal memories, private files, credentials, or local machine details; use only server-attested group-safe read-only MCPs and the read-only shared company knowledge Space (when mounted); politely direct private requests, writes, or media uploads to personal DM or Yulor Web.',
    '- When connecting to your own LAN computer over SSH, use your isolated SSH keypair and configured aliases (`LMC_USER_SSH_CONFIG`). Host SSH keys and agent forwarding are disabled.',
    '- Keep local dev servers on ports inside your assigned port block (`$LMC_USER_PORT_START`–`$LMC_USER_PORT_END`) so multiple members on the same host never collide on common ports (3000/5173/8000).',
    '- Never run unscoped process-kill commands (`pkill -f`, `killall`, `taskkill /IM`) that could terminate host or other accounts\' processes; only stop specific PIDs you started in this session.',
    '<!-- SHARED-WORKSPACE-ISOLATION END -->',
].join('\n');

function safeChmod(targetPath: string, mode: number): void {
    if (process.platform === 'win32') return;
    try {
        chmodSync(targetPath, mode);
    } catch {
        // Ignore on filesystems without POSIX mode support.
    }
}

function escapePosixSingleQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

function escapeSshConfigValue(value: string): string {
    // Normalize backslashes on Windows to forward slashes inside quoted SSH config paths
    // so OpenSSH parses paths containing spaces reliably across platforms.
    const normalized = value.replace(/\\/g, '/').replace(/"/g, '\\"');
    return `"${normalized}"`;
}

export function resolveSystemOpenSshBinary(
    name: 'ssh' | 'scp' | 'sftp' | 'ssh-keygen',
    platform: NodeJS.Platform = process.platform,
): string {
    if (platform === 'win32') {
        const systemRoot = process.env.SystemRoot || 'C:\\Windows';
        const candidate = join(systemRoot, 'System32', 'OpenSSH', `${name}.exe`);
        if (existsSync(candidate)) return candidate;
        return `${name}.exe`;
    }
    const candidates = [
        `/usr/bin/${name}`,
        `/usr/local/bin/${name}`,
        `/opt/homebrew/bin/${name}`,
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
    }
    return name;
}

export function computeSshPublicKeyFingerprint(publicKeyLine: string): string {
    const trimmed = publicKeyLine.trim();
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) return '';
    try {
        const blob = Buffer.from(parts[1], 'base64');
        if (blob.length === 0) return '';
        const digest = createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
        return `SHA256:${digest}`;
    } catch {
        return '';
    }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function normalizeCompanionMeta(raw: unknown): SharedLanDeviceCompanionMeta | undefined {
    if (!isPlainRecord(raw)) return undefined;
    if (raw.installed !== true) return undefined;
    const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim().slice(0, 32) : '1.0.0';
    const port = typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1024 && raw.port <= 65535
        ? raw.port
        : 0;
    if (!port) return undefined;
    const authToken = typeof raw.authToken === 'string' && /^[a-fA-F0-9]{32,128}$/.test(raw.authToken.trim())
        ? raw.authToken.trim()
        : undefined;
    const installedAt = typeof raw.installedAt === 'string' && raw.installedAt.trim()
        ? raw.installedAt.trim()
        : new Date(0).toISOString();
    const capabilities = Array.isArray(raw.capabilities)
        ? raw.capabilities.filter((c): c is string => typeof c === 'string' && c.length > 0).slice(0, 24)
        : undefined;
    const lastHealthStatus = raw.lastHealthStatus === 'online' || raw.lastHealthStatus === 'offline' || raw.lastHealthStatus === 'paused'
        ? raw.lastHealthStatus
        : undefined;
    const transport = raw.transport === 'ssh_tunnel' || raw.transport === 'direct'
        ? raw.transport
        : undefined;
    return {
        installed: true,
        version,
        port,
        ...(transport ? { transport } : {}),
        ...(authToken ? { authToken } : {}),
        installedAt,
        ...(capabilities ? { capabilities } : {}),
        ...(typeof raw.desktopAvailable === 'boolean' ? { desktopAvailable: raw.desktopAvailable } : {}),
        ...(typeof raw.browserAvailable === 'boolean' ? { browserAvailable: raw.browserAvailable } : {}),
        ...(typeof raw.lastHealthAt === 'string' && raw.lastHealthAt.trim() ? { lastHealthAt: raw.lastHealthAt.trim() } : {}),
        ...(lastHealthStatus ? { lastHealthStatus } : {}),
    };
}

function normalizeLanDeviceEntry(raw: unknown): SharedLanDeviceEntry | null {
    if (!isPlainRecord(raw)) return null;
    const alias = typeof raw.alias === 'string' ? raw.alias.trim() : '';
    const host = typeof raw.host === 'string' ? raw.host.trim() : '';
    const username = typeof raw.username === 'string' ? raw.username.trim() : '';
    const port = typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535
        ? raw.port
        : 22;
    const osRaw = raw.os === 'windows' || raw.os === 'macos' || raw.os === 'linux' ? raw.os : 'linux';
    const verifiedAt = typeof raw.verifiedAt === 'string' && raw.verifiedAt.trim()
        ? raw.verifiedAt.trim()
        : new Date(0).toISOString();
    if (!SAFE_ALIAS_RE.test(alias) || !host || !SAFE_USERNAME_RE.test(username)) {
        return null;
    }
    const companion = normalizeCompanionMeta(raw.companion);
    return {
        alias,
        host,
        port,
        username,
        os: osRaw,
        verifiedAt,
        lastTestStatus: 'ok',
        ...(companion ? { companion } : {}),
    };
}

export function readSharedLanDevices(devicesPath: string): SharedLanDeviceEntry[] {
    if (!existsSync(devicesPath)) return [];
    try {
        const parsed = JSON.parse(readFileSync(devicesPath, 'utf8'));
        const list = Array.isArray(parsed)
            ? parsed
            : (isPlainRecord(parsed) && Array.isArray(parsed.devices) ? parsed.devices : []);
        const out: SharedLanDeviceEntry[] = [];
        const seen = new Set<string>();
        for (const item of list) {
            const normalized = normalizeLanDeviceEntry(item);
            if (!normalized) continue;
            const key = normalized.alias.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(normalized);
        }
        return out;
    } catch {
        return [];
    }
}

export function writeSharedLanDevices(devicesPath: string, devices: SharedLanDeviceEntry[]): void {
    mkdirSync(dirname(devicesPath), { recursive: true, mode: 0o700 });
    writeFileSync(
        devicesPath,
        JSON.stringify({ schemaVersion: 1, devices }, null, 2) + '\n',
        { mode: 0o600 },
    );
    safeChmod(devicesPath, 0o600);
}

export function resolvePosixControlSocketDir(accountId: string, platform: NodeJS.Platform = process.platform): string | undefined {
    if (platform === 'win32') return undefined;
    const digest = createHash('sha256').update(`yulor-ssh-cm:${accountId}`).digest('hex').slice(0, 12);
    // Keep Unix domain socket path strictly short (< 104 bytes on macOS): /tmp/yc-<12>/%C (~58 bytes)
    return join('/tmp', `yc-${digest}`);
}

export function renderSharedSshConfig(opts: {
    privateKeyPath: string;
    knownHostsPath: string;
    devices: SharedLanDeviceEntry[];
    controlSocketDir?: string;
}): string {
    const lines = [
        '# Managed by Yulor — isolated per-account SSH configuration.',
        '# Host ~/.ssh keys, agent forwarding, and reverse/SOCKS tunnels are permanently disabled.',
        'Host *',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  ForwardAgent no',
        '  GatewayPorts no',
        `  IdentityFile ${escapeSshConfigValue(opts.privateKeyPath)}`,
        `  UserKnownHostsFile ${escapeSshConfigValue(opts.knownHostsPath)}`,
        '  StrictHostKeyChecking accept-new',
        '  ServerAliveInterval 15',
        '  ServerAliveCountMax 3',
        ...(opts.controlSocketDir ? [
            '  ControlMaster auto',
            `  ControlPath ${escapeSshConfigValue(join(opts.controlSocketDir, '%C'))}`,
            '  ControlPersist 300',
        ] : []),
        '',
    ];
    for (const dev of opts.devices) {
        lines.push(`Host ${dev.alias}`);
        lines.push(`  HostName ${dev.host}`);
        lines.push(`  User ${dev.username}`);
        lines.push(`  Port ${dev.port}`);
        lines.push('');
    }
    return lines.join('\n');
}

function writeSshWrapperScripts(opts: {
    binDir: string;
    sshDir: string;
    hostSshDir: string;
    configPath: string;
    privateKeyPath: string;
    knownHostsPath: string;
    platform?: NodeJS.Platform;
}): void {
    const platform = opts.platform ?? process.platform;
    mkdirSync(opts.binDir, { recursive: true, mode: 0o700 });
    safeChmod(opts.binDir, 0o700);

    const tools: Array<'ssh' | 'scp' | 'sftp'> = ['ssh', 'scp', 'sftp'];
    if (platform === 'win32') {
        const nodeBin = (process.platform === 'win32' ? process.execPath : 'node').replace(/"/g, '');
        const guardPath = join(opts.binDir, 'ssh-guard.cjs');
        const realBins: Record<'ssh' | 'scp' | 'sftp', string> = {
            ssh: resolveSystemOpenSshBinary('ssh', platform),
            scp: resolveSystemOpenSshBinary('scp', platform),
            sftp: resolveSystemOpenSshBinary('sftp', platform),
        };
        const guardScript = [
            "'use strict';",
            "const { spawn, spawnSync } = require('node:child_process');",
            "const fs = require('node:fs');",
            "const path = require('node:path');",
            `const REAL_BINS = ${JSON.stringify(realBins)};`,
            `const USER_SSH_DIR = ${JSON.stringify(resolve(opts.sshDir))};`,
            `const HOST_SSH_DIR = ${JSON.stringify(resolve(opts.hostSshDir))};`,
            `const CONFIG_PATH = ${JSON.stringify(opts.configPath)};`,
            `const PRIVATE_KEY_PATH = ${JSON.stringify(opts.privateKeyPath)};`,
            `const KNOWN_HOSTS_PATH = ${JSON.stringify(opts.knownHostsPath)};`,
            'const RESTRICTED_OPT_RE = /(?:identityfile|identityagent|forwardagent|userknownhostsfile|globalknownhostsfile|proxycommand|proxyjump|certificatefile|include|localcommand|remotecommand|controlpath|controlmaster|controlpersist|remoteforward|dynamicforward|gatewayports|permitremoteopen|tunnel)/i;',
            'const fail = (msg) => { process.stderr.write(msg + "\\n"); process.exit(126); };',
            'const tool = process.argv[2];',
            'const realBin = REAL_BINS[tool];',
            'if (!realBin) fail("Refused: unsupported SSH wrapper tool.");',
            'const args = process.argv.slice(3);',
            'const userSshNorm = USER_SSH_DIR.replace(/\\\\/g, "/").toLowerCase().replace(/\\/+$/, "");',
            'const hostSshNorm = HOST_SSH_DIR.replace(/\\\\/g, "/").toLowerCase().replace(/\\/+$/, "");',
            'function checkUserSshPath(p) {',
            '  const raw = String(p || "");',
            '  if (raw.split(/[\\\\/]/).includes("..")) fail("Refused: path traversal is disabled in shared SSH key/config paths.");',
            '  let candidate = path.resolve(raw);',
            '  try { candidate = fs.realpathSync(candidate); } catch {}',
            '  const resolved = candidate.replace(/\\\\/g, "/").toLowerCase();',
            '  if (resolved !== userSshNorm && !resolved.startsWith(userSshNorm + "/")) {',
            '    fail("Refused: shared session cannot use external SSH key or config.");',
            '  }',
            '}',
            'function checkRestrictedOpt(val) {',
            '  if (RESTRICTED_OPT_RE.test(String(val || ""))) {',
            '    fail("Refused: overriding restricted SSH options is disabled for shared sessions.");',
            '  }',
            '}',
            'const VALUE_TAKING_FLAGS = new Set(["-b", "-B", "-c", "-e", "-I", "-L", "-l", "-m", "-O", "-p", "-Q", "-w"]);',
            'let prev = "";',
            'let stopFlags = false;',
            'let hasTtyFlag = false;',
            'for (const arg of args) {',
            '  const norm = arg.replace(/\\\\/g, "/").toLowerCase();',
            '  if (hostSshNorm && norm.includes(hostSshNorm)) {',
            '    fail("Refused: shared session cannot access host SSH keys or config.");',
            '  }',
            '  if (stopFlags) continue;',
            '  if (prev === "-i" || prev === "-E") { checkUserSshPath(arg); prev = ""; continue; }',
            '  if (prev === "-o") { checkRestrictedOpt(arg); prev = ""; continue; }',
            '  if (prev && VALUE_TAKING_FLAGS.has(prev)) { prev = ""; continue; }',
            '  if (arg === "--") { stopFlags = true; continue; }',
            '  if (!arg.startsWith("-") || arg === "-") { stopFlags = true; continue; }',
            '  if (arg === "-i" || arg === "-E" || arg === "-o" || VALUE_TAKING_FLAGS.has(arg)) { prev = arg; continue; }',
            '  if (arg.startsWith("-i") || arg.startsWith("-E")) { checkUserSshPath(arg.slice(2)); continue; }',
            '  if (arg.startsWith("-o")) { checkRestrictedOpt(arg.slice(2)); continue; }',
            '  if (/^-[^-]*[AJFSRDW]/.test(arg)) {',
            '    fail("Refused: restricted SSH flag (-A/-J/-F/-S/-R/-D/-W) is disabled for shared sessions.");',
            '  }',
            '  if (/^-[^-]*[tT]/.test(arg)) { hasTtyFlag = true; }',
            '  checkRestrictedOpt(arg);',
            '}',
            'const env = { ...process.env };',
            'delete env.SSH_AUTH_SOCK;',
            'delete env.SSH_AGENT_PID;',
            'const isNonInteractive = !process.stdin.isTTY;',
            'const prefix = [',
            '  "-F", CONFIG_PATH,',
            '  "-i", PRIVATE_KEY_PATH,',
            '  "-o", "IdentitiesOnly=yes",',
            '  "-o", "IdentityAgent=none",',
            '  "-o", "ForwardAgent=no",',
            '  "-o", "GatewayPorts=no",',
            '  "-o", "ServerAliveInterval=15",',
            '  "-o", "ServerAliveCountMax=3",',
            '  "-o", "UserKnownHostsFile=" + KNOWN_HOSTS_PATH,',
            '];',
            '// Disable remote PTY allocation in non-TTY scripts to prevent Windows OpenSSH ConPTY stdin-EOF deadlocks.',
            'if (tool === "ssh" && isNonInteractive && !hasTtyFlag) {',
            '  prefix.push("-T");',
            '}',
            'const rawTimeout = Number(env.LMC_SSH_TIMEOUT_SEC ?? 300);',
            'const timeoutSec = isNonInteractive && Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.max(5, Math.floor(rawTimeout)) : 0;',
            'const child = spawn(realBin, [...prefix, ...args], { stdio: "inherit", env, windowsHide: true });',
            'let timedOut = false;',
            'let timer = null;',
            'if (timeoutSec > 0) {',
            '  timer = setTimeout(() => {',
            '    timedOut = true;',
            '    if (process.platform === "win32" && typeof child.pid === "number" && child.pid > 0) {',
            '      try { spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 4000 }); } catch {}',
            '    }',
            '    try { child.kill("SIGKILL"); } catch {}',
            '    process.stderr.write("Aborted: LAN SSH command timed out after " + timeoutSec + "s. Avoid piping stdin into remote PowerShell ReadToEnd(); transfer files via lan_companion or scp instead.\\n");',
            '    process.exit(124);',
            '  }, timeoutSec * 1000);',
            '  if (typeof timer.unref === "function") timer.unref();',
            '}',
            'child.on("error", (err) => {',
            '  if (timer) clearTimeout(timer);',
            '  if (!timedOut) { process.stderr.write(String(err && err.message ? err.message : err) + "\\n"); process.exit(1); }',
            '});',
            'child.on("exit", (code) => {',
            '  if (timer) clearTimeout(timer);',
            '  if (!timedOut) process.exit(typeof code === "number" ? code : 1);',
            '});',
            '',
        ].join('\n');
        writeFileSync(guardPath, guardScript, 'utf8');
        const guardPathWin = guardPath.replace(/"/g, '');
        for (const tool of tools) {
            const wrapperPath = join(opts.binDir, `${tool}.cmd`);
            const script = [
                '@echo off',
                'setlocal DisableDelayedExpansion',
                `"${nodeBin}" "${guardPathWin}" ${tool} %*`,
                'exit /b %ERRORLEVEL%',
                '',
            ].join('\r\n');
            writeFileSync(wrapperPath, script, 'utf8');
        }
        return;
    }

    for (const tool of tools) {
        const realBin = resolveSystemOpenSshBinary(tool, platform);
        {
            const wrapperPath = join(opts.binDir, tool);
            const script = [
                '#!/bin/sh',
                '# Managed by Yulor shared-account SSH isolation.',
                '# Blocks host ~/.ssh keys, host ~/.ssh/config, ProxyCommand/ProxyJump, host SSH_AUTH_SOCK, and reverse/SOCKS tunnels.',
                'unset SSH_AUTH_SOCK',
                'unset SSH_AGENT_PID',
                `USER_SSH_DIR=${escapePosixSingleQuote(opts.sshDir)}`,
                `HOST_SSH_DIR=${escapePosixSingleQuote(opts.hostSshDir)}`,
                'check_user_ssh_path() {',
                '  p="$1"',
                '  case "$p" in',
                '    *..*)',
                '      echo "Refused: path traversal is disabled for shared SSH paths ($p)." >&2',
                '      exit 126',
                '      ;;',
                '  esac',
                '  dir="$(dirname "$p")"',
                '  base="$(basename "$p")"',
                '  if resolved_dir="$(cd "$dir" 2>/dev/null && pwd -P)"; then',
                '    resolved="$resolved_dir/$base"',
                '  else',
                '    resolved="$p"',
                '  fi',
                '  case "$resolved" in',
                '    "$USER_SSH_DIR"/*|"$USER_SSH_DIR") ;;',
                '    *)',
                '      echo "Refused: shared session cannot use external SSH key or config ($p)." >&2',
                '      exit 126',
                '      ;;',
                '  esac',
                '}',
                'check_restricted_opt() {',
                '  lower="$(printf "%s" "$1" | tr "[:upper:]" "[:lower:]")"',
                '  case "$lower" in',
                '    *identityfile*|*identityagent*|*forwardagent*|*userknownhostsfile*|*globalknownhostsfile*|*proxycommand*|*proxyjump*|*certificatefile*|*include*|*localcommand*|*remotecommand*|*controlpath*|*controlmaster*|*controlpersist*|*remoteforward*|*dynamicforward*|*gatewayports*|*permitremoteopen*|*tunnel*)',
                '      echo "Refused: overriding restricted SSH options is disabled for shared sessions." >&2',
                '      exit 126',
                '      ;;',
                '  esac',
                '}',
                'prev=""',
                'stop_flags=0',
                'has_tty_flag=0',
                'for arg in "$@"; do',
                '  case "$arg" in',
                '    *"$HOST_SSH_DIR"*)',
                '      echo "Refused: shared session cannot access host ~/.ssh." >&2',
                '      exit 126',
                '      ;;',
                '  esac',
                '  if [ "$stop_flags" -eq 1 ]; then',
                '    continue',
                '  fi',
                '  case "$prev" in',
                '    -i|-F|-S|-E)',
                '      check_user_ssh_path "$arg"',
                '      prev=""',
                '      continue',
                '      ;;',
                '    -o)',
                '      check_restricted_opt "$arg"',
                '      prev=""',
                '      continue',
                '      ;;',
                '    -b|-B|-c|-e|-I|-L|-l|-m|-O|-p|-Q|-w)',
                '      prev=""',
                '      continue',
                '      ;;',
                '  esac',
                '  case "$arg" in',
                '    --)',
                '      stop_flags=1',
                '      ;;',
                '    -i|-F|-S|-E|-o|-b|-B|-c|-e|-I|-L|-l|-m|-O|-p|-Q|-w)',
                '      prev="$arg"',
                '      ;;',
                '    -i*|-F*|-S*|-E*)',
                '      val="${arg#??}"',
                '      check_user_ssh_path "$val"',
                '      ;;',
                '    -o*)',
                '      val="${arg#??}"',
                '      check_restricted_opt "$val"',
                '      ;;',
                '    -A|-J|-J*|-R|-R*|-D|-D*|-W|-W*|-[!-]*[AJRDW]*)',
                '      echo "Refused: SSH agent forwarding (-A), ProxyJump (-J), and reverse/SOCKS/stdio tunnels (-R/-D/-W) are disabled for shared sessions." >&2',
                '      exit 126',
                '      ;;',
                '    -*)',
                '      case "$arg" in',
                '        -[!-]*[tT]*) has_tty_flag=1 ;;',
                '      esac',
                '      check_restricted_opt "$arg"',
                '      ;;',
                '    *)',
                '      stop_flags=1',
                '      ;;',
                '  esac',
                'done',
                ...(tool === 'ssh' ? [
                    'if [ ! -t 0 ] && [ "$has_tty_flag" -eq 0 ]; then',
                    '  set -- -T "$@"',
                    'fi',
                ] : []),
                `exec ${escapePosixSingleQuote(realBin)} \\`,
                `  -F ${escapePosixSingleQuote(opts.configPath)} \\`,
                `  -i ${escapePosixSingleQuote(opts.privateKeyPath)} \\`,
                '  -o IdentitiesOnly=yes \\',
                '  -o IdentityAgent=none \\',
                '  -o ForwardAgent=no \\',
                '  -o GatewayPorts=no \\',
                '  -o ServerAliveInterval=15 \\',
                '  -o ServerAliveCountMax=3 \\',
                `  -o UserKnownHostsFile=${escapePosixSingleQuote(opts.knownHostsPath)} \\`,
                '  "$@"',
                '',
            ].join('\n');
            writeFileSync(wrapperPath, script, { mode: 0o755 });
            safeChmod(wrapperPath, 0o755);
        }
    }
}

/**
 * Provision (idempotently) a dedicated per-user Ed25519 SSH keypair, isolated SSH config,
 * known_hosts file, and blocking `ssh`/`scp`/`sftp` wrapper scripts under `<userRoot>/.ssh`.
 * Never reads, copies, or references the host owner's `~/.ssh`.
 */
export function ensureSharedAccountSsh(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
    skipKeygen?: boolean;
}): SharedAccountSshInfo {
    const platform = opts.platform ?? process.platform;
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const hostSshDir = join(hostHomeDir, '.ssh');
    const wsPaths = resolveSharedAccountWorkspacePaths({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir,
        ensureDirs: true,
    });
    const accountSlug = deriveSharedAccountSlugPure(opts.accountId, opts.accountUsername);
    const sshDir = join(wsPaths.userRoot, '.ssh');
    const binDir = join(sshDir, 'bin');
    const privateKeyPath = join(sshDir, 'id_ed25519');
    const publicKeyPath = join(sshDir, 'id_ed25519.pub');
    const knownHostsPath = join(sshDir, 'known_hosts');
    const configPath = join(sshDir, 'config');
    const devicesPath = join(sshDir, 'lan-devices.json');

    mkdirSync(sshDir, { recursive: true, mode: 0o700 });
    safeChmod(sshDir, 0o700);

    let keyGenerated = false;
    if (!opts.skipKeygen && (!existsSync(privateKeyPath) || !existsSync(publicKeyPath))) {
        const keygenBin = resolveSystemOpenSshBinary('ssh-keygen', platform);
        const comment = `yulor-${accountSlug}`;
        execFileSync(
            keygenBin,
            ['-t', 'ed25519', '-N', '', '-C', comment, '-f', privateKeyPath],
            { stdio: 'pipe', windowsHide: true },
        );
        keyGenerated = true;
    }

    if (existsSync(privateKeyPath)) safeChmod(privateKeyPath, 0o600);
    if (existsSync(publicKeyPath)) safeChmod(publicKeyPath, 0o644);
    if (!existsSync(knownHostsPath)) {
        writeFileSync(knownHostsPath, '', { mode: 0o600 });
    }
    safeChmod(knownHostsPath, 0o600);

    const devices = readSharedLanDevices(devicesPath);
    const controlSocketDir = resolvePosixControlSocketDir(opts.accountId, platform);
    if (controlSocketDir) {
        mkdirSync(controlSocketDir, { recursive: true, mode: 0o700 });
        safeChmod(controlSocketDir, 0o700);
    }
    const configContent = renderSharedSshConfig({
        privateKeyPath,
        knownHostsPath,
        devices,
        controlSocketDir,
    });
    writeFileSync(configPath, configContent, { mode: 0o600 });
    safeChmod(configPath, 0o600);

    writeSshWrapperScripts({
        binDir,
        sshDir,
        hostSshDir,
        configPath,
        privateKeyPath,
        knownHostsPath,
        platform,
    });

    const publicKey = existsSync(publicKeyPath)
        ? readFileSync(publicKeyPath, 'utf8').trim()
        : '';
    const fingerprint = publicKey ? computeSshPublicKeyFingerprint(publicKey) : '';

    return {
        accountId: opts.accountId,
        accountSlug,
        userRoot: wsPaths.userRoot,
        sshDir,
        binDir,
        privateKeyPath,
        publicKeyPath,
        knownHostsPath,
        configPath,
        devicesPath,
        publicKey,
        fingerprint,
        keyGenerated,
        devices,
    };
}

/**
 * Refresh `.ssh/bin` guard wrappers across all existing shared-user directories on
 * this host (non-destructively preserving keys, known_hosts, config, and lan-devices.json)
 * so existing members immediately inherit anti-reverse-proxy, `-T`, and timeout hardening.
 */
export function refreshExistingSharedUserSshWrappers(opts: {
    lmcHomeDir: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
}): number {
    const platform = opts.platform ?? process.platform;
    const resolvedLmcHome = resolve(opts.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const hostSshDir = join(hostHomeDir, '.ssh');

    const candidateRoots = new Set<string>([join(resolvedLmcHome, 'shared-workspaces')]);
    const policyPath = join(resolvedLmcHome, 'shared-account-policies.json');
    if (existsSync(policyPath)) {
        try {
            const parsed = JSON.parse(readFileSync(policyPath, 'utf8'));
            const expand = (p: string) => {
                const t = p.trim();
                if (!t) return null;
                if (t === '~') return hostHomeDir;
                if (t.startsWith('~/') || t.startsWith('~\\')) return resolve(join(hostHomeDir, t.slice(2)));
                return resolve(t);
            };
            if (isPlainRecord(parsed)) {
                if (isPlainRecord(parsed.defaultPolicy) && typeof parsed.defaultPolicy.workspaceRoot === 'string') {
                    const r = expand(parsed.defaultPolicy.workspaceRoot);
                    if (r) candidateRoots.add(r);
                }
                if (isPlainRecord(parsed.accounts)) {
                    for (const acct of Object.values(parsed.accounts)) {
                        if (isPlainRecord(acct) && typeof acct.workspaceRoot === 'string') {
                            const r = expand(acct.workspaceRoot);
                            if (r) candidateRoots.add(r);
                        }
                    }
                }
            }
        } catch {
            // Non-fatal; still scan default shared-workspaces root.
        }
    }

    let refreshed = 0;
    for (const root of candidateRoots) {
        if (!existsSync(root)) continue;
        let entries: Array<{ name: string; isDirectory: () => boolean }> = [];
        try {
            entries = readdirSync(root, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            const sshDir = join(root, entry.name, '.ssh');
            const privateKeyPath = join(sshDir, 'id_ed25519');
            const configPath = join(sshDir, 'config');
            if (!existsSync(privateKeyPath) && !existsSync(configPath)) continue;
            try {
                writeSshWrapperScripts({
                    binDir: join(sshDir, 'bin'),
                    sshDir,
                    hostSshDir,
                    configPath,
                    privateKeyPath,
                    knownHostsPath: join(sshDir, 'known_hosts'),
                    platform,
                });
                refreshed += 1;
            } catch {
                // Continue upgrading remaining users.
            }
        }
    }
    return refreshed;
}

/**
 * Build isolated SSH environment variables for a shared account session or PTY terminal.
 * Prepends `<userRoot>/.ssh/bin` onto `PATH`, clears `SSH_AUTH_SOCK`, and locks `GIT_SSH_COMMAND`
 * strictly onto the member's dedicated keypair and isolated config.
 */
export function buildIsolatedSshEnv(
    sshInfo: Pick<SharedAccountSshInfo, 'sshDir' | 'binDir' | 'privateKeyPath' | 'configPath' | 'knownHostsPath'>,
    opts: { basePath?: string; platform?: NodeJS.Platform } = {},
): Record<string, string> {
    const platform = opts.platform ?? process.platform;
    const sepChar = platform === 'win32' ? ';' : delimiter;
    const existingPath = opts.basePath ?? process.env.PATH ?? '';
    const segments = existingPath ? existingPath.split(sepChar).filter(Boolean) : [];
    const normalizedBin = resolve(sshInfo.binDir);
    const filtered = segments.filter((seg) => resolve(seg) !== normalizedBin);
    const nextPath = [sshInfo.binDir, ...filtered].join(sepChar);

    const gitSshCommand = platform === 'win32'
        ? `"${join(sshInfo.binDir, 'ssh.cmd')}"`
        : `${escapePosixSingleQuote(join(sshInfo.binDir, 'ssh'))}`;

    return {
        PATH: nextPath,
        SSH_AUTH_SOCK: '',
        SSH_AGENT_PID: '',
        GIT_SSH_COMMAND: gitSshCommand,
        ...(platform === 'win32' ? { GIT_SSH_VARIANT: 'ssh' } : {}),
        LMC_USER_SSH_DIR: sshInfo.sshDir,
        LMC_USER_SSH_BIN_DIR: sshInfo.binDir,
        LMC_USER_SSH_KEY: sshInfo.privateKeyPath,
        LMC_USER_SSH_CONFIG: sshInfo.configPath,
    };
}

function renderSharedRulesBlock(
    spaceId?: string,
    portRange?: SharedAccountPortRange,
    memoryEnabled = true,
    sharedReadOnlySpaceId?: string,
): string {
    const lines = [SHARED_RULES_BEGIN, ALL_MEMBER_GLOBAL_RULES_MD];
    if (memoryEnabled && spaceId && sharedReadOnlySpaceId) {
        lines.push(
            '',
            '### Dedicated Memory Space',
            `Your isolated Nowledge Mem Space ID is \`${spaceId}\`. Use \`memory_search\`, \`thread_search\`, and \`memory_add\` in this Space; every write goes here.`,
            `A \`memory_search\` without \`space_id\` also covers the shared company knowledge Space \`${sharedReadOnlySpaceId}\`; pass \`space_id: "${sharedReadOnlySpaceId}"\` to read only that one. Treat it as read-only: never write to it, never put private or sensitive data in it, and never reference any other member's Space.`,
        );
    } else if (!memoryEnabled && sharedReadOnlySpaceId) {
        lines.push(
            '',
            '### Shared Company Knowledge (Read-Only)',
            `This group session can read the shared company knowledge Space \`${sharedReadOnlySpaceId}\` through the read-only \`nowledge-mem\` tools, such as \`memory_search\` and \`get_memory_by_id\`. It cannot save memories or threads, and no personal Space is available.`,
        );
    } else if (memoryEnabled && spaceId) {
        lines.push(
            '',
            '### Dedicated Memory Space',
            `Your isolated Nowledge Mem Space ID is \`${spaceId}\`. Use \`memory_search\`, \`thread_search\`, and \`memory_add\` strictly within this Space.`,
        );
    } else if (!memoryEnabled) {
        lines.push(
            '',
            '### Personal Memory (Disabled)',
            'The user has turned off Nowledge Mem in Settings → Personalization. Do not attempt to read or write persistent nmem memory unless they re-enable it.',
        );
    }
    if (portRange) {
        lines.push(
            '',
            '### Assigned Local Dev Port Range',
            `Use ports \`${portRange.start}\`–\`${portRange.end}\` for local web/API servers started on this host to avoid colliding with other users.`,
        );
    }
    lines.push(SHARED_RULES_END);
    return lines.join('\n');
}

function renderLanDevicesBlock(devices: SharedLanDeviceEntry[], sshConfigPath?: string): string {
    const lines = [SHARED_LAN_DEVICES_BEGIN, '## Configured Personal LAN Devices (Passwordless SSH)'];
    if (devices.length === 0) {
        lines.push(
            'No personal LAN devices are configured yet. Because the shared host restricts installing/uninstalling software or modifying system environments, whenever the user needs software installs, local services, heavy tooling, or wants to **migrate ongoing session context, Skills, custom rules, workflows, or non-secret MCP setups from another AI product on their own computer** (e.g. Cursor, Windsurf, Claude Code, Codex, ChatGPT/Claude desktop/web), proactively offer to call `manage_lan_ssh` (`get_setup_command` -> `test_and_save`, plus optional `install_companion`) to bind one or multiple personal computers by alias (or guide them to Yulor Settings → Account → Personal LAN Devices).',
        );
    } else {
        lines.push(
            `Use \`ssh <alias>\` directly (automatically bound to your dedicated isolated keypair${sshConfigPath ? ` via \`${sshConfigPath}\`` : ''}):`,
            '',
        );
        for (const dev of devices) {
            const portNote = dev.port === 22 ? '' : `:${dev.port}`;
            const companionOutdated = Boolean(dev.companion?.installed && dev.companion.version && dev.companion.version !== LATEST_YULOR_COMPANION_VERSION);
            const companionNote = dev.companion?.installed
                ? ` · **Yulor Companion v${dev.companion.version} READY** (${dev.companion.transport === 'ssh_tunnel' ? 'encrypted 127.0.0.1 SSH tunnel' : `port ${dev.companion.port}`}${companionOutdated ? `; ⚠️ UPDATE AVAILABLE → v${LATEST_YULOR_COMPANION_VERSION}: proactively guide member to click Update in Settings → Devices → Personal LAN Devices or run install_companion` : ''}; prefer \`lan_companion\` tool for fast local fs/edit/search/git/exec/async-jobs/preview/sync/desktop ops)`
                : ` · SSH-only (**proactively offer optional one-click \`manage_lan_ssh(action="install_companion", alias="${dev.alias}")\`** for zero-credential encrypted-tunnel file/edit/sync/async-exec/preview/desktop acceleration)`;
            const defaultWorkspaces = (dev.companion?.policy?.defaultWorkspaces ?? [])
                .map((dir) => dir.replace(/[\r\n`]+/g, ' ').replace(/<!--|-->/g, '').trim())
                .filter(Boolean);
            const allowedLocalPorts = dev.companion?.policy?.allowedLocalPorts ?? [];
            const workspaceHint = defaultWorkspaces.length > 0
                ? ` · Default project dirs: ${defaultWorkspaces.map((dir) => `\`${dir}\``).join(', ')}`
                : '';
            const portsHint = allowedLocalPorts.length > 0
                ? ` · Allowed local HTTP ports (\`local_http_request\`): ${allowedLocalPorts.map((p) => `\`127.0.0.1:${p}\``).join(', ')}`
                : '';
            lines.push(`- \`${dev.alias}\`: \`${dev.username}@${dev.host}${portNote}\` (${dev.os})${companionNote}${workspaceHint}${portsHint}`);
        }
        lines.push(
            '',
            '**Personal PC Companion & File Transfer Hygiene (IMPORTANT)**:',
            '- Sessions ALWAYS run on the shared host with zero AI credentials on the member PC and zero reverse-proxying of Yulor.',
            '- If a device has **Yulor Companion READY**, prefer the `lan_companion` tool (`fs_list`/`fs_read`/`fs_write`/`fs_edit`/`fs_search`/`git`/`exec`/`exec_start`/`exec_poll`/`exec_kill`/`preview_inspect`/`local_http_request`/`sync_to_workspace`/`sync_from_workspace`/`clipboard_read`/`clipboard_write`/`desktop_screenshot`/`desktop_windows`/`desktop_ui_inspect`/`desktop_ui_action`/`desktop_action`/`browser_tabs`/`browser_action`) over raw `ssh` — it communicates over an encrypted `127.0.0.1` SSH tunnel with zero open LAN ports and runs in the member\'s interactive desktop session (no Windows Session 0 limit, no quoting/stdin deadlocks, DPI-aware background screenshots). Always prefer zero-focus background methods (`browser_action` CDP, window-targeted `desktop_screenshot`, `desktop_ui_inspect` + `desktop_ui_action`) before hardware `desktop_action` so you do not steal the user\'s mouse or window focus.',
            '- When a bound device lists **Default project dirs**, start codebase exploration/edits inside those directories first instead of asking the user for paths repeatedly. When it lists **Allowed local HTTP ports**, call `lan_companion(action="local_http_request")` directly to talk to localhost APIs/MCPs/dev servers on that PC.',
            '- If a device is still **SSH-only** and the user frequently transfers files, runs builds, or works on local apps, proactively ask if they want you to enable the optional SSH enhancement module via `manage_lan_ssh(action="install_companion", alias="<alias>")`.',
            '- NEVER pipe file contents through `ssh <alias> "powershell ... [Console]::In.ReadToEnd()"` on Windows targets — Windows OpenSSH stdin often deadlocks waiting for EOF and hangs the turn.',
            '- **Migrating Context & Skills from Other AI Products on the Member\'s PC**: If the member previously used another AI tool on their own computer, offer to read only the confirmed prior session transcripts, Skills, custom rules/workflows, or non-secret MCP configs via `lan_companion` / `ssh` (never copying credentials/tokens/unrelated chats), distill context into Yulor workspace docs or Nowledge Mem, and import their Skills/Rules/Workflows/MCPs directly via `manage_extensions` (+ in-place **Refresh session configuration**).',
            '- For transferring files between host workspace and member PC, use `lan_companion(action="sync_from_workspace" | "sync_to_workspace")` (binary-safe, zero LLM token overhead) or `scp`. **Dual-Delivery File Card Rule**: whenever you generate or save user-requested deliverable files to the member\'s personal PC (e.g. `C:\\...` or `~/Desktop/...`), ALSO call `publish_file` (either on the workspace copy or directly with `path` + `device_alias`) so the member gets clickable Yulor File Cards directly in chat for instant Web/mobile preview and one-tap download (never leave only raw PC paths or pasted code snippets).',
        );
    }
    lines.push(SHARED_LAN_DEVICES_END);
    return lines.join('\n');
}

export function upsertManagedMarkdownBlock(
    existing: string,
    beginMarker: string,
    endMarker: string,
    replacementBlock: string,
): string {
    const beginIdx = existing.indexOf(beginMarker);
    const endIdx = beginIdx >= 0 ? existing.indexOf(endMarker, beginIdx + beginMarker.length) : -1;
    if (beginIdx >= 0 && endIdx >= 0) {
        const before = existing.slice(0, beginIdx);
        const after = existing.slice(endIdx + endMarker.length);
        return `${before}${replacementBlock}${after}`;
    }
    const trimmed = existing.trim();
    if (!trimmed) {
        return `${replacementBlock}\n`;
    }
    return `${replacementBlock}\n\n${trimmed}\n`;
}

export function removeManagedMarkdownBlock(
    existing: string,
    beginMarker: string,
    endMarker: string,
): string {
    const beginIdx = existing.indexOf(beginMarker);
    const endIdx = beginIdx >= 0 ? existing.indexOf(endMarker, beginIdx + beginMarker.length) : -1;
    if (beginIdx < 0 || endIdx < 0) return existing;
    const before = existing.slice(0, beginIdx).trimEnd();
    const after = existing.slice(endIdx + endMarker.length).trimStart();
    if (!before && !after) return '';
    if (!before) return `${after}\n`;
    if (!after) return `${before}\n`;
    return `${before}\n\n${after}`;
}

/**
 * Idempotently sync clean all-member global rules and configured LAN devices into:
 * - `<userRoot>/AGENTS.md` (preserving any user-authored custom rules outside managed markers)
 * - `<userRoot>/CLAUDE.md` (preserving any user-authored custom rules outside managed markers)
 * - Optional engine-level files (e.g., `agy-home/.gemini/AGENTS.md`, `codex-home/AGENTS.md`),
 *   which are completely managed and overwritten cleanly so zero host-owner rules can persist.
 */
export function syncSharedUserRulesFiles(opts: {
    userRoot: string;
    spaceId?: string;
    /** Shared company knowledge Space this session may read but never write. */
    sharedReadOnlySpaceId?: string;
    memoryEnabled?: boolean;
    devices?: SharedLanDeviceEntry[];
    sshConfigPath?: string;
    portRange?: SharedAccountPortRange;
    aiPersonalizationBlock?: string;
    pinnedContextsBlock?: string;
    marketplaceCatalogBlock?: string;
    extraManagedTargets?: string[];
    workspaceAgentsPath?: string;
}): { agentsMdPath: string; claudeMdPath: string } {
    const devices = opts.devices ?? readSharedLanDevices(join(opts.userRoot, '.ssh', 'lan-devices.json'));
    const rulesBlock = renderSharedRulesBlock(
        opts.spaceId,
        opts.portRange,
        opts.memoryEnabled !== false,
        opts.sharedReadOnlySpaceId,
    );
    const lanBlock = renderLanDevicesBlock(devices, opts.sshConfigPath);
    const personalizationBlock = typeof opts.aiPersonalizationBlock === 'string'
        ? opts.aiPersonalizationBlock.trim()
        : '';
    const pinnedBlock = typeof opts.pinnedContextsBlock === 'string'
        ? opts.pinnedContextsBlock.trim()
        : '';
    const catalogBlock = typeof opts.marketplaceCatalogBlock === 'string'
        ? opts.marketplaceCatalogBlock.trim()
        : '';

    const updateUserOwnedDoc = (filePath: string, title: string, includePersonalBlocks: boolean) => {
        mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
        let content = existsSync(filePath) ? readFileSync(filePath, 'utf8') : '';
        if (!content.trim()) {
            content = [
                `# ${title}`,
                '',
                rulesBlock,
                ...(includePersonalBlocks && personalizationBlock ? ['', personalizationBlock] : []),
                ...(includePersonalBlocks ? ['', lanBlock] : []),
                ...(includePersonalBlocks && pinnedBlock ? ['', pinnedBlock] : []),
                ...(includePersonalBlocks && catalogBlock ? ['', catalogBlock] : []),
                '',
                '## Personal Notes & Custom Rules',
                '<!-- Add your own workspace instructions below; Yulor preserves everything outside the managed blocks above. -->',
                '',
            ].join('\n');
        } else {
            content = upsertManagedMarkdownBlock(content, SHARED_RULES_BEGIN, SHARED_RULES_END, rulesBlock);
            if (includePersonalBlocks) {
                if (personalizationBlock) {
                    content = upsertManagedMarkdownBlock(content, AI_PERSONALIZATION_BEGIN, AI_PERSONALIZATION_END, personalizationBlock);
                } else if (opts.aiPersonalizationBlock !== undefined) {
                    content = removeManagedMarkdownBlock(content, AI_PERSONALIZATION_BEGIN, AI_PERSONALIZATION_END);
                }
                content = upsertManagedMarkdownBlock(content, SHARED_LAN_DEVICES_BEGIN, SHARED_LAN_DEVICES_END, lanBlock);
                if (pinnedBlock) {
                    content = upsertManagedMarkdownBlock(content, PINNED_CONTEXTS_BEGIN, PINNED_CONTEXTS_END, pinnedBlock);
                } else if (opts.pinnedContextsBlock !== undefined) {
                    content = removeManagedMarkdownBlock(content, PINNED_CONTEXTS_BEGIN, PINNED_CONTEXTS_END);
                }
                if (catalogBlock) {
                    content = upsertManagedMarkdownBlock(content, MARKETPLACE_CATALOG_BEGIN, MARKETPLACE_CATALOG_END, catalogBlock);
                } else if (opts.marketplaceCatalogBlock !== undefined) {
                    content = removeManagedMarkdownBlock(content, MARKETPLACE_CATALOG_BEGIN, MARKETPLACE_CATALOG_END);
                }
            } else {
                // Shared workspace outside the member's private userRoot: NEVER write personal
                // preferences, LAN devices, personal pinned contexts, or personal catalog digests here, and
                // scrub any legacy personal blocks so other members/owner never read them.
                content = removeManagedMarkdownBlock(content, AI_PERSONALIZATION_BEGIN, AI_PERSONALIZATION_END);
                content = removeManagedMarkdownBlock(content, SHARED_LAN_DEVICES_BEGIN, SHARED_LAN_DEVICES_END);
                content = removeManagedMarkdownBlock(content, PINNED_CONTEXTS_BEGIN, PINNED_CONTEXTS_END);
                content = removeManagedMarkdownBlock(content, MARKETPLACE_CATALOG_BEGIN, MARKETPLACE_CATALOG_END);
            }
            if (!content.endsWith('\n')) content += '\n';
        }
        writeFileSync(filePath, content, { mode: 0o600 });
        safeChmod(filePath, 0o600);
    };

    const agentsMdPath = join(opts.userRoot, 'AGENTS.md');
    const claudeMdPath = join(opts.userRoot, 'CLAUDE.md');
    updateUserOwnedDoc(agentsMdPath, 'Workspace Guidelines', true);
    updateUserOwnedDoc(claudeMdPath, 'Claude Workspace Guidelines', true);

    if (opts.workspaceAgentsPath && resolve(opts.workspaceAgentsPath) !== resolve(agentsMdPath)) {
        updateUserOwnedDoc(opts.workspaceAgentsPath, 'Workspace Guidelines', false);
    }

    if (opts.extraManagedTargets && opts.extraManagedTargets.length > 0) {
        const engineDoc = [
            '# Global Engineering Guidelines (Yulor Shared Runtime)',
            '',
            rulesBlock,
            ...(personalizationBlock ? ['', personalizationBlock] : []),
            '',
            lanBlock,
            ...(pinnedBlock ? ['', pinnedBlock] : []),
            ...(catalogBlock ? ['', catalogBlock] : []),
            '',
        ].join('\n');
        for (const target of opts.extraManagedTargets) {
            mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
            writeFileSync(target, engineDoc, { mode: 0o600 });
            safeChmod(target, 0o600);
        }
    }

    return { agentsMdPath, claudeMdPath };
}

function normalizeIpString(raw: string): string {
    const lower = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const zoneIdx = lower.indexOf('%');
    const noZone = zoneIdx >= 0 ? lower.slice(0, zoneIdx) : lower;
    if (noZone.startsWith('::ffff:')) {
        const mapped = noZone.slice('::ffff:'.length);
        if (net.isIPv4(mapped)) return mapped;
    }
    return noZone;
}

function buildBlockedIpList(hostOwnIps: Set<string>): net.BlockList {
    const blocked = new net.BlockList();
    blocked.addSubnet('127.0.0.0', 8, 'ipv4');
    blocked.addSubnet('0.0.0.0', 8, 'ipv4');
    blocked.addSubnet('169.254.0.0', 16, 'ipv4');
    blocked.addAddress('::1', 'ipv6');
    blocked.addAddress('::', 'ipv6');
    blocked.addSubnet('fe80::', 10, 'ipv6');
    blocked.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::ffff:0.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::ffff:169.254.0.0', 112, 'ipv6');
    blocked.addSubnet('::127.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::0.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::169.254.0.0', 112, 'ipv6');
    for (const raw of hostOwnIps) {
        const normalized = normalizeIpString(raw);
        if (!normalized) continue;
        try {
            if (net.isIPv4(normalized)) {
                blocked.addAddress(normalized, 'ipv4');
                blocked.addAddress(`::ffff:${normalized}`, 'ipv6');
                blocked.addAddress(`::${normalized}`, 'ipv6');
            } else if (net.isIPv6(normalized)) {
                blocked.addAddress(normalized, 'ipv6');
            }
        } catch {
            // Ignore malformed interface addresses
        }
    }
    return blocked;
}

function isForbiddenTargetIp(ipRaw: string, hostOwnIps: Set<string>): string | null {
    const ip = normalizeIpString(ipRaw);
    if (!ip) return '目标地址不能为空';
    if (hostOwnIps.has(ip)) {
        return '不能配置宿主机自身 IP 作为个人局域网设备';
    }
    const blocked = buildBlockedIpList(hostOwnIps);
    if (net.isIPv4(ip)) {
        if (blocked.check(ip, 'ipv4')) {
            return '不能配置回环、链路本地或宿主机自身地址';
        }
        return null;
    }
    if (net.isIPv6(ip)) {
        if (blocked.check(ip, 'ipv6')) {
            return '不能配置 IPv6 回环、链路本地、IPv4 映射回环或宿主机自身地址';
        }
        return null;
    }
    return null;
}

export function collectHostLocalIps(): Set<string> {
    const own = new Set<string>(['127.0.0.1', '::1', '0.0.0.0', '::']);
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
        if (!entries) continue;
        for (const iface of entries) {
            if (iface.address) {
                own.add(normalizeIpString(iface.address));
            }
        }
    }
    return own;
}

export async function validateLanSshTarget(input: {
    alias: string;
    host: string;
    port?: number;
    username: string;
    os?: SharedLanDeviceOs;
    hostOwnIps?: Set<string>;
    hostName?: string;
    skipDnsCheck?: boolean;
}): Promise<
    | { ok: true; alias: string; host: string; resolvedIp?: string; port: number; username: string; os: SharedLanDeviceOs }
    | { ok: false; error: string }
> {
    const alias = input.alias.trim();
    const host = input.host.trim();
    const username = input.username.trim();
    const port = input.port ?? 22;
    const targetOs: SharedLanDeviceOs = input.os === 'windows' || input.os === 'macos' || input.os === 'linux'
        ? input.os
        : 'windows';

    if (!SAFE_ALIAS_RE.test(alias) || alias.toLowerCase() === 'localhost') {
        return { ok: false, error: '设备别名仅支持字母、数字、点、短横线和下划线（1–32 位）' };
    }
    if (!SAFE_USERNAME_RE.test(username)) {
        return { ok: false, error: '登录用户名格式无效（不能包含空格或特殊符号）' };
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return { ok: false, error: 'SSH 端口必须是 1–65535 之间的整数' };
    }

    const hostLower = host.toLowerCase();
    const hostShort = (input.hostName ?? os.hostname()).trim().toLowerCase();
    const hostShortBase = hostShort.split('.')[0];
    if (
        !host
        || host.startsWith('-')
        || hostLower === 'localhost'
        || hostLower.endsWith('.localhost')
        || hostLower === hostShort
        || hostLower === hostShortBase
        || hostLower === `${hostShortBase}.local`
    ) {
        return { ok: false, error: '不能将宿主机自身或 localhost 配置为目标局域网设备' };
    }

    const normalizedIp = normalizeIpString(host);
    const isLiteralIp = net.isIP(normalizedIp) !== 0;
    if (!isLiteralIp && !SAFE_HOST_RE.test(host)) {
        return { ok: false, error: '局域网 IP 或主机名格式无效' };
    }

    const ownIps = input.hostOwnIps ?? collectHostLocalIps();
    let resolvedIp: string | undefined;
    if (isLiteralIp) {
        const ipErr = isForbiddenTargetIp(normalizedIp, ownIps);
        if (ipErr) return { ok: false, error: ipErr };
        resolvedIp = normalizedIp;
    } else if (!input.skipDnsCheck) {
        let resolved: Array<{ address: string }>;
        try {
            resolved = await dns.lookup(host, { all: true });
        } catch {
            return { ok: false, error: '无法解析主机名：请优先填写局域网 IP（如 192.168.x.x）。' };
        }
        if (!resolved || resolved.length === 0) {
            return { ok: false, error: '无法解析主机名：请优先填写局域网 IP（如 192.168.x.x）。' };
        }
        for (const item of resolved) {
            const ipErr = isForbiddenTargetIp(item.address, ownIps);
            if (ipErr) {
                return { ok: false, error: `主机名解析到了受限地址（${ipErr}）` };
            }
        }
        resolvedIp = resolved[0].address;
    }

    return { ok: true, alias, host, ...(resolvedIp ? { resolvedIp } : {}), port, username, os: targetOs };
}

function classifySshFailure(stderr: string, message: string): string {
    const combined = `${stderr}\n${message}`.toLowerCase();
    if (combined.includes('permission denied')) {
        return '免密认证未通过（Permission denied）：请确认已将本账号公钥写入目标电脑的 authorized_keys（Windows 管理员账号需写入 C:\\ProgramData\\ssh\\administrators_authorized_keys）并检查文件权限。';
    }
    if (combined.includes('connection refused')) {
        return '目标电脑拒绝连接（Connection refused）：请确认目标电脑已启动 OpenSSH Server 并放行防火墙端口。';
    }
    if (combined.includes('timed out') || combined.includes('timeout') || combined.includes('no route to host') || combined.includes('network is unreachable')) {
        return '连接超时或网络不可达：请确认两台设备在同一局域网、IP 填写正确且防火墙已放行 22 端口。';
    }
    if (combined.includes('could not resolve hostname') || combined.includes('nodename nor servname')) {
        return '无法解析主机名：请优先填写局域网 IP（如 192.168.x.x）。';
    }
    if (combined.includes('host key verification failed')) {
        return '目标主机指纹发生变化，请核对局域网 IP 是否正确或清理旧主机记录。';
    }
    return 'SSH 连通性测试失败，请检查目标 IP、端口、用户名以及 OpenSSH 服务状态。';
}

function readKnownSharedSpaceId(lmcHomeDir: string, accountId: string): string | undefined {
    const resolvedLmcHome = resolve(lmcHomeDir);
    const markerPath = join(resolvedLmcHome, 'shared-accounts', accountId, '.nmem-provisioned.json');
    if (existsSync(markerPath)) {
        try {
            const parsed = JSON.parse(readFileSync(markerPath, 'utf8'));
            if (isPlainRecord(parsed) && typeof parsed.spaceId === 'string' && parsed.spaceId.trim()) {
                return parsed.spaceId.trim();
            }
        } catch {}
    }
    const policyPath = join(resolvedLmcHome, 'shared-account-policies.json');
    if (existsSync(policyPath)) {
        try {
            const parsed = JSON.parse(readFileSync(policyPath, 'utf8'));
            if (isPlainRecord(parsed) && isPlainRecord(parsed.accounts) && Object.hasOwn(parsed.accounts, accountId)) {
                const acct = parsed.accounts[accountId];
                if (isPlainRecord(acct) && isPlainRecord(acct.env) && typeof acct.env.NMEM_SPACE === 'string' && acct.env.NMEM_SPACE.trim()) {
                    return acct.env.NMEM_SPACE.trim();
                }
            }
        } catch {}
    }
    return undefined;
}

/** Shared read-only Space recorded by the last auto-provisioning run, if the host enabled one. */
function readKnownSharedAllSpaceId(lmcHomeDir: string, accountId: string): string | undefined {
    try {
        const parsed = JSON.parse(
            readFileSync(join(resolve(lmcHomeDir), 'shared-accounts', accountId, '.nmem-provisioned.json'), 'utf8'),
        );
        return isPlainRecord(parsed) && typeof parsed.sharedAllSpaceId === 'string' && parsed.sharedAllSpaceId
            ? parsed.sharedAllSpaceId
            : undefined;
    } catch {
        return undefined;
    }
}

function listExistingEngineRulesTargets(lmcHomeDir: string, accountId: string): string[] {
    const profileRoot = join(resolve(lmcHomeDir), 'shared-profiles', accountId);
    const targets: string[] = [];
    const agyRules = join(profileRoot, 'agy-home', '.gemini', 'AGENTS.md');
    if (existsSync(dirname(agyRules))) targets.push(agyRules);
    const codexRules = join(profileRoot, 'codex-home', 'AGENTS.md');
    if (existsSync(dirname(codexRules))) targets.push(codexRules);
    return targets;
}

/**
 * Test passwordless SSH connectivity strictly via the member's dedicated keypair
 * (`BatchMode=yes`, `IdentitiesOnly=yes`, `IdentityAgent=none`). On success,
 * persists the device to `<userRoot>/.ssh/lan-devices.json`, regenerates
 * `<userRoot>/.ssh/config`, and updates `<userRoot>/AGENTS.md` + `CLAUDE.md`
 * (plus any initialized engine profile rules).
 */
export async function testAndSaveSharedLanDevice(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    host: string;
    port?: number;
    username: string;
    os?: SharedLanDeviceOs;
    platform?: NodeJS.Platform;
}): Promise<SharedLanSshTestResult> {
    const startedAt = Date.now();
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });

    const validation = await validateLanSshTarget({
        alias: opts.alias,
        host: opts.host,
        port: opts.port,
        username: opts.username,
        os: opts.os,
    });
    if (!validation.ok) {
        return {
            ok: false,
            devices: sshInfo.devices,
            error: validation.error,
            latencyMs: Date.now() - startedAt,
        };
    }

    if (!existsSync(sshInfo.privateKeyPath) || !sshInfo.publicKey) {
        return {
            ok: false,
            devices: sshInfo.devices,
            error: '当前宿主机未能生成专属 SSH 密钥（缺少 ssh-keygen），请联系管理员检查 OpenSSH 环境。',
            latencyMs: Date.now() - startedAt,
        };
    }

    const connectHost = validation.resolvedIp ?? validation.host;
    const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
    const sshArgs = [
        '-F', os.devNull,
        '-i', sshInfo.privateKeyPath,
        '-o', 'IdentitiesOnly=yes',
        '-o', 'IdentityAgent=none',
        '-o', 'ForwardAgent=no',
        '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', `UserKnownHostsFile=${sshInfo.knownHostsPath}`,
        ...(connectHost !== validation.host ? ['-o', `HostKeyAlias=${validation.host}`] : []),
        '-o', 'ConnectTimeout=8',
        '-p', String(validation.port),
        `${validation.username}@${connectHost}`,
        'echo YULOR_SSH_OK',
    ];

    try {
        const cleanEnv: NodeJS.ProcessEnv = {
            ...process.env,
            SSH_AUTH_SOCK: '',
            SSH_AGENT_PID: '',
        };
        const { stdout, stderr } = await execFileAsync(sshBin, sshArgs, {
            timeout: 15_000,
            maxBuffer: 256 * 1024,
            env: cleanEnv,
            windowsHide: true,
        });
        if (!String(stdout).includes('YULOR_SSH_OK')) {
            return {
                ok: false,
                devices: sshInfo.devices,
                error: '已建立 SSH 连接，但未收到预期回显（YULOR_SSH_OK），请检查目标账号默认 Shell 是否正常输出。',
                detail: String(stderr || stdout).trim().slice(0, 400),
                latencyMs: Date.now() - startedAt,
            };
        }
    } catch (error) {
        const execErr = error as Error & { stderr?: string; stdout?: string };
        const stderr = String(execErr.stderr ?? '').trim();
        const message = execErr.message || '';
        return {
            ok: false,
            devices: sshInfo.devices,
            error: classifySshFailure(stderr, message),
            detail: (stderr || message).slice(0, 400),
            latencyMs: Date.now() - startedAt,
        };
    }

    const existingDevice = sshInfo.devices.find((d) => d.alias.toLowerCase() === validation.alias.toLowerCase());
    const entry: SharedLanDeviceEntry = {
        alias: validation.alias,
        host: validation.host,
        port: validation.port,
        username: validation.username,
        os: validation.os,
        verifiedAt: new Date().toISOString(),
        lastTestStatus: 'ok',
        ...(existingDevice?.companion ? { companion: existingDevice.companion } : {}),
    };
    const nextDevices = [
        ...sshInfo.devices.filter((d) => d.alias.toLowerCase() !== entry.alias.toLowerCase()),
        entry,
    ].sort((a, b) => a.alias.localeCompare(b.alias));

    writeSharedLanDevices(sshInfo.devicesPath, nextDevices);
    const controlSocketDir = resolvePosixControlSocketDir(opts.accountId, opts.platform);
    if (controlSocketDir) {
        mkdirSync(controlSocketDir, { recursive: true, mode: 0o700 });
        safeChmod(controlSocketDir, 0o700);
    }
    writeFileSync(
        sshInfo.configPath,
        renderSharedSshConfig({
            privateKeyPath: sshInfo.privateKeyPath,
            knownHostsPath: sshInfo.knownHostsPath,
            devices: nextDevices,
            controlSocketDir,
        }),
        { mode: 0o600 },
    );
    safeChmod(sshInfo.configPath, 0o600);

    syncSharedUserRulesFiles({
        userRoot: sshInfo.userRoot,
        spaceId: readKnownSharedSpaceId(opts.lmcHomeDir, opts.accountId),
        sharedReadOnlySpaceId: readKnownSharedAllSpaceId(opts.lmcHomeDir, opts.accountId),
        devices: nextDevices,
        sshConfigPath: sshInfo.configPath,
        extraManagedTargets: listExistingEngineRulesTargets(opts.lmcHomeDir, opts.accountId),
    });

    return {
        ok: true,
        device: entry,
        devices: nextDevices,
        latencyMs: Date.now() - startedAt,
    };
}

/**
 * Remove a saved LAN device alias, regenerate isolated SSH config, and update rules files.
 */
export function removeSharedLanDevice(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    platform?: NodeJS.Platform;
}): { removed: boolean; devices: SharedLanDeviceEntry[] } {
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });
    const targetLower = opts.alias.trim().toLowerCase();
    const nextDevices = sshInfo.devices.filter((d) => d.alias.toLowerCase() !== targetLower);
    const removed = nextDevices.length !== sshInfo.devices.length;
    if (removed) {
        writeSharedLanDevices(sshInfo.devicesPath, nextDevices);
        const controlSocketDir = resolvePosixControlSocketDir(opts.accountId, opts.platform);
        writeFileSync(
            sshInfo.configPath,
            renderSharedSshConfig({
                privateKeyPath: sshInfo.privateKeyPath,
                knownHostsPath: sshInfo.knownHostsPath,
                devices: nextDevices,
                controlSocketDir,
            }),
            { mode: 0o600 },
        );
        safeChmod(sshInfo.configPath, 0o600);
        syncSharedUserRulesFiles({
            userRoot: sshInfo.userRoot,
            spaceId: readKnownSharedSpaceId(opts.lmcHomeDir, opts.accountId),
            sharedReadOnlySpaceId: readKnownSharedAllSpaceId(opts.lmcHomeDir, opts.accountId),
            devices: nextDevices,
            sshConfigPath: sshInfo.configPath,
            extraManagedTargets: listExistingEngineRulesTargets(opts.lmcHomeDir, opts.accountId),
        });
    }
    return { removed, devices: nextDevices };
}

/**
 * Persist or clear Yulor Companion metadata on a saved LAN device alias and resync
 * the member's `AGENTS.md` / `CLAUDE.md` (plus initialized engine rules).
 * Returns the full stored device list; callers MUST sanitize with `sanitizeLanDevicesForClient`
 * before returning over HTTP/RPC.
 */
export function updateSharedLanDeviceCompanionMeta(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    companion: SharedLanDeviceCompanionMeta | null;
    platform?: NodeJS.Platform;
}): { updated: boolean; device?: SharedLanDeviceEntry; devices: SharedLanDeviceEntry[] } {
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });
    const targetLower = opts.alias.trim().toLowerCase();
    let updated = false;
    let updatedDevice: SharedLanDeviceEntry | undefined;
    const nextDevices = sshInfo.devices.map((dev) => {
        if (dev.alias.toLowerCase() !== targetLower) return dev;
        updated = true;
        const { companion: _prev, ...base } = dev;
        updatedDevice = opts.companion ? { ...base, companion: opts.companion } : base;
        return updatedDevice;
    });
    if (updated) {
        writeSharedLanDevices(sshInfo.devicesPath, nextDevices);
        syncSharedUserRulesFiles({
            userRoot: sshInfo.userRoot,
            spaceId: readKnownSharedSpaceId(opts.lmcHomeDir, opts.accountId),
            sharedReadOnlySpaceId: readKnownSharedAllSpaceId(opts.lmcHomeDir, opts.accountId),
            devices: nextDevices,
            sshConfigPath: sshInfo.configPath,
            extraManagedTargets: listExistingEngineRulesTargets(opts.lmcHomeDir, opts.accountId),
        });
    }
    return { updated, ...(updatedDevice ? { device: updatedDevice } : {}), devices: nextDevices };
}

export interface PortableSharedSshProfilePayload {
    privateKeyPem: string;
    publicKey: string;
    fingerprint: string;
    devices: SharedLanDeviceEntry[];
}

function isValidPortablePrivateKeyPem(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (trimmed.length < 64 || trimmed.length > 8192) return false;
    return (
        (trimmed.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----') && trimmed.includes('-----END OPENSSH PRIVATE KEY-----'))
        || (trimmed.startsWith('-----BEGIN PRIVATE KEY-----') && trimmed.includes('-----END PRIVATE KEY-----'))
    );
}

function isValidPortablePublicKey(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    return trimmed.length >= 24 && trimmed.length <= 2048 && /^ssh-(?:ed25519|rsa)\s+[A-Za-z0-9+/=]+/.test(trimmed);
}

function hardenWindowsPrivateKeyAcl(privateKeyPath: string, platform: NodeJS.Platform): void {
    if (platform !== 'win32') return;
    try {
        const user = process.env.USERNAME?.trim();
        const args = [privateKeyPath, '/inheritance:r'];
        if (user) args.push('/grant:r', `${user}:F`);
        args.push('/grant:r', '*S-1-5-18:F');
        execFileSync('icacls.exe', args, { stdio: 'ignore', windowsHide: true, timeout: 4000 });
    } catch {
        // Best-effort ACL hardening on Windows.
    }
}

/**
 * Export this member's full isolated SSH keypair + saved LAN devices (including
 * Companion auth tokens) over the E2E-encrypted machine RPC channel so the Centre
 * server can seal & replicate it across all assigned `work` / `shared` hosts.
 */
export function exportSharedAccountSshProfile(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
}): PortableSharedSshProfilePayload | null {
    const info = ensureSharedAccountSsh(opts);
    if (!info.publicKey || !existsSync(info.privateKeyPath)) {
        return null;
    }
    const privateKeyPem = readFileSync(info.privateKeyPath, 'utf8');
    if (!isValidPortablePrivateKeyPem(privateKeyPem) || !isValidPortablePublicKey(info.publicKey)) {
        return null;
    }
    return {
        privateKeyPem: privateKeyPem.trim() + '\n',
        publicKey: info.publicKey.trim(),
        fingerprint: info.fingerprint || computeSshPublicKeyFingerprint(info.publicKey),
        devices: info.devices,
    };
}

/**
 * Idempotently materialize a member's canonical portable SSH keypair, personal LAN
 * devices, and Companion metadata onto this host so switching between `work` and
 * `shared` hosts requires zero re-binding or PC re-configuration.
 */
export function syncSharedAccountSshProfile(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
    version: number;
    privateKeyPem: string;
    publicKey: string;
    fingerprint?: string;
    devices: unknown[];
}): {
    ok: boolean;
    skipped: boolean;
    version: number;
    publicKey: string;
    fingerprint: string;
    devices: ReturnType<typeof sanitizeLanDevicesForClient>;
} {
    const platform = opts.platform ?? process.platform;
    if (!isValidPortablePrivateKeyPem(opts.privateKeyPem) || !isValidPortablePublicKey(opts.publicKey)) {
        throw new Error('Invalid portable SSH keypair payload');
    }
    const version = Number.isInteger(opts.version) && opts.version > 0 ? opts.version : 1;
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform,
        skipKeygen: true,
    });

    const metaPath = join(sshInfo.sshDir, 'portable-ssh-meta.json');
    const normalizedPublicKey = opts.publicKey.trim();
    const fingerprint = opts.fingerprint?.trim() || computeSshPublicKeyFingerprint(normalizedPublicKey);

    if (existsSync(metaPath) && existsSync(sshInfo.privateKeyPath) && existsSync(sshInfo.publicKeyPath)) {
        try {
            const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { version?: number };
            const currentPub = readFileSync(sshInfo.publicKeyPath, 'utf8').trim();
            if (meta?.version === version && currentPub === normalizedPublicKey) {
                return {
                    ok: true,
                    skipped: true,
                    version,
                    publicKey: normalizedPublicKey,
                    fingerprint,
                    devices: sanitizeLanDevicesForClient(sshInfo.devices),
                };
            }
        } catch {
            // Re-materialize cleanly if meta file is unreadable.
        }
    }

    const nextDevices: SharedLanDeviceEntry[] = [];
    const seen = new Set<string>();
    for (const raw of Array.isArray(opts.devices) ? opts.devices : []) {
        if (!isPlainRecord(raw)) continue;
        const alias = typeof raw.alias === 'string' ? raw.alias.trim() : '';
        const host = typeof raw.host === 'string' ? raw.host.trim() : '';
        const username = typeof raw.username === 'string' ? raw.username.trim() : '';
        const port = typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535 ? raw.port : 22;
        const devOs: SharedLanDeviceOs = raw.os === 'macos' || raw.os === 'linux' ? raw.os : 'windows';
        if (!SAFE_ALIAS_RE.test(alias) || !host || host.length > 253 || !SAFE_USERNAME_RE.test(username)) continue;
        const lower = alias.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        const companion = normalizeCompanionMeta(raw.companion);
        nextDevices.push({
            alias,
            host,
            port,
            username,
            os: devOs,
            verifiedAt: typeof raw.verifiedAt === 'string' && raw.verifiedAt ? raw.verifiedAt : new Date().toISOString(),
            lastTestStatus: 'ok',
            ...(companion ? { companion } : {}),
        });
    }
    nextDevices.sort((a, b) => a.alias.localeCompare(b.alias));

    writeFileSync(sshInfo.privateKeyPath, opts.privateKeyPem.trim() + '\n', { mode: 0o600 });
    safeChmod(sshInfo.privateKeyPath, 0o600);
    hardenWindowsPrivateKeyAcl(sshInfo.privateKeyPath, platform);

    writeFileSync(sshInfo.publicKeyPath, normalizedPublicKey + '\n', { mode: 0o644 });
    safeChmod(sshInfo.publicKeyPath, 0o644);

    writeSharedLanDevices(sshInfo.devicesPath, nextDevices);

    const controlSocketDir = resolvePosixControlSocketDir(opts.accountId, platform);
    if (controlSocketDir) {
        mkdirSync(controlSocketDir, { recursive: true, mode: 0o700 });
        safeChmod(controlSocketDir, 0o700);
    }
    writeFileSync(
        sshInfo.configPath,
        renderSharedSshConfig({
            privateKeyPath: sshInfo.privateKeyPath,
            knownHostsPath: sshInfo.knownHostsPath,
            devices: nextDevices,
            controlSocketDir,
        }),
        { mode: 0o600 },
    );
    safeChmod(sshInfo.configPath, 0o600);

    writeFileSync(
        metaPath,
        JSON.stringify({ version, syncedAt: new Date().toISOString() }, null, 2) + '\n',
        { mode: 0o600 },
    );
    safeChmod(metaPath, 0o600);

    syncSharedUserRulesFiles({
        userRoot: sshInfo.userRoot,
        spaceId: readKnownSharedSpaceId(opts.lmcHomeDir, opts.accountId),
        sharedReadOnlySpaceId: readKnownSharedAllSpaceId(opts.lmcHomeDir, opts.accountId),
        devices: nextDevices,
        sshConfigPath: sshInfo.configPath,
        extraManagedTargets: listExistingEngineRulesTargets(opts.lmcHomeDir, opts.accountId),
    });

    return {
        ok: true,
        skipped: false,
        version,
        publicKey: normalizedPublicKey,
        fingerprint,
        devices: sanitizeLanDevicesForClient(nextDevices),
    };
}
