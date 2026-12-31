import { z } from 'zod';
import { existsSync, readFileSync, lstatSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import { restoreClusterNativeThreadForRun } from './clusterTurnDeltaSync';
import { loadLastKnownGoodMcpSnapshot } from '@/modules/marketplace/mcpLkgSnapshot';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import axios from 'axios';
import { SharedRuntimeSchema } from 'lmc-wire';
import { configuration } from '@/configuration';
import type { Credentials } from '@/persistence';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';
import { specialistWorkspace } from './specialistWorkspace';
import { isInsideRoot, listSharedAccountProjects, resolveSharedAccountWorkspacePaths } from './sharedAccountWorkspace';
import {
    formatConcurrencyLimitError,
    isCanonicalSharedPermissionMode,
    readConcurrencyLimits,
} from './concurrencyLimits';
import {
    clearForbiddenAgentHostsCache,
    ensureSharedAccountSsh,
    exportSharedAccountSshProfile,
    removeSharedLanDevice,
    sanitizeLanDeviceForClient,
    sanitizeLanDevicesForClient,
    syncSharedAccountSshProfile,
    writeForbiddenAgentHostsCache,
    testAndSaveSharedLanDevice,
    type SharedLanDeviceOs,
} from './sharedUserEnv';
import {
    checkLanCompanionStatus,
    fetchLanCompanionAuditViaSsh,
    installLanCompanionViaSsh,
    uninstallLanCompanionViaSsh,
    updateLanCompanionPolicyViaSsh,
} from './lanCompanion';
import {
    browseBoundLanDeviceDirectories,
    saveFileToBoundLanDevice,
    scanBoundLanDeviceWorkspaceSkills,
} from './lanDeviceFileTransfer';

// Use the same validation at the daemon RPC boundary and when consuming the
// private one-shot launch file. Ordinary shared leases use SharedRuntimeSchema.
export const specialistRuntimeSchema = SharedRuntimeSchema.extend({
    managedDirectory: z.string().min(1).max(2048).optional(),
    specialistAdminExclusive: z.literal(true).optional(),
    specialistAdminToolchain: z.literal(true).optional(),
    specialistMemberRun: z.literal(true).optional(),
    isHrSpecialist: z.literal(true).optional(),
    allowChildWorkers: z.literal(true).optional(),
    specialistChildWorker: z.literal(true).optional(),
    parentSessionId: z.string().regex(/^[\w-]{1,191}$/).optional(),
});
type SessionRuntime = z.infer<typeof specialistRuntimeSchema>;

/** Only the server may attest admin ownership. Metadata, environment flags
 * and the absence of a sandbox are insufficient on personal devices. */
function isAttestedAdminExclusive(run: SessionRuntime | null): boolean {
    if (process.env.LMC_SPECIALIST_ISOLATED === '1' || !run?.specialistService || !run.specialistAdminExclusive
        || run.project !== undefined || run.managedDirectory !== undefined || run.clusterManaged || run.transferProvenance
        || !run.specialistId || !run.specialistRunId || run.accountUsername !== '__specialist__' + run.specialistId) return false;
    return run.specialistChildWorker
        ? Boolean(run.parentSessionId && run.parentSessionId !== run.sessionId && !run.allowChildWorkers && !run.isHrSpecialist)
        : run.parentSessionId === undefined;
}

// Native login alone (including legacy launches and webhooks) never grants host tools.
export function canUseHostAdminToolchain(run: SessionRuntime | null): boolean {
    return run?.specialistAdminToolchain === true && isAttestedAdminExclusive(run);
}

export function canUseNativeClaudeKeychain(run: SessionRuntime | null, platform = process.platform): boolean {
    return platform === 'darwin' && run?.engine === 'claude' && isAttestedAdminExclusive(run);
}

let runtime: SessionRuntime | null | undefined;
let invalidRuntime = false;
export function getSharedRuntime(): SessionRuntime | null {
    if (invalidRuntime) throw new Error('共享会话启动身份无效');
    if (runtime !== undefined) return runtime;
    const path = process.env.LMC_SESSION_RUNTIME_FILE;
    runtime = null;
    if (!path) return null;
    delete process.env.LMC_SESSION_RUNTIME_FILE;
    try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024 || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) throw new Error();
        runtime = specialistRuntimeSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
        if (runtime.specialistService && runtime.specialistMemberRun && !runtime.specialistChildWorker
            && runtime.accountUsername === '__specialist__' + runtime.specialistId) {
            process.env.LMC_SPECIALIST_MEMBER_RUN = '1';
        } else {
            delete process.env.LMC_SPECIALIST_MEMBER_RUN;
        }
        if (runtime.specialistService && runtime.project) {
            const workspace = specialistWorkspace(runtime, configuration.lmcHomeDir);
            if (realpathSync(workspace.projectDir) !== realpathSync(process.cwd())) throw new Error();
            process.env.LMC_SPECIALIST_ISOLATED = '1';
        }
    } catch { invalidRuntime = true; throw new Error('共享会话启动身份无效，未使用设备拥有者的 LMC 登录'); }
    finally { try { unlinkSync(path); } catch { /* Parent also cleans up. */ } }
    return runtime;
}

