import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const SAFE_ACCOUNT_ID = /^[\w-]{1,191}$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function assertSafeAccountId(accountId: string): string {
    if (!SAFE_ACCOUNT_ID.test(accountId) || accountId === '__owner__' || (accountId.startsWith('__') && accountId.endsWith('__'))) {
        throw new Error('Invalid shared account identifier');
    }
    return accountId;
}

const ACCOUNT_ID_MARKER_FILE = '.lmc-account-id';

function readUserRootAccountMarker(userRoot: string): string | null {
    const markerPath = join(userRoot, ACCOUNT_ID_MARKER_FILE);
    if (!existsSync(markerPath)) return null;
    try {
        const raw = readFileSync(markerPath, 'utf8').trim();
        return raw || null;
    } catch {
        return null;
    }
}

function writeUserRootAccountMarker(userRoot: string, accountId: string): void {
    const markerPath = join(userRoot, ACCOUNT_ID_MARKER_FILE);
    try {
        if (existsSync(markerPath) && readFileSync(markerPath, 'utf8').trim() === accountId) {
            return;
        }
        writeFileSync(markerPath, `${accountId}\n`, { mode: 0o600 });
        try { chmodSync(markerPath, 0o600); } catch {}
    } catch {
        // Non-fatal; directory isolation still applies.
    }
}

function expandLeadingTilde(rawPath: string, homeDir: string): string {
    if (rawPath === '~') return homeDir;
    if (rawPath.startsWith('~/') || rawPath.startsWith(`~${sep}`)) {
        return join(homeDir, rawPath.slice(2));
    }
    return rawPath;
}

function tryCanonicalPath(targetPath: string): string {
    const resolved = resolve(targetPath);
    let current = resolved;
    const suffix: string[] = [];
    while (true) {
        try {
            const realBase = realpathSync(current);
            return suffix.length > 0 ? join(realBase, ...suffix.reverse()) : realBase;
        } catch {
            const parent = dirname(current);
            if (parent === current) return resolved;
            suffix.push(basename(current));
            current = parent;
        }
    }
}

export function isInsideRoot(candidatePath: string, rootPath: string): boolean {
    const rel = relative(tryCanonicalPath(rootPath), tryCanonicalPath(candidatePath));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function deriveSharedAccountSlugPure(accountId: string, accountUsername?: string): string {
    const safeId = assertSafeAccountId(accountId);
    const idHash = createHash('sha256').update(safeId).digest('hex').slice(0, 6);
    const rawName = typeof accountUsername === 'string' ? accountUsername.trim() : '';
    if (rawName) {
        if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,40}$/.test(rawName)) {
            const lower = rawName.toLowerCase();
            return lower === 'default' ? `u-default-${idHash}` : lower;
        }
        const cleaned = rawName
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 28);
        return cleaned ? `${cleaned}-${idHash}` : `u-${idHash}`;
    }
    const lowerId = safeId.toLowerCase().slice(0, 48);
    return lowerId === 'default' ? `u-default-${idHash}` : lowerId;
}

export function sanitizeSharedProjectName(raw?: string | null): string {
    if (typeof raw !== 'string') return 'default';
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '.' || trimmed === '..') return 'default';
    const cleaned = trimmed
        .replace(/[\\/]+/g, '-')
        .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '')
        .slice(0, 64);
    if (!cleaned || cleaned === '.' || cleaned === '..') return 'default';
    return cleaned;
}

function readConfiguredWorkspaceRoot(accountId: string, lmcHomeDir: string): string | null {
    const policyPath = join(lmcHomeDir, 'shared-account-policies.json');
    if (!existsSync(policyPath)) return null;
    try {
        const parsed = JSON.parse(readFileSync(policyPath, 'utf8'));
        if (!isPlainRecord(parsed)) return null;
        if (isPlainRecord(parsed.accounts) && Object.hasOwn(parsed.accounts, accountId)) {
            const acct = parsed.accounts[accountId];
            if (isPlainRecord(acct) && typeof acct.workspaceRoot === 'string' && acct.workspaceRoot.trim()) {
                return acct.workspaceRoot.trim();
            }
        }
        if (isPlainRecord(parsed.defaultPolicy) && typeof parsed.defaultPolicy.workspaceRoot === 'string' && parsed.defaultPolicy.workspaceRoot.trim()) {
            return parsed.defaultPolicy.workspaceRoot.trim();
        }
    } catch {
        // Ignore unreadable policy file.
    }
    return null;
}

export interface SharedAccountWorkspacePaths {
    workspaceRoot: string;
    userRoot: string;
    projectsRoot: string;
    projectName: string;
    projectDir: string;
}

