import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { EngineLoginManager } from './engineLoginManager';
import { startNativeEngineLogin } from './nativeEngineLogin';
import {
    isManagedSharedClaudeProfileDir,
    resolveCanonicalHostClaudeConfigDir,
    syncClaudeCredentialsOnce,
} from './claudeCredentialSync';
import { checkEngineAuth } from '@/utils/engineAuth';
import { engineAuthCheckEnvironment, engineLoginContext } from '@/utils/engineLoginContext';
import { findAgyBin } from '@/agy/constants';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { Metadata } from '@/api/types';
import type {
    DeviceEngineAuthStatus,
    DeviceEngineLoginStatusReply,
    EngineLoginContext,
    LoginEngine,
    LoginRecovery,
} from 'lmc-wire';

const ALL_LOGIN_ENGINES: readonly LoginEngine[] = ['agy', 'codex', 'claude'];

function isLoginEngine(value: unknown): value is LoginEngine {
    return value === 'claude' || value === 'codex' || value === 'agy';
}

type Sessions = {
    ids(): string[] | Promise<string[]>;
    metadata(id: string): Promise<Metadata | null>;
    call(id: string, method: string, params: unknown): Promise<any>;
    alive(id: string): Promise<boolean>;
    defaultCwd?: () => string;
    isInstalled?: (engine: LoginEngine) => boolean;
    /** Daemon LMC home dir used to locate managed shared Claude profiles. */
    lmcHomeDir?: string;
    /** Immutable canonical host Claude config dir captured at daemon startup (never mutated env). */
    hostClaudeConfigDir?: string;
    /** Optional platform override for deterministic unit tests. */
    platform?: NodeJS.Platform;
};

export function recoveryProgress(job: LoginRecovery, metadata: Metadata | null, alive = true, now = Date.now()): LoginRecovery {
    if (!metadata) return job;
    if (!alive && now - job.requestedAt > 120_000) return { ...job, state: 'failed' };
    if (metadata.engineAuth?.status === 'required' && metadata.engineAuth.checkedAt >= job.requestedAt) return { ...job, state: 'failed' };
    if ((metadata.sessionConfigUpdatedAt ?? 0) < job.requestedAt) return job;
    if (metadata.sessionConfigState === 'error') return { ...job, state: 'failed' };
    // An RPC acknowledgement or old ready flag is not a restored process.
    if (alive && metadata.sessionConfigState === 'applied' && metadata.hostPid && metadata.hostPid !== job.previousPid && metadata.engineAuth?.status === 'ready' && metadata.engineAuth.checkedAt >= job.requestedAt) return { ...job, state: 'restored' };
    return job;
}