export function sharedRuntimeCredentials(): Credentials | null {
    const run = getSharedRuntime();
    return run ? { token: run.token, encryption: { type: 'dataKey', publicKey: new Uint8Array(Buffer.from(run.publicKey, 'base64')), machineKey: new Uint8Array(32) } } : null;
}

const ALLOWED_SHARED_CONFIGURE_KEYS = new Set([
    'queueMode',
    'model',
    'modelMode',
    'effort',
    'effortLevel',
    'permissionMode',
    'fastMode',
    'serviceTier',
    'refresh',
]);

let sharedRuntimeShutdownHandler: (() => Promise<void> | void) | null = null;
let sharedRuntimeShutdownTriggered = false;

/**
 * Register the active session runner's graceful shutdown routine so that if the
 * server explicitly revokes this shared session's machine/engine authorization
 * (HTTP 401/403 from `/v1/lmc/runtime/:id/authorize`), the process exits cleanly
 * and releases its daemon concurrency slot instead of deadlocking online.
 */
export function registerSharedRuntimeShutdown(handler: (() => Promise<void> | void) | null): void {
    sharedRuntimeShutdownHandler = handler;
    sharedRuntimeShutdownTriggered = false;
}

/**
 * Inspect an `/authorize` failure; only explicit 401/403 revocations trigger
 * shutdown (transient 5xx or network timeouts keep the session alive).
 */
export function handleSharedRuntimeAuthError(error: unknown): boolean {
    const status = (typeof axios.isAxiosError === 'function' && axios.isAxiosError(error))
        ? error.response?.status
        : (error && typeof error === 'object' && 'response' in error
            ? (error as { response?: { status?: number } }).response?.status
            : undefined);
    if (status !== 401 && status !== 403) return false;
    if (sharedRuntimeShutdownTriggered) return true;
    sharedRuntimeShutdownTriggered = true;
    const handler = sharedRuntimeShutdownHandler;
    if (handler) {
        Promise.resolve().then(() => handler()).catch(() => {});
    }
    const safetyTimer = setTimeout(() => {
        process.exit(0);
    }, 3_000);
    if (typeof safetyTimer.unref === 'function') safetyTimer.unref();
    return true;
}

export async function authorizeSharedRuntimeRpc(method: string, params: unknown) {
    const run = getSharedRuntime();
    if (!run || method === 'abort') return;
    const value = params as Record<string, unknown> | null;
    if (method === 'configure-session' && (!value || Object.keys(value).some(key => !ALLOWED_SHARED_CONFIGURE_KEYS.has(key)))) {
        throw new Error('共享设备会话暂不支持运行中切换引擎或修改宿主机登录凭据；如需更换引擎请新建会话');
    }
    try { await axios.post(`${configuration.serverUrl}/v1/lmc/runtime/${encodeURIComponent(run.sessionId)}/authorize`, {}, { headers: { Authorization: `Bearer ${run.token}` }, timeout: 10000 }); }
    catch (error) {
        handleSharedRuntimeAuthError(error);
        throw new Error('设备使用权限已变化或暂时无法核实');
    }
}

export function sharedProjectsHandler() {
    return async (input: unknown) => {
        const value = input as { accountId?: unknown; accountUsername?: unknown } | null;
        if (!value || typeof value.accountId !== 'string' || !/^[\w-]{1,191}$/.test(value.accountId)) {
            throw new Error('Invalid shared project request');
        }
        return listSharedAccountProjects({
            accountId: value.accountId,
            accountUsername: typeof value.accountUsername === 'string' ? value.accountUsername : undefined,
            lmcHomeDir: configuration.lmcHomeDir,
        });
    };
}