/**
 * Resolve per-account isolated workspace and project directory paths.
 * - When `workspaceRoot` is configured in `shared-account-policies.json` (e.g. data disk),
 *   uses `<workspaceRoot>/<slug>-<short6>/projects/<project>`.
 * - When no `workspaceRoot` is configured and no explicit `project` is requested,
 *   keeps backward-compatible `<lmcHomeDir>/shared-workspaces/<accountId>`.
 */
export function resolveSharedAccountWorkspacePaths(opts: {
    accountId: string;
    accountUsername?: string;
    project?: string | null;
    lmcHomeDir: string;
    hostHomeDir?: string;
    ensureDirs?: boolean;
}): SharedAccountWorkspacePaths {
    const safeAccountId = assertSafeAccountId(opts.accountId);
    const resolvedLmcHome = resolve(opts.lmcHomeDir);
    const resolvedHostHome = resolve(opts.hostHomeDir ?? os.homedir());
    const configuredRootRaw = readConfiguredWorkspaceRoot(safeAccountId, resolvedLmcHome);

    if (!configuredRootRaw) {
        const legacyBase = join(resolvedLmcHome, 'shared-workspaces');
        const userRoot = resolve(join(legacyBase, safeAccountId));
        if (!isInsideRoot(userRoot, legacyBase)) {
            throw new Error('Invalid shared account workspace root');
        }
        const projectsRoot = join(userRoot, 'projects');
        const hasExplicitProject = typeof opts.project === 'string' && opts.project.trim().length > 0;
        const projectName = hasExplicitProject ? sanitizeSharedProjectName(opts.project) : 'default';
        const projectDir = hasExplicitProject ? resolve(join(projectsRoot, projectName)) : userRoot;
        if (!isInsideRoot(projectDir, userRoot)) {
            throw new Error('Invalid shared project path');
        }
        if (opts.ensureDirs !== false) {
            mkdirSync(projectDir, { recursive: true, mode: 0o700 });
        }
        return { workspaceRoot: legacyBase, userRoot, projectsRoot, projectName, projectDir };
    }

    const workspaceRoot = resolve(expandLeadingTilde(configuredRootRaw, resolvedHostHome));
    const slug = deriveSharedAccountSlugPure(safeAccountId, opts.accountUsername);
    const shortId = createHash('sha256').update(safeAccountId).digest('hex').slice(0, 6);
    let userRoot: string | null = null;
    if (!opts.accountUsername?.trim() && existsSync(workspaceRoot)) {
        try {
            const match = readdirSync(workspaceRoot, { withFileTypes: true }).find((entry) => {
                if (!entry.isDirectory() || !entry.name.endsWith(`-${shortId}`)) return false;
                const candidate = resolve(join(workspaceRoot, entry.name));
                if (!isInsideRoot(candidate, workspaceRoot)) return false;
                const marker = readUserRootAccountMarker(candidate);
                return marker === null || marker === safeAccountId;
            });
            if (match) {
                const candidate = resolve(join(workspaceRoot, match.name));
                if (isInsideRoot(candidate, workspaceRoot)) {
                    userRoot = candidate;
                }
            }
        } catch {
            // Fall through to deterministic path.
        }
    }
    if (!userRoot) {
        const readableFolder = slug.endsWith(`-${shortId}`) ? slug : `${slug}-${shortId}`;
        userRoot = resolve(join(workspaceRoot, readableFolder));
    }
    if (!isInsideRoot(userRoot, workspaceRoot)) {
        throw new Error('Invalid shared account workspace root');
    }

    const projectsRoot = join(userRoot, 'projects');
    const projectName = sanitizeSharedProjectName(opts.project);
    const projectDir = resolve(join(projectsRoot, projectName));
    if (!isInsideRoot(projectDir, projectsRoot)) {
        throw new Error('Invalid shared project path');
    }

    if (opts.ensureDirs !== false) {
        mkdirSync(join(projectsRoot, 'default'), { recursive: true, mode: 0o700 });
        mkdirSync(projectDir, { recursive: true, mode: 0o700 });
        writeUserRootAccountMarker(userRoot, safeAccountId);
    }

    return {
        workspaceRoot,
        userRoot,
        projectsRoot,
        projectName,
        projectDir,
    };
}

export interface SharedAccountBrowserPaths {
    accountId: string;
    accountSlug: string;
    userRoot: string;
    profileDir: string;
    downloadsDir: string;
    configPath: string;
    statePath: string;
    metaPath: string;
    usesDataDisk: boolean;
}