export function registerEngineLogin(machine: ApiMachineClient, sessions: Sessions) {
    const resolveCwd = () => sessions.defaultCwd?.() || homedir();
    const installed = (engine: LoginEngine): boolean => {
        if (sessions.isInstalled) return sessions.isInstalled(engine);
        if (engine === 'agy') return Boolean(findAgyBin());
        return true;
    };
    const platform = sessions.platform ?? process.platform;
    const canonicalHostClaudeDir = sessions.lmcHomeDir
        ? resolveCanonicalHostClaudeConfigDir({
            lmcHomeDir: sessions.lmcHomeDir,
            hostHomeDir: homedir(),
            explicitHostClaudeConfigDir: sessions.hostClaudeConfigDir,
            platform,
        })
        : sessions.hostClaudeConfigDir;
    const isHostClaudeScope = (ctx: EngineLoginContext): boolean => {
        if (ctx.engine !== 'claude') return false;
        if (!canonicalHostClaudeDir) return !ctx.configOverride;
        const a = resolve(ctx.configDir);
        const b = resolve(canonicalHostClaudeDir);
        return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
    };
    const deviceContext = (engine: LoginEngine): EngineLoginContext => {
        let envForContext: NodeJS.ProcessEnv = process.env;
        if (engine === 'claude' && canonicalHostClaudeDir) {
            const defaultHostDir = resolve(homedir(), '.claude');
            const matchesDefault = platform === 'win32'
                ? resolve(canonicalHostClaudeDir).toLowerCase() === defaultHostDir.toLowerCase()
                : resolve(canonicalHostClaudeDir) === defaultHostDir;
            envForContext = { ...process.env };
            if (matchesDefault) delete envForContext.CLAUDE_CONFIG_DIR;
            else envForContext.CLAUDE_CONFIG_DIR = canonicalHostClaudeDir;
        }
        const ctx = engineLoginContext(engine, resolveCwd(), envForContext);
        if (!installed(engine)) return { ...ctx, supported: false };
        return ctx;
    };
    const rawSessionContext = async (id: string, engine: LoginEngine): Promise<EngineLoginContext> => {
        if (!id) return deviceContext(engine);
        const metadata = await sessions.metadata(id);
        if (!metadata) throw new Error('offline');
        if (!metadata.sessionCapabilities?.authenticationRecovery) throw new Error('upgrade');
        return sessions.call(id, 'engine-login-context', {});
    };
    const context = async (id: string, engine: LoginEngine): Promise<EngineLoginContext> => {
        const ctx = await rawSessionContext(id, engine);
        // Single host Claude subscription policy on Windows/Linux: logins initiated from a managed
        // shared-profile session always run against the canonical host Claude dir, then propagate down.
        if (
            id
            && engine === 'claude'
            && platform !== 'darwin'
            && sessions.lmcHomeDir
            && isManagedSharedClaudeProfileDir(ctx.configDir, sessions.lmcHomeDir, platform)
        ) {
            return deviceContext('claude');
        }
        return ctx;
    };
    const manager = new EngineLoginManager({
        context,
        check: ctx => checkEngineAuth(ctx.engine, ctx.cwd, engineAuthCheckEnvironment(ctx) as Record<string, string>, false),
        launch: startNativeEngineLogin,
        onVerified: async (ctx, meta) => {
            if (!meta.freshlyLoggedIn) return;
            if (ctx.engine !== 'claude' || platform === 'darwin') return;
            if (!sessions.lmcHomeDir || !canonicalHostClaudeDir || !isHostClaudeScope(ctx)) return;
            await syncClaudeCredentialsOnce({
                lmcHomeDir: sessions.lmcHomeDir,
                hostHomeDir: ctx.homeDir,
                hostClaudeConfigDir: canonicalHostClaudeDir,
                authoritativeCredsPath: join(ctx.configDir, '.credentials.json'),
                lockTimeoutMs: 3_000,
                platform,
            }).catch(() => {});
        },
        recover: async (ctx, sourceId) => {
            const jobs: LoginRecovery[] = [];
            const candidates = new Set([...(sourceId ? [sourceId] : []), ...await sessions.ids()]);
            const canRecoverManagedClaudeProfiles = ctx.engine === 'claude'
                && platform !== 'darwin'
                && Boolean(sessions.lmcHomeDir)
                && isHostClaudeScope(ctx);
            for (const id of candidates) {
                const metadata = await sessions.metadata(id);
                if (!metadata || metadata.flavor !== ctx.engine) continue;
                if (id !== sourceId && metadata.engineAuth?.status !== 'required' && metadata.engineAuth?.status !== 'unknown' && metadata.sessionConfigErrorKind !== 'auth') continue;
                const job: LoginRecovery = { sessionId: id, state: 'waiting', requestedAt: Date.now(), previousPid: metadata.hostPid };
                if (!metadata.sessionCapabilities?.authenticationRecovery) {
                    jobs.push({ ...job, state: 'upgrade' });
                    continue;
                }
                try {
                    const candidate = await rawSessionContext(id, ctx.engine);
                    const exactKeyMatch = candidate.supported && candidate.key === ctx.key;
                    const managedSharedMatch = !exactKeyMatch
                        && canRecoverManagedClaudeProfiles
                        && candidate.supported
                        && isManagedSharedClaudeProfileDir(candidate.configDir, sessions.lmcHomeDir!, platform)
                        && (id === sourceId || metadata.engineAuth?.status === 'required' || metadata.sessionConfigErrorKind === 'auth');
                    if (!exactKeyMatch && !managedSharedMatch) {
                        if (id === sourceId) jobs.push({ ...job, state: 'failed' });
                        continue;
                    }
                    // All engines' configure-session handlers wait for their real safe
                    // boundary. Do not stop/resend/reset the session here.
                    await sessions.call(id, 'configure-session', { refreshCli: true });
                    jobs.push(job);
                } catch { jobs.push({ ...job, state: 'failed' }); }
            }
            return jobs;
        },
        inspect: async job => recoveryProgress(job, await sessions.metadata(job.sessionId), await sessions.alive(job.sessionId)),
    });
    machine.registerDeviceHandler('engine-login', async (params: unknown) => {
        const p = params as Record<string, unknown> | null;
        if (!p) return { flow: null, error: 'unsupported' };
        if (p.action === 'device-status') {
            const results = await Promise.all(ALL_LOGIN_ENGINES.map(async (engine) => {
                if (!installed(engine)) {
                    return [engine, 'uninstalled' as DeviceEngineAuthStatus, false] as const;
                }
                const ctx = deviceContext(engine);
                const status: DeviceEngineAuthStatus = await checkEngineAuth(
                    engine,
                    ctx.cwd,
                    engineAuthCheckEnvironment(ctx) as Record<string, string>,
                    false,
                ).catch(() => 'unknown' as const);
                return [engine, status, ctx.supported] as const;
            }));
            const statuses = {} as Record<LoginEngine, DeviceEngineAuthStatus>;
            const flows = {} as Record<LoginEngine, ReturnType<typeof manager.status>['flow']>;
            const supported = {} as Record<LoginEngine, boolean>;
            for (const [engine, status, isSupported] of results) {
                statuses[engine] = status;
                flows[engine] = manager.status(engine).flow;
                supported[engine] = isSupported;
            }
            return { statuses, flows, supported } satisfies DeviceEngineLoginStatusReply;
        }
        if (!isLoginEngine(p.engine)) return { flow: null, error: 'unsupported' };
        if (p.action === 'status') return manager.status(p.engine);
        const hasSessionId = typeof p.sessionId === 'string' && p.sessionId.length > 0 && p.sessionId.length < 256;
        const isDeviceAction = p.sessionId === undefined || p.sessionId === '';
        if (hasSessionId || isDeviceAction) {
            let sourceId = hasSessionId ? (p.sessionId as string) : '';
            if (sourceId && !(await sessions.alive(sourceId))) {
                const metadata = await sessions.metadata(sourceId);
                if (metadata && !metadata.sessionCapabilities?.authenticationRecovery) {
                    return { flow: null, error: 'upgrade' };
                }
                // An archived/exited session has no live process to answer `engine-login-context`
                // or `configure-session`; fall back to device-level auth check/login and recover
                // any remaining live sessions in the same credential scope.
                sourceId = '';
            }
            if (p.action === 'start') return manager.start(p.engine, sourceId);
            if (p.action === 'check') return manager.recheck(p.engine, sourceId);
            if (p.action === 'auto' && hasSessionId) return manager.autoCheck(p.engine, sourceId);
        }
        if (p.action === 'submit' && typeof p.id === 'string') return manager.submit(p.engine, p.id, p.code);
        if (p.action === 'cancel' && typeof p.id === 'string') return manager.cancel(p.engine, p.id);
        return { flow: null, error: 'unsupported' };
    });
    return () => manager.dispose();
}