export function sharedSshHandler(deviceToken?: string) {
    return async (input: unknown) => {
        const value = input as {
            action?: unknown;
            accountId?: unknown;
            accountUsername?: unknown;
            alias?: unknown;
            host?: unknown;
            port?: unknown;
            username?: unknown;
            os?: unknown;
            allowDesktop?: unknown;
            allowBrowser?: unknown;
            policy?: unknown;
            limit?: unknown;
            version?: unknown;
            privateKeyPem?: unknown;
            publicKey?: unknown;
            fingerprint?: unknown;
            devices?: unknown;
            path?: unknown;
            maxSkills?: unknown;
            targetDir?: unknown;
            defaultDownloadDir?: unknown;
            name?: unknown;
            contentBase64?: unknown;
            downloadTicket?: unknown;
            mode?: unknown;
            reveal?: unknown;
            localNodeWinX64?: unknown;
            forbiddenHostTargets?: unknown;
        } | null;
        if (!value || typeof value.accountId !== 'string' || !/^[\w-]{1,191}$/.test(value.accountId)) {
            throw new Error('Invalid shared SSH request');
        }
        const accountId = value.accountId;
        const accountUsername = typeof value.accountUsername === 'string' ? value.accountUsername : undefined;
        const action = typeof value.action === 'string' ? value.action : 'status';

        const capturePortable = () => exportSharedAccountSshProfile({
            accountId,
            accountUsername,
            lmcHomeDir: configuration.lmcHomeDir,
        });

        if (action === 'export-profile') {
            const exported = capturePortable();
            if (!exported) {
                throw new Error('Unable to export portable SSH profile on this host');
            }
            return exported;
        }

        if (action === 'sync-profile') {
            if (typeof value.privateKeyPem !== 'string' || typeof value.publicKey !== 'string') {
                throw new Error('Invalid portable SSH sync payload');
            }
            return syncSharedAccountSshProfile({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                version: typeof value.version === 'number' ? value.version : 1,
                privateKeyPem: value.privateKeyPem,
                publicKey: value.publicKey,
                fingerprint: typeof value.fingerprint === 'string' ? value.fingerprint : undefined,
                devices: Array.isArray(value.devices) ? value.devices : [],
            });
        }

        const parseForbiddenHostTargets = (raw: unknown): string[] | undefined => {
            if (!Array.isArray(raw)) return undefined;
            const list = raw
                .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                .slice(0, 512);
            if (list.length > 0) {
                writeForbiddenAgentHostsCache(configuration.lmcHomeDir, accountId, list);
            } else {
                clearForbiddenAgentHostsCache(configuration.lmcHomeDir, accountId);
            }
            return list.length > 0 ? list : undefined;
        };

        if (action === 'status') {
            parseForbiddenHostTargets(value.forbiddenHostTargets);
            const info = ensureSharedAccountSsh({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
            });
            const portable = capturePortable();
            return {
                publicKey: info.publicKey,
                fingerprint: info.fingerprint,
                keyGenerated: info.keyGenerated,
                hostPlatform: process.platform,
                hostName: os.hostname(),
                sshConfigPath: info.configPath,
                devices: sanitizeLanDevicesForClient(info.devices),
                ...(portable ? { _portableProfile: portable } : {}),
            };
        }

        if (action === 'test-and-save') {
            if (typeof value.alias !== 'string' || typeof value.host !== 'string' || typeof value.username !== 'string') {
                throw new Error('Invalid LAN SSH test payload');
            }
            const port = typeof value.port === 'number' ? value.port : undefined;
            const targetOs: SharedLanDeviceOs | undefined =
                value.os === 'windows' || value.os === 'macos' || value.os === 'linux'
                    ? value.os
                    : undefined;
            const forbiddenHostTargets = parseForbiddenHostTargets(value.forbiddenHostTargets);
            const res = await testAndSaveSharedLanDevice({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
                host: value.host,
                port,
                username: value.username,
                os: targetOs,
                extraBlockedHosts: forbiddenHostTargets,
            });
            const portable = res.ok ? capturePortable() : null;
            return {
                ...res,
                ...(res.device ? { device: sanitizeLanDeviceForClient(res.device) } : {}),
                devices: sanitizeLanDevicesForClient(res.devices),
                ...(portable ? { _portableProfile: portable } : {}),
            };
        }

        if (action === 'remove') {
            if (typeof value.alias !== 'string' || !value.alias.trim()) {
                throw new Error('Invalid LAN SSH remove payload');
            }
            const res = removeSharedLanDevice({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
            });
            const portable = res.removed ? capturePortable() : null;
            return {
                ...res,
                devices: sanitizeLanDevicesForClient(res.devices),
                ...(portable ? { _portableProfile: portable } : {}),
            };
        }

        if (action === 'install-companion') {
            if (typeof value.alias !== 'string' || !value.alias.trim()) {
                throw new Error('Invalid Companion install payload');
            }
            const port = typeof value.port === 'number' ? value.port : undefined;
            const localNodeWinX64 = (value.localNodeWinX64 && typeof value.localNodeWinX64 === 'object')
                ? {
                    url: String((value.localNodeWinX64 as Record<string, unknown>).url ?? ''),
                    sha256: String((value.localNodeWinX64 as Record<string, unknown>).sha256 ?? ''),
                }
                : undefined;
            const forbiddenHostTargets = parseForbiddenHostTargets(value.forbiddenHostTargets);
            const res = await installLanCompanionViaSsh({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
                port,
                allowDesktop: value.allowDesktop !== false,
                allowBrowser: value.allowBrowser !== false,
                ...(value.policy && typeof value.policy === 'object' ? { policy: value.policy as any } : {}),
                ...(localNodeWinX64 ? { localNodeWinX64 } : {}),
                ...(forbiddenHostTargets ? { extraBlockedHosts: forbiddenHostTargets } : {}),
            });
            const portable = res.ok ? capturePortable() : null;
            return {
                ...res,
                ...(portable ? { _portableProfile: portable } : {}),
            };
        }

        if (action === 'companion-policy-update') {
            if (typeof value.alias !== 'string' || !value.alias.trim() || !value.policy || typeof value.policy !== 'object') {
                throw new Error('Invalid Companion policy payload');
            }
            const res = await updateLanCompanionPolicyViaSsh({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
                policy: value.policy as any,
            });
            const portable = res.ok ? capturePortable() : null;
            return {
                ...res,
                ...(portable ? { _portableProfile: portable } : {}),
            };
        }

        if (action === 'companion-audit') {
            if (typeof value.alias !== 'string' || !value.alias.trim()) {
                throw new Error('Invalid Companion audit payload');
            }
            const limit = typeof value.limit === 'number' ? value.limit : 40;
            return await fetchLanCompanionAuditViaSsh({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
                limit,
            });
        }

        if (action === 'companion-status') {
            if (typeof value.alias !== 'string' || !value.alias.trim()) {
                throw new Error('Invalid Companion status payload');
            }
            const res = await checkLanCompanionStatus({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
            });
            const portable = res.ok ? capturePortable() : null;
            return {
                ...res,
                ...(portable ? { _portableProfile: portable } : {}),
            };
        }

        if (action === 'uninstall-companion') {
            if (typeof value.alias !== 'string' || !value.alias.trim()) {
                throw new Error('Invalid Companion uninstall payload');
            }
            const res = await uninstallLanCompanionViaSsh({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
            });
            const portable = res.removed ? capturePortable() : null;
            return {
                ...res,
                ...(portable ? { _portableProfile: portable } : {}),
            };
        }

        if (action === 'browse-device-directories') {
            if (typeof value.alias !== 'string' || !value.alias.trim()) {
                throw new Error('Invalid bound device directory browse payload');
            }
            return await browseBoundLanDeviceDirectories({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
                path: typeof value.path === 'string' ? value.path : undefined,
                defaultDownloadDir: typeof value.defaultDownloadDir === 'string' ? value.defaultDownloadDir : undefined,
            });
        }

        if (action === 'companion-list-dir') {
            if (typeof value.alias !== 'string' || !value.alias.trim()) {
                throw new Error('Invalid Companion list-dir payload');
            }
            const alias = value.alias.trim();
            const sshInfo = ensureSharedAccountSsh({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
            });
            const device = sshInfo.devices.find((d) => d.alias.toLowerCase() === alias.toLowerCase());
            const defaultWorkspaces = device?.companion?.policy?.defaultWorkspaces ?? [];
            const res = await browseBoundLanDeviceDirectories({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias,
                path: typeof value.path === 'string' && value.path.trim() ? value.path.trim() : undefined,
                defaultDownloadDir: defaultWorkspaces[0],
            });
            if (!res.ok) {
                return {
                    ok: false,
                    os: device?.os,
                    quickPaths: defaultWorkspaces,
                    error: res.error,
                };
            }
            const quickPaths = Array.from(new Set([
                ...defaultWorkspaces,
                ...res.quickDirs.map((q) => q.path),
            ])).slice(0, 12);
            return {
                ok: true,
                path: res.currentPath,
                parentPath: res.parentPath ?? null,
                os: device?.os,
                entries: res.dirs.map((d) => ({ name: d.name, path: d.path, isDir: true })),
                quickPaths,
                transport: res.transport,
            };
        }

        if (action === 'scan-workspace-skills') {
            if (typeof value.alias !== 'string' || !value.alias.trim() || typeof value.path !== 'string' || !value.path.trim()) {
                throw new Error('Invalid bound device workspace skill scan payload');
            }
            return await scanBoundLanDeviceWorkspaceSkills({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
                path: value.path,
                maxSkills: typeof value.maxSkills === 'number' ? value.maxSkills : undefined,
            });
        }

        if (action === 'save-file-to-device') {
            if (typeof value.alias !== 'string' || !value.alias.trim() || typeof value.name !== 'string') {
                throw new Error('Invalid bound device file save payload');
            }
            return await saveFileToBoundLanDevice({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                alias: value.alias,
                name: value.name,
                contentBase64: typeof value.contentBase64 === 'string' ? value.contentBase64 : undefined,
                downloadTicket: typeof value.downloadTicket === 'string' ? value.downloadTicket : undefined,
                deviceToken,
                targetDir: typeof value.targetDir === 'string' ? value.targetDir : undefined,
                defaultDownloadDir: typeof value.defaultDownloadDir === 'string' ? value.defaultDownloadDir : undefined,
                mode: value.mode,
                reveal: value.reveal,
            });
        }

        throw new Error('Unsupported shared SSH action');
    };
}

