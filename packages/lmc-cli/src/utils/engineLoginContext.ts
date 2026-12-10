import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { EngineLoginContext, LoginEngine } from 'lmc-wire';
import { parse } from 'smol-toml';

function canonical(path: string): string {
    try { return realpathSync(path); }
    catch {
        const parent = dirname(path);
        return parent === path ? path : join(canonical(parent), basename(path));
    }
}

/** Describe credential scope without reading/exporting credentials. */
export function engineLoginContext(engine: LoginEngine, cwd: string, env: NodeJS.ProcessEnv = process.env, args: string[] = []): EngineLoginContext {
    const homeDir = canonical(resolve(env.HOME || env.USERPROFILE || homedir()));
    const configOverride = engine === 'claude' ? env.CLAUDE_CONFIG_DIR : engine === 'codex' ? env.CODEX_HOME : undefined;
    const configDir = canonical(resolve(
        cwd,
        configOverride || (engine === 'agy'
            ? resolve(homeDir, '.gemini', 'antigravity-cli')
            : resolve(homeDir, engine === 'claude' ? '.claude' : '.codex')),
    ));
    let supported = true;
    if (engine === 'claude') {
        const authKeys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
        supported = !authKeys.some(k => !!env[k] && env[k] !== '0') && !args.some(arg => /^--(?:settings|setting-sources)(?:=|$)/.test(arg));
        // API-key helpers and cloud providers must keep their own login path.
        const managedSettings = process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode/managed-settings.json' : process.platform === 'win32' ? resolve(env.ProgramFiles || 'C:\\Program Files', 'ClaudeCode/managed-settings.json') : '/etc/claude-code/managed-settings.json';
        for (const path of [managedSettings, resolve(configDir, 'settings.json'), resolve(cwd, '.claude/settings.json'), resolve(cwd, '.claude/settings.local.json')]) {
            try {
                const settings = JSON.parse(readFileSync(path, 'utf8'));
                if (settings.apiKeyHelper || authKeys.some(k => !!settings.env?.[k] && settings.env[k] !== '0')) supported = false;
            } catch (error: any) { if (error?.code !== 'ENOENT') supported = false; }
        }
    } else if (engine === 'agy') {
        try {
            const settings = JSON.parse(readFileSync(resolve(configDir, 'settings.json'), 'utf8'));
            if (settings && typeof settings === 'object' && settings.modelProvider === 'gemini') {
                supported = false;
            }
        } catch (error: any) { if (error?.code !== 'ENOENT') supported = false; }
    } else {
        supported = !env.OPENAI_API_KEY && !env.OPENAI_BASE_URL;
        try {
            const config = parse(readFileSync(resolve(configDir, 'config.toml'), 'utf8'));
            const table = (value: unknown): Record<string, unknown> | undefined =>
                value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
            // Inactive profiles/providers do not change the current credential scope.
            // The selected profile overrides root values; custom active auth still fails closed.
            const profile = typeof config.profile === 'string' ? table(table(config.profiles)?.[config.profile]) : undefined;
            if (config.profile !== undefined && !profile) supported = false;
            const effective = { ...config, ...profile };
            const provider = effective.model_provider ?? 'openai';
            const login = effective.forced_login_method;
            const providerConfig = table(table(config.model_providers)?.[String(provider)]);
            const customAuth = (value: Record<string, unknown> | undefined) =>
                ['auth_mode', 'env_key', 'api_key', 'base_url', 'experimental_bearer_token'].some(key => value?.[key] !== undefined);
            if (provider !== 'openai' || (login !== undefined && login !== 'chatgpt') || customAuth(effective) || customAuth(providerConfig)) supported = false;
        } catch (error: any) { if (error?.code !== 'ENOENT') supported = false; }
    }
    // Claude's macOS Keychain identity also depends on the exact override.
    // Setting the default directory explicitly is not equivalent to leaving it unset.
    return { engine, cwd, homeDir, configDir, configOverride, supported, key: createHash('sha256').update(JSON.stringify([engine, homeDir, configDir, configOverride ?? null])).digest('hex') };
}

/**
 * Environment for non-interactive auth status probes (`agy models`, `claude auth status`, `codex login status`).
 * Deliberately omits synthetic `SSH_CONNECTION` because Windows `agy` switches to file-only token storage
 * when `SSH_CONNECTION` is present, skipping Windows Credential Manager and falsely reporting signed-out.
 */
export function engineAuthCheckEnvironment(context: EngineLoginContext): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: context.homeDir,
        ...(process.platform === 'win32' ? { USERPROFILE: context.homeDir } : {}),
    };
    if (context.engine === 'claude' || context.engine === 'codex') {
        const configKey = context.engine === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME';
        if (context.configOverride === undefined) delete env[configKey];
        else env[configKey] = context.configOverride;
    } else if (context.engine === 'agy') {
        delete env.SSH_CONNECTION;
        delete env.SSH_CLIENT;
        delete env.SSH_TTY;
    }
    for (const key of Object.keys(env)) {
        if (/^(?:ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|OPENAI_API_KEY$|OPENAI_BASE_URL$|HAPPY_SESSION|LMC_SESSION)/.test(key)) delete env[key];
    }
    return env;
}

export function engineLoginEnvironment(context: EngineLoginContext): NodeJS.ProcessEnv {
    return {
        ...engineAuthCheckEnvironment(context),
        BROWSER: process.platform === 'win32' ? 'cmd /c exit' : '/usr/bin/true',
        // Official ACP/SSH terminal login hint so `agy acp --login` never pops a local host browser window.
        ...(context.engine === 'agy' ? { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 22' } : {}),
    };
}