export interface ProvisionedSharedBrowserProfile extends SharedAccountBrowserPaths {
    preferencesPath: string;
    firstRunPath: string;
    createdProfile: boolean;
}

/**
 * Resolve the dedicated per-user isolated Chrome profile, downloads directory,
 * and config manifest paths. When `workspaceRoot` is configured (data disk),
 * stores the browser profile alongside the user's isolated projects under
 * `<workspaceRoot>/<slug>-<short6>/browser-profile` and keeps a lightweight
 * metadata pointer in `<lmcHomeDir>/shared-profiles/<accountId>/browser-meta.json`
 * so runtime helpers with only `accountId` always attach to the exact same profile.
 */
export function resolveSharedAccountBrowserPaths(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
}): SharedAccountBrowserPaths {
    const safeAccountId = assertSafeAccountId(opts.accountId);
    const resolvedLmcHome = resolve(opts.lmcHomeDir);
    const resolvedHostHome = resolve(opts.hostHomeDir ?? os.homedir());
    const sharedProfileMetaDir = join(resolvedLmcHome, 'shared-profiles', safeAccountId);
    const statePath = join(sharedProfileMetaDir, 'browser-instance.json');
    const metaPath = join(sharedProfileMetaDir, 'browser-meta.json');
    const configuredRootRaw = readConfiguredWorkspaceRoot(safeAccountId, resolvedLmcHome);

    if (!configuredRootRaw) {
        const accountSlug = deriveSharedAccountSlugPure(safeAccountId, opts.accountUsername);
        return {
            accountId: safeAccountId,
            accountSlug,
            userRoot: sharedProfileMetaDir,
            profileDir: join(sharedProfileMetaDir, 'chrome-profile'),
            downloadsDir: join(sharedProfileMetaDir, 'downloads'),
            configPath: join(sharedProfileMetaDir, 'browser-config.json'),
            statePath,
            metaPath,
            usesDataDisk: false,
        };
    }

    const workspaceRoot = resolve(expandLeadingTilde(configuredRootRaw, resolvedHostHome));
    const shortId = createHash('sha256').update(safeAccountId).digest('hex').slice(0, 6);
    let userRoot: string | null = null;
    let accountSlug = deriveSharedAccountSlugPure(safeAccountId, opts.accountUsername);

    if (!opts.accountUsername?.trim()) {
        // 1. Prefer previously recorded data-disk root from browser-meta.json.
        if (existsSync(metaPath)) {
            try {
                const parsed = JSON.parse(readFileSync(metaPath, 'utf8'));
                if (
                    isPlainRecord(parsed)
                    && typeof parsed.userRoot === 'string'
                    && parsed.userRoot.trim()
                    && isInsideRoot(parsed.userRoot, workspaceRoot)
                ) {
                    userRoot = resolve(parsed.userRoot);
                    if (typeof parsed.accountSlug === 'string' && parsed.accountSlug.trim()) {
                        accountSlug = parsed.accountSlug.trim();
                    }
                }
            } catch {
                // Fall through to workspaceRoot scan.
            }
        }
        // 2. Scan workspaceRoot for an existing `<slug>-<short6>` folder verified by marker.
        if (!userRoot && existsSync(workspaceRoot)) {
            try {
                const match = readdirSync(workspaceRoot, { withFileTypes: true }).find((entry) => {
                    if (!entry.isDirectory() || !entry.name.endsWith(`-${shortId}`)) return false;
                    const candidate = resolve(join(workspaceRoot, entry.name));
                    if (!isInsideRoot(candidate, workspaceRoot)) return false;
                    const marker = readUserRootAccountMarker(candidate);
                    return marker === null || marker === safeAccountId;
                });
                if (match) {
                    const candidate = resolve(join(workspaceRoot, match.name));
                    if (isInsideRoot(candidate, workspaceRoot)) {
                        userRoot = candidate;
                        accountSlug = match.name.slice(0, -shortId.length - 1) || accountSlug;
                    }
                }
            } catch {
                // Fall through to deterministic path.
            }
        }
    }

    if (!userRoot) {
        const readableFolder = accountSlug.endsWith(`-${shortId}`) ? accountSlug : `${accountSlug}-${shortId}`;
        userRoot = resolve(join(workspaceRoot, readableFolder));
    }
    if (!isInsideRoot(userRoot, workspaceRoot)) {
        throw new Error('Invalid shared account browser root');
    }

    return {
        accountId: safeAccountId,
        accountSlug,
        userRoot,
        profileDir: join(userRoot, 'browser-profile'),
        downloadsDir: join(userRoot, 'downloads'),
        configPath: join(userRoot, 'browser-config.json'),
        statePath,
        metaPath,
        usesDataDisk: true,
    };
}