const SAFE_RESUME_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

const activeSharedAccountsBySession = new Map<string, string>();
const inFlightSharedAccountsBySession = new Map<string, string>();

/**
 * Immediately forget an exited shared session so idle resource reapers
 * do not treat dead sessions as active until the next shared launch.
 */
export function unregisterActiveSharedSession(sessionId: string | undefined): void {
    if (!sessionId) return;
    activeSharedAccountsBySession.delete(sessionId);
}

/**
 * Return the set of shared account IDs that currently have at least one live
 * or in-flight shared session tracked on this daemon, so the idle browser
 * reaper never kills a browser actively bound to a live session's `--browserUrl`.
 */
export function getActiveSharedAccountIds(isSessionLive?: (sessionId: string) => boolean): Set<string> {
    if (isSessionLive) {
        for (const sid of Array.from(activeSharedAccountsBySession.keys())) {
            if (inFlightSharedAccountsBySession.has(sid)) continue;
            try {
                if (!isSessionLive(sid)) {
                    activeSharedAccountsBySession.delete(sid);
                }
            } catch {
                activeSharedAccountsBySession.delete(sid);
            }
        }
    }
    const ids = new Set<string>(activeSharedAccountsBySession.values());
    for (const acctId of inFlightSharedAccountsBySession.values()) {
        ids.add(acctId);
    }
    return ids;
}

