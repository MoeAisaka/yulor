import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    scrubSharedSandboxEnv,
    shouldEnableSharedLinuxSandbox,
    wrapCommandForSharedLinuxSandbox,
} from '@/daemon/linuxSandbox'
import { buildSharedChildSshPathEnv, resolveExecutableFromCleanPath } from '@/daemon/sharedUserEnv';
import { sanitizeSessionEnvironment } from '@/daemon/sessionEnvironment';
import { runtimeRelease, sdkRequire } from '@/runtime/managedRuntime';
import { logger } from '@/ui/logger';
/**
 * Query wrapper around official @anthropic-ai/claude-agent-sdk
 * Maps internal QueryOptions to official SDK Options
 */

import { query as bundledSdkQuery, type Options, type Query } from '@anthropic-ai/claude-agent-sdk'
import type { QueryOptions, QueryPrompt, SDKMessage } from './types'
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { ensureLocalProxyBypass } from '../utils/proxyBypass'
import { resolveLmcEntrypoint } from './lmcEntrypoint'

export interface PreparedSdkMcpConfig {
    sdkOnlyMcpServers?: Options['mcpServers'];
    tempMcpConfigPath?: string;
    cleanup: () => void;
}

/**
 * Separates external (http/sse/stdio) MCP servers from in-process `type: 'sdk'`
 * servers and serializes external servers into a 0o600 temp file passed via
 * `--mcp-config <path>`, preventing bearer tokens and managed MCP secrets from
 * appearing in child process CLI argv.
 */
export function prepareSdkMcpConfig(
    mcpServers?: QueryOptions['mcpServers'],
    env?: NodeJS.ProcessEnv,
): PreparedSdkMcpConfig {
    if (!mcpServers || Object.keys(mcpServers).length === 0) {
        return { sdkOnlyMcpServers: undefined, tempMcpConfigPath: undefined, cleanup: () => {} };
    }
    const sdkOnly: Record<string, any> = {};
    const external: Record<string, any> = {};
    for (const [name, cfg] of Object.entries(mcpServers)) {
        if (cfg && typeof cfg === 'object' && (cfg as { type?: unknown }).type === 'sdk') {
            sdkOnly[name] = cfg;
        } else {
            external[name] = cfg;
        }
    }
    let tempMcpConfigPath: string | undefined;
    let cleaned = false;
    const cleanup = () => {
        if (cleaned || !tempMcpConfigPath) return;
        cleaned = true;
        process.off('exit', cleanup);
        try { unlinkSync(tempMcpConfigPath); } catch { /* ignore */ }
    };
    if (Object.keys(external).length > 0) {
        // Prefer isolated session TMPDIR when present so Linux bwrap sandboxes (which bind member TMPDIR onto /tmp) can always read --mcp-config.
        const customTmp = env?.TMPDIR?.trim() || process.env.TMPDIR?.trim();
        const baseTmp = customTmp || tmpdir();
        if (customTmp) mkdirSync(baseTmp, { recursive: true, mode: 0o700 });
        tempMcpConfigPath = join(baseTmp, `lmc-claude-sdk-mcp-${process.pid}-${randomUUID()}.json`);
        writeFileSync(tempMcpConfigPath, JSON.stringify({ mcpServers: external }), { mode: 0o600, flag: 'wx' });
        process.once('exit', cleanup);
    }
    return {
        sdkOnlyMcpServers: Object.keys(sdkOnly).length > 0 ? (sdkOnly as Options['mcpServers']) : undefined,
        tempMcpConfigPath,
        cleanup,
    };
}

function attachCleanupToQuery(target: Query, cleanup: () => void): Query {
    const proxy = new Proxy(target, {
        get(obj, prop, receiver) {
            if (prop === Symbol.asyncIterator) {
                return () => proxy;
            }
            if (prop === 'next') {
                return async (...args: unknown[]) => {
                    try {
                        const res = await (obj.next as (...a: unknown[]) => Promise<IteratorResult<any>>)(...args);
                        if (res?.done) cleanup();
                        return res;
                    } catch (err) {
                        cleanup();
                        throw err;
                    }
                };
            }
            if (prop === 'return') {
                return async (...args: unknown[]) => {
                    try {
                        return await (obj.return as (...a: unknown[]) => Promise<IteratorResult<any>>)(...args);
                    } finally {
                        cleanup();
                    }
                };
            }
            if (prop === 'throw') {
                return async (...args: unknown[]) => {
                    try {
                        return await (obj.throw as (...a: unknown[]) => Promise<IteratorResult<any>>)(...args);
                    } finally {
                        cleanup();
                    }
                };
            }
            if (prop === 'close') {
                return (...args: unknown[]) => {
                    try {
                        return typeof (obj as any).close === 'function' ? (obj as any).close(...args) : undefined;
                    } finally {
                        cleanup();
                    }
                };
            }
            const value = Reflect.get(obj, prop, receiver);
            return typeof value === 'function' ? value.bind(obj) : value;
        },
    });
    return proxy;
}

/**
 * Wraps the official SDK query() with our QueryOptions adapter
 */