/**
 * Idempotently create and pre-seed a dedicated per-user Chrome profile,
 * downloads directory, and non-secret `browser-config.json` manifest.
 * Never overwrites an existing user's Chrome Preferences or cookies.
 */
export function provisionSharedAccountBrowserProfile(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    executablePath?: string | null;
    mcpScript?: string | null;
}): ProvisionedSharedBrowserProfile {
    const paths = resolveSharedAccountBrowserPaths(opts);
    const defaultProfileDir = join(paths.profileDir, 'Default');
    const preferencesPath = join(defaultProfileDir, 'Preferences');
    const firstRunPath = join(paths.profileDir, 'First Run');
    const createdProfile = !existsSync(preferencesPath);

    mkdirSync(defaultProfileDir, { recursive: true, mode: 0o700 });
    mkdirSync(paths.downloadsDir, { recursive: true, mode: 0o700 });
    mkdirSync(dirname(paths.metaPath), { recursive: true, mode: 0o700 });

    if (!existsSync(firstRunPath)) {
        writeFileSync(firstRunPath, '', { mode: 0o600 });
    }
    if (!existsSync(preferencesPath)) {
        const initialPreferences = {
            browser: {
                has_seen_welcome_page: true,
                check_default_browser: false,
            },
            credentials_enable_service: false,
            profile: {
                name: paths.accountSlug,
                password_manager_enabled: false,
                exit_type: 'Normal',
                exited_cleanly: true,
            },
            signin: {
                allowed: false,
                allowed_on_next_startup: false,
            },
            sync: {
                requested: false,
            },
            download: {
                default_directory: paths.downloadsDir,
                prompt_for_download: false,
            },
            translate: {
                enabled: false,
            },
        };
        writeFileSync(preferencesPath, JSON.stringify(initialPreferences, null, 2) + '\n', { mode: 0o600 });
    }

    let initializedAt = new Date().toISOString();
    if (existsSync(paths.configPath)) {
        try {
            const prev = JSON.parse(readFileSync(paths.configPath, 'utf8'));
            if (isPlainRecord(prev) && typeof prev.initializedAt === 'string') {
                initializedAt = prev.initializedAt;
            }
        } catch {
            // Rewrite clean manifest below.
        }
    }

    const manifest = {
        schemaVersion: 1,
        isolationMode: 'dedicated-user-profile',
        accountId: paths.accountId,
        accountSlug: paths.accountSlug,
        userRoot: paths.userRoot,
        profileDir: paths.profileDir,
        downloadsDir: paths.downloadsDir,
        statePath: paths.statePath,
        ...(opts.executablePath ? { executablePath: opts.executablePath } : {}),
        ...(opts.mcpScript ? { mcpScript: opts.mcpScript } : {}),
        initializedAt,
        updatedAt: new Date().toISOString(),
    };
    const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
    writeFileSync(paths.configPath, manifestJson, { mode: 0o600 });
    writeFileSync(paths.metaPath, manifestJson, { mode: 0o600 });
    for (const file of [paths.configPath, paths.metaPath]) {
        try {
            chmodSync(file, 0o600);
        } catch {
            // Ignore on Windows.
        }
    }

    return {
        ...paths,
        preferencesPath,
        firstRunPath,
        createdProfile,
    };
}

export function listSharedAccountProjects(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
}): { workspaceRoot: string; projects: Array<{ name: string; path: string; isDefault?: boolean }> } {
    const paths = resolveSharedAccountWorkspacePaths({ ...opts, ensureDirs: true });
    mkdirSync(join(paths.projectsRoot, 'default'), { recursive: true, mode: 0o700 });
    try {
        provisionSharedAccountBrowserProfile({
            accountId: opts.accountId,
            accountUsername: opts.accountUsername,
            lmcHomeDir: opts.lmcHomeDir,
            hostHomeDir: opts.hostHomeDir,
        });
    } catch {
        // Non-fatal while listing projects.
    }
    const names = new Set<string>(['default']);
    try {
        for (const entry of readdirSync(paths.projectsRoot, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
            names.add(entry.name);
        }
    } catch {
        // Default project already included.
    }
    const sorted = [...names].sort((a, b) => (a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b)));
    return {
        workspaceRoot: paths.userRoot,
        projects: sorted.map((name) => ({
            name,
            path: name,
            ...(name === 'default' ? { isDefault: true } : {}),
        })),
    };
}