/**
 * Return the number of shared-device launches currently awaiting spawn/registration
 * so daemon-wide concurrency checks include in-flight shared launches atomically.
 */
export function getInFlightSharedSessionCount(): number {
    return inFlightSharedAccountsBySession.size;
}

export function sharedRuntimeHandler(
    machineId: string,
    token: string,
    spawn: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>,
    isRunning?: (sessionId: string) => Promise<boolean> | boolean,
    getTotalLiveSessions?: () => Promise<number> | number,
    stopSession?: (sessionId: string) => Promise<boolean> | boolean,
) {
    const pending = new Map<string, Promise<{ type: 'success'; sessionId: string }>>();
    const pendingBySession = new Map<string, Promise<{ type: 'success'; sessionId: string }>>();
    const activeSharedSessions = new Map<string, string>(); // sessionId -> accountId
    const inFlightSharedSessions = new Map<string, string>(); // sessionId -> accountId (never pruned while spawning)

    // Serialize prune -> count -> reserve across concurrent shared launches so
    // two different sessionIds can never read the same pre-reservation counts.
    let slotCheckTail: Promise<void> = Promise.resolve();
    const withSlotCheckLock = async <T>(fn: () => Promise<T>): Promise<T> => {
        const prev = slotCheckTail;
        let release!: () => void;
        slotCheckTail = new Promise<void>((resolve) => { release = resolve; });
        await prev;
        try {
            return await fn();
        } finally {
            release();
        }
    };

    const pruneActiveSharedSessions = async () => {
        if (!isRunning) return;
        for (const sid of Array.from(activeSharedSessions.keys())) {
            if (inFlightSharedSessions.has(sid)) continue;
            try {
                if (!(await isRunning(sid))) {
                    activeSharedSessions.delete(sid);
                    activeSharedAccountsBySession.delete(sid);
                }
            } catch {
                activeSharedSessions.delete(sid);
                activeSharedAccountsBySession.delete(sid);
            }
        }
    };

    return async (input: unknown) => {
        const value = input as { sessionId?: unknown; launchId?: unknown; refresh?: unknown; replaceZombie?: unknown; autoReload?: unknown; expectedMcpRevision?: unknown } | null;
        if (!value || typeof value.sessionId !== 'string' || !/^[\w-]{1,191}$/.test(value.sessionId) || typeof value.launchId !== 'string' || !/^[\w-]{36}$/.test(value.launchId)) throw new Error('Invalid shared launch');
        const { sessionId, launchId } = value as { sessionId: string; launchId: string };
        const isRefreshRelaunch = value.refresh === true;
        const shouldReplaceZombie = value.replaceZombie === true;
        const isAutoReload = value.autoReload === true;
        const expectedMcpRevision = typeof value.expectedMcpRevision === 'string' && value.expectedMcpRevision.trim()
            ? value.expectedMcpRevision.trim().slice(0, 64)
            : undefined;
        if (pending.has(launchId)) return pending.get(launchId)!;
        if (pendingBySession.has(sessionId)) return pendingBySession.get(sessionId)!;
        const work = (async () => {
            // Only exempt same-session self-refresh from concurrency caps if this session
            // genuinely held a live slot/process at handler entry (prevents reviving stopped
            // sessions via `refresh: true` to bypass account/machine concurrency limits).
            const heldLiveSlotAtEntry = activeSharedSessions.has(sessionId) || Boolean(await isRunning?.(sessionId));
            const exemptFromConcurrencyCap = isRefreshRelaunch && heldLiveSlotAtEntry;
            if (isRefreshRelaunch && isRunning) {
                // During an in-place shared-session refresh, the previous runner may still
                // be releasing OS process handles for a second or two after disconnect.
                const exitDeadline = Date.now() + 8_000;
                while (await isRunning(sessionId) && Date.now() < exitDeadline) {
                    await new Promise((r) => setTimeout(r, 250));
                }
            }
            if (shouldReplaceZombie && isRunning && await isRunning(sessionId)) {
                // Server verified this session is offline (active=false), so any local
                // OS process still tracked under this sessionId is a disconnected zombie
                // that would otherwise make resume return a false success.
                try {
                    await stopSession?.(sessionId);
                } catch {}
                const reapDeadline = Date.now() + 5_000;
                while (await isRunning(sessionId) && Date.now() < reapDeadline) {
                    await new Promise((r) => setTimeout(r, 200));
                }
                if (await isRunning(sessionId)) {
                    throw new Error('旧会话进程仍在退出中，请稍后重试');
                }
            }
            if (await isRunning?.(sessionId)) return { type: 'success' as const, sessionId };
            let response;
            try { response = await axios.post(`${configuration.serverUrl}/v1/lmc/runtime/${sessionId}/claim`, { launchId }, { headers: { Authorization: `Bearer ${token}` }, timeout: 15_000 }); }
            catch { throw new Error('共享设备启动授权已失效或无法核实'); }
            const run = SharedRuntimeSchema.parse(response.data);
            if (run.machineId !== machineId || run.sessionId !== sessionId) throw new Error('Shared device scope mismatch');

            const {
                maxSharedAccount: maxPerAccount,
                maxMachineTotal: maxTotal,
                allowedPermissionModes,
            } = readConcurrencyLimits(run.accountId, configuration.lmcHomeDir);
            let reservedInFlight = false;
            if (isRunning) {
                await withSlotCheckLock(async () => {
                    await pruneActiveSharedSessions();
                    if (!activeSharedSessions.has(sessionId) && !inFlightSharedSessions.has(sessionId)) {
                        if (!exemptFromConcurrencyCap) {
                            const accountSessions = new Set<string>();
                            for (const [sid, acctId] of activeSharedSessions.entries()) {
                                if (acctId === run.accountId) accountSessions.add(sid);
                            }
                            for (const [sid, acctId] of inFlightSharedSessions.entries()) {
                                if (acctId === run.accountId) accountSessions.add(sid);
                            }
                            const accountCount = accountSessions.size;
                            if (maxPerAccount > 0 && accountCount >= maxPerAccount) {
                                throw new Error(formatConcurrencyLimitError('account', accountCount, maxPerAccount));
                            }
                            const trackedSharedUnion = new Set<string>([
                                ...activeSharedSessions.keys(),
                                ...inFlightSharedSessions.keys(),
                            ]);
                            const reportedTotal = getTotalLiveSessions
                                ? await getTotalLiveSessions()
                                : trackedSharedUnion.size;
                            const effectiveTotal = Math.max(trackedSharedUnion.size, reportedTotal);
                            if (maxTotal > 0 && effectiveTotal >= maxTotal) {
                                throw new Error(formatConcurrencyLimitError('machine', effectiveTotal, maxTotal));
                            }
                        }
                        // Reserve in-flight slot atomically before releasing the lock.
                        inFlightSharedSessions.set(sessionId, run.accountId);
                        inFlightSharedAccountsBySession.set(sessionId, run.accountId);
                        reservedInFlight = true;
                    }
                });
            }

            const effectivePermissionMode = (() => {
                const rawMode = run.permissionMode;
                if (!rawMode || !isCanonicalSharedPermissionMode(rawMode)) return undefined;
                if (allowedPermissionModes && !allowedPermissionModes.has(rawMode)) {
                    return allowedPermissionModes.has('default') ? 'default' : Array.from(allowedPermissionModes)[0];
                }
                return rawMode;
            })();

            const safeResumeClaudeId = run.resume
                && run.engine === 'claude'
                && typeof run.metadata.claudeSessionId === 'string'
                && SAFE_RESUME_ID_RE.test(run.metadata.claudeSessionId)
                ? run.metadata.claudeSessionId
                : undefined;
            const safeResumeCodexId = run.resume
                && run.engine === 'codex'
                && typeof run.metadata.codexThreadId === 'string'
                && SAFE_RESUME_ID_RE.test(run.metadata.codexThreadId)
                ? run.metadata.codexThreadId
                : undefined;
            const safeResumeAgyId = run.resume
                && run.engine === 'agy'
                && typeof run.metadata.agyConversationId === 'string'
                && SAFE_RESUME_ID_RE.test(run.metadata.agyConversationId)
                ? run.metadata.agyConversationId
                : undefined;
            const safeParentSessionId = typeof run.metadata.parentSessionId === 'string'
                && /^[\w-]{1,191}$/.test(run.metadata.parentSessionId)
                ? run.metadata.parentSessionId
                : undefined;
            const safeForkedFromMessageId = typeof run.metadata.forkedFromMessageId === 'string'
                && /^[\w-]{1,191}$/.test(run.metadata.forkedFromMessageId)
                ? run.metadata.forkedFromMessageId
                : undefined;
            const isSideChat = run.metadata.isSideChat === true;

            let file: string | null = null;
            try {
                const wsPaths = resolveSharedAccountWorkspacePaths({
                    accountId: run.accountId,
                    accountUsername: run.accountUsername,
                    project: run.project,
                    lmcHomeDir: configuration.lmcHomeDir,
                    ensureDirs: true,
                });
                const rawWorktreeSubdir = typeof (run.metadata as { sharedLaunch?: { worktreeSubdir?: unknown } }).sharedLaunch?.worktreeSubdir === 'string'
                    ? (run.metadata as { sharedLaunch?: { worktreeSubdir?: string } }).sharedLaunch!.worktreeSubdir!.trim()
                    : '';
                let spawnDirectory = wsPaths.projectDir;
                if (rawWorktreeSubdir) {
                    const segs = rawWorktreeSubdir.split('/');
                    const safeRel = !rawWorktreeSubdir.startsWith('/')
                        && !rawWorktreeSubdir.includes('\\')
                        && segs.length > 0
                        && segs.every((seg) => seg !== '' && seg !== '.' && seg !== '..');
                    if (!safeRel) {
                        throw new Error('无效的隔离工作树子目录路径');
                    }
                    const candidateDir = join(wsPaths.userRoot, ...segs);
                    if (!isInsideRoot(candidateDir, wsPaths.userRoot) || !existsSync(candidateDir) || !statSync(candidateDir).isDirectory()) {
                        throw new Error('指定的隔离工作树目录不存在或超出成员隔离工作区边界');
                    }
                    spawnDirectory = realpathSync(candidateDir);
                }
                // v2.9.0: rebuild or incrementally update the encrypted cluster vault's native thread inside the member's isolated profile before resuming.
                if (run.clusterManaged === true && run.clusterSync?.hasVault) {
                    await restoreClusterNativeThreadForRun({
                        serverUrl: configuration.serverUrl,
                        run,
                        workspaceDir: spawnDirectory,
                        homeDir: os.homedir(),
                        lmcHomeDir: configuration.lmcHomeDir,
                    }).catch(() => false);
                }
                const folder = join(configuration.lmcHomeDir, 'shared-runtimes');
                await mkdir(folder, { recursive: true, mode: 0o700 });
                file = join(folder, randomUUID() + '.json');
                await writeFile(file, JSON.stringify(run), { mode: 0o600, flag: 'wx' });
                const metaOrch = (run.metadata as { orchestration?: { role?: unknown; hub?: { sessionId?: unknown } } }).orchestration;
                const workerHubSessionId = metaOrch?.role === 'worker'
                    && typeof metaOrch?.hub?.sessionId === 'string'
                    && /^[\w-]{1,191}$/.test(metaOrch.hub.sessionId)
                    ? metaOrch.hub.sessionId
                    : undefined;
                const metaSummaryText = typeof (run.metadata as { summary?: { text?: unknown } }).summary?.text === 'string'
                    ? (run.metadata as { summary?: { text?: string } }).summary!.text!.trim()
                    : '';
                const metaName = typeof run.metadata.name === 'string' ? run.metadata.name.trim() : '';
                const workerTitle = (metaSummaryText || (metaName && metaName !== '新对话' ? metaName : '')).slice(0, 120) || undefined;
                const baseSpawnOpts = {
                    directory: spawnDirectory,
                    machineId,
                    agent: run.engine,
                    sharedRuntimeFile: file,
                    ...(workerHubSessionId ? { hubSessionId: workerHubSessionId } : {}),
                    ...(workerTitle ? { title: workerTitle } : {}),
                    ...(run.modelMode ? { modelMode: run.modelMode } : {}),
                    ...(run.effortLevel ? { effortLevel: run.effortLevel } : {}),
                    ...(effectivePermissionMode ? { permissionMode: effectivePermissionMode } : {}),
                    ...(run.fastMode === true ? { fastMode: true } : {}),
                    ...(safeResumeClaudeId ? { resumeClaudeSessionId: safeResumeClaudeId } : {}),
                    ...(safeResumeCodexId ? { resumeCodexThreadId: safeResumeCodexId } : {}),
                    ...(safeResumeAgyId ? { resumeAgyConversationId: safeResumeAgyId } : {}),
                    ...(safeParentSessionId ? { parentSessionId: safeParentSessionId } : {}),
                    ...(safeForkedFromMessageId ? { forkedFromMessageId: safeForkedFromMessageId } : {}),
                    ...(isSideChat ? { isSideChat: true } : {}),
                };
                let result: SpawnSessionResult;
                let firstError: unknown = null;
                try {
                    result = await spawn({
                        ...baseSpawnOpts,
                        ...(isAutoReload ? { autoReloadMcp: true, ...(expectedMcpRevision ? { expectedMcpRevision } : {}) } : {}),
                    });
                } catch (err) {
                    firstError = err;
                    result = { type: 'error', errorMessage: err instanceof Error ? err.message : String(err) };
                }
                if ((result.type !== 'success' || result.sessionId !== sessionId) && isAutoReload) {
                    const lkgSnapshot = loadLastKnownGoodMcpSnapshot(sessionId);
                    if (lkgSnapshot) {
                        await writeFile(file, JSON.stringify(run), { mode: 0o600 }).catch(() => {});
                        result = await spawn({
                            ...baseSpawnOpts,
                            useLkgMcpSnapshot: true,
                            ...(expectedMcpRevision ? { expectedMcpRevision } : {}),
                        });
                        firstError = null;
                    }
                }
                if (firstError) throw firstError;
                if (result.type !== 'success' || result.sessionId !== sessionId) throw new Error(result.type === 'error' ? result.errorMessage : '共享会话尚未完成注册');
                activeSharedSessions.set(sessionId, run.accountId);
                activeSharedAccountsBySession.set(sessionId, run.accountId);
                return { type: 'success' as const, sessionId };
            } finally {
                if (reservedInFlight) {
                    inFlightSharedSessions.delete(sessionId);
                    inFlightSharedAccountsBySession.delete(sessionId);
                }
                if (file) {
                    await unlink(file).catch(() => {});
                }
            }
        })();
        pending.set(launchId, work);
        pendingBySession.set(sessionId, work);
        try { return await work; } finally { pending.delete(launchId); pendingBySession.delete(sessionId); }
    };
}