export function query(params: { prompt: QueryPrompt; options?: QueryOptions }): Query {
    const opts = params.options

    // Build system prompt
    let systemPrompt: Options['systemPrompt'] = undefined
    if (opts?.customSystemPrompt) {
        systemPrompt = opts.customSystemPrompt
    } else if (opts?.appendSystemPrompt) {
        systemPrompt = {
            type: 'preset',
            preset: 'claude_code',
            append: opts.appendSystemPrompt
        }
    }

    // Preserve the SDK's real transport identity. Resume uses an explicit
    // session ID rather than changing attribution to affect native pickers.
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(sanitizeSessionEnvironment(process.env))) {
        if (typeof value === 'string') env[key] = value
    }
    env.CLAUDE_CODE_ENTRYPOINT = resolveLmcEntrypoint(process.env.CLAUDE_CODE_ENTRYPOINT)
    if (opts?.mcpServers && Object.keys(opts.mcpServers).length > 0) {
        ensureLocalProxyBypass(env)
    }

    const preparedMcp = prepareSdkMcpConfig(opts?.mcpServers, env);
    const extraArgs: Record<string, string | null> = {};
    if (opts?.chrome !== undefined) {
        extraArgs[opts.chrome ? 'chrome' : 'no-chrome'] = null;
    }
    if (preparedMcp.tempMcpConfigPath) {
        extraArgs['mcp-config'] = preparedMcp.tempMcpConfigPath;
    }

    // Map QueryOptions -> official Options
    const sdkOptions: Options = {
        cwd: opts?.cwd,
        resume: opts?.resume,
        continue: opts?.continue,
        model: opts?.model,
        fallbackModel: opts?.fallbackModel,
        maxTurns: opts?.maxTurns,
        ...(opts?.includePartialMessages ? { includePartialMessages: true } : {}),
        permissionMode: opts?.permissionMode,
        allowDangerouslySkipPermissions: opts?.allowDangerouslySkipPermissions,
        allowedTools: opts?.allowedTools,
        disallowedTools: opts?.disallowedTools,
        mcpServers: preparedMcp.sdkOnlyMcpServers,
        systemPrompt,
        settings: opts?.settingsPath,
        strictMcpConfig: opts?.strictMcpConfig,
        ...(opts?.settingSources !== undefined ? { settingSources: opts.settingSources } : {}),
        ...(opts?.plugins !== undefined ? { plugins: opts.plugins } : {}),
        ...(opts?.skills !== undefined ? { skills: opts.skills } : {}),
        sessionId: undefined,
        effort: opts?.effort,
        extraArgs: Object.keys(extraArgs).length > 0 ? extraArgs : undefined,
        env,
    }

    // Map abort signal -> AbortController
    if (opts?.abort) {
        const controller = new AbortController()
        opts.abort.addEventListener('abort', () => controller.abort(), { once: true })
        sdkOptions.abortController = controller
    }

    if (shouldEnableSharedLinuxSandbox(env) || Boolean(env.LMC_USER_SSH_BIN_DIR?.trim())) {
        sdkOptions.spawnClaudeCodeProcess = (spawnOpts) => {
            const wrapped = wrapCommandForSharedLinuxSandbox(spawnOpts.command, spawnOpts.args, {
                engine: 'claude',
                cwd: spawnOpts.cwd ?? opts?.cwd,
                env: spawnOpts.env,
            });
            const spawnCommand = !wrapped.sandboxed && spawnOpts.env.LMC_USER_SSH_BIN_DIR
                ? resolveExecutableFromCleanPath(wrapped.command, spawnOpts.env)
                : wrapped.command;
            const spawnEnv = wrapped.sandboxed
                ? scrubSharedSandboxEnv(spawnOpts.env)
                : (spawnOpts.env.LMC_USER_SSH_BIN_DIR ? buildSharedChildSshPathEnv(spawnOpts.env) : spawnOpts.env);
            const child = spawn(spawnCommand, wrapped.args, {
                cwd: spawnOpts.cwd ?? opts?.cwd,
                env: spawnEnv,
                stdio: ['pipe', 'pipe', 'pipe'],
                signal: spawnOpts.signal,
                windowsHide: true,
            });
            // Drain stderr so custom spawnClaudeCodeProcess never blocks on a full 64 KB pipe buffer.
            child.stderr?.on('data', (chunk: Buffer | string) => {
                const text = String(chunk).trim();
                if (text) logger.debug(`[ClaudeSDK:sandbox:stderr] ${text.slice(0, 500)}`);
            });
            return child;
        };
    }

    // Map canCallTool -> canUseTool
    if (opts?.canCallTool) {
        const callback = opts.canCallTool
        sdkOptions.canUseTool = async (toolName, input, options) => {
            return callback(toolName, input, options)
        }
    }

    const sdkQuery: typeof bundledSdkQuery = runtimeRelease('claude') ? sdkRequire()('@anthropic-ai/claude-agent-sdk').query : bundledSdkQuery;
    try {
        const result = sdkQuery({
            prompt: params.prompt as string | AsyncIterable<SDKUserMessage>,
            options: sdkOptions,
        });
        return preparedMcp.tempMcpConfigPath ? attachCleanupToQuery(result, preparedMcp.cleanup) : result;
    } catch (err) {
        preparedMcp.cleanup();
        throw err;
    }
}
