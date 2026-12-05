import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

export interface CustomCliEnginePreset {
    id: string;
    name: string;
    command: string;
    args: string[];
    description: string;
    docsUrl: string;
}

export interface CustomCliEngineStored {
    id: string;
    name: string;
    command: string;
    args: string[];
    env?: Record<string, string>;
    description?: string;
    enabled: boolean;
    updatedAt: number;
}

export interface CustomCliEnginePublic {
    id: string;
    name: string;
    command: string;
    args: string[];
    envKeys: string[];
    description?: string;
    enabled: boolean;
    installed: boolean;
    resolvedPath?: string;
    updatedAt: number;
}

interface CustomCliEnginesFile {
    version: 1;
    engines: CustomCliEngineStored[];
}

export const BUILTIN_CUSTOM_CLI_PRESETS: readonly CustomCliEnginePreset[] = [
    {
        id: 'qwen-code',
        name: 'Qwen Code',
        command: 'qwen',
        args: [],
        description: 'Alibaba Qwen Code terminal coding agent',
        docsUrl: 'https://github.com/QwenLM/qwen-code',
    },
    {
        id: 'kimi-cli',
        name: 'Kimi CLI',
        command: 'kimi',
        args: [],
        description: 'Moonshot Kimi terminal coding agent',
        docsUrl: 'https://github.com/MoonshotAI/kimi-cli',
    },
    {
        id: 'opencode',
        name: 'OpenCode',
        command: 'opencode',
        args: [],
        description: 'Open-source provider-agnostic terminal coding agent',
        docsUrl: 'https://opencode.ai',
    },
    {
        id: 'gemini-cli',
        name: 'Gemini CLI',
        command: 'gemini',
        args: [],
        description: 'Google Gemini CLI agent',
        docsUrl: 'https://github.com/google-gemini/gemini-cli',
    },
    {
        id: 'aider',
        name: 'Aider',
        command: 'aider',
        args: [],
        description: 'AI pair programming directly in Git repositories',
        docsUrl: 'https://aider.chat',
    },
] as const;

const ENGINE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/;
const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
const UNSAFE_SHELL_RE = /[;&|`$()\r\n\0<>]/;
const MAX_CUSTOM_ENGINES = 24;

export function validateCustomCliEngineInput(input: {
    id?: string;
    name?: string;
    command?: string;
    args?: unknown;
    env?: unknown;
    description?: string;
    enabled?: boolean;
}): { ok: true; value: Omit<CustomCliEngineStored, 'updatedAt'> } | { ok: false; error: string } {
    const id = String(input.id ?? '').trim().toLowerCase();
    if (!ENGINE_ID_RE.test(id)) {
        return { ok: false, error: 'Engine ID must be 2–48 lowercase letters, digits, dots, hyphens, or underscores.' };
    }
    const name = String(input.name ?? '').trim();
    if (!name || name.length > 64) {
        return { ok: false, error: 'Engine name is required (max 64 chars).' };
    }
    const command = String(input.command ?? '').trim();
    if (!command || command.length > 180 || UNSAFE_SHELL_RE.test(command) || /\s/.test(command)) {
        return { ok: false, error: 'Command must be a single binary name or path without spaces or shell metacharacters.' };
    }

    const args: string[] = [];
    if (Array.isArray(input.args)) {
        if (input.args.length > 24) {
            return { ok: false, error: 'Too many command arguments (max 24).' };
        }
        for (const rawArg of input.args) {
            const arg = String(rawArg ?? '').trim();
            if (!arg) continue;
            if (arg.length > 160 || UNSAFE_SHELL_RE.test(arg)) {
                return { ok: false, error: `Invalid argument "${arg.slice(0, 40)}": contains disallowed shell characters.` };
            }
            args.push(arg);
        }
    }

    let env: Record<string, string> | undefined;
    if (input.env && typeof input.env === 'object' && !Array.isArray(input.env)) {
        const entries = Object.entries(input.env as Record<string, unknown>);
        if (entries.length > 32) {
            return { ok: false, error: 'Too many environment variables (max 32).' };
        }
        const cleaned: Record<string, string> = {};
        for (const [rawKey, rawVal] of entries) {
            const key = rawKey.trim();
            if (!ENV_KEY_RE.test(key)) {
                return { ok: false, error: `Invalid environment variable name "${key}".` };
            }
            const val = String(rawVal ?? '');
            if (val.length > 2048 || val.includes('\0')) {
                return { ok: false, error: `Invalid value for environment variable "${key}".` };
            }
            cleaned[key] = val;
        }
        if (Object.keys(cleaned).length > 0) env = cleaned;
    }

    const description = typeof input.description === 'string' && input.description.trim()
        ? input.description.trim().slice(0, 200)
        : undefined;

    return {
        ok: true,
        value: {
            id,
            name,
            command,
            args,
            ...(env ? { env } : {}),
            ...(description ? { description } : {}),
            enabled: input.enabled !== false,
        },
    };
}

export function resolveBinaryOnPath(command: string): string | null {
    if (!command || UNSAFE_SHELL_RE.test(command) || /\s/.test(command)) return null;
    if (command.includes('/') || command.includes('\\')) {
        return existsSync(command) ? command : null;
    }
    try {
        const checker = process.platform === 'win32' ? 'where' : 'which';
        const out = execFileSync(checker, [command], {
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 2500,
            windowsHide: true,
        }).toString('utf8').trim();
        const firstLine = out.split(/\r?\n/)[0]?.trim();
        return firstLine || null;
    } catch {
        return null;
    }
}

export function customEnginesStorePath(lmcHomeDir: string): string {
    return join(lmcHomeDir, 'custom-engines.json');
}

export function loadCustomCliEngines(lmcHomeDir: string): CustomCliEngineStored[] {
    const filePath = customEnginesStorePath(lmcHomeDir);
    if (!existsSync(filePath)) return [];
    try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<CustomCliEnginesFile>;
        return Array.isArray(parsed.engines) ? parsed.engines : [];
    } catch {
        return [];
    }
}

function saveCustomCliEngines(lmcHomeDir: string, engines: CustomCliEngineStored[]): void {
    const filePath = customEnginesStorePath(lmcHomeDir);
    mkdirSync(dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmpPath, JSON.stringify({ version: 1, engines }, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
}

export function listCustomCliEnginesWithProbe(
    lmcHomeDir: string,
    probeFn: (cmd: string) => string | null = resolveBinaryOnPath,
): {
    engines: CustomCliEnginePublic[];
    presets: Array<CustomCliEnginePreset & { installed: boolean; resolvedPath?: string }>;
} {
    const stored = loadCustomCliEngines(lmcHomeDir);
    const engines: CustomCliEnginePublic[] = stored.map((item) => {
        const resolved = probeFn(item.command);
        return {
            id: item.id,
            name: item.name,
            command: item.command,
            args: item.args,
            envKeys: Object.keys(item.env ?? {}),
            ...(item.description ? { description: item.description } : {}),
            enabled: item.enabled,
            installed: Boolean(resolved),
            ...(resolved ? { resolvedPath: resolved } : {}),
            updatedAt: item.updatedAt,
        };
    });
    const presets = BUILTIN_CUSTOM_CLI_PRESETS.map((preset) => {
        const resolved = probeFn(preset.command);
        return {
            ...preset,
            installed: Boolean(resolved),
            ...(resolved ? { resolvedPath: resolved } : {}),
        };
    });
    return { engines, presets };
}

export function upsertCustomCliEngine(
    lmcHomeDir: string,
    input: Parameters<typeof validateCustomCliEngineInput>[0],
    probeFn: (cmd: string) => string | null = resolveBinaryOnPath,
): { ok: true; engine: CustomCliEnginePublic } | { ok: false; error: string } {
    const validated = validateCustomCliEngineInput(input);
    if (!validated.ok) return validated;

    const current = loadCustomCliEngines(lmcHomeDir);
    const existingIdx = current.findIndex((e) => e.id === validated.value.id);
    if (existingIdx < 0 && current.length >= MAX_CUSTOM_ENGINES) {
        return { ok: false, error: `Maximum of ${MAX_CUSTOM_ENGINES} custom CLI engines reached.` };
    }

    const record: CustomCliEngineStored = {
        ...validated.value,
        // Preserve existing env secrets if caller omits env on update
        ...(validated.value.env === undefined && existingIdx >= 0 && current[existingIdx].env
            ? { env: current[existingIdx].env }
            : {}),
        updatedAt: Date.now(),
    };

    if (existingIdx >= 0) current[existingIdx] = record;
    else current.push(record);

    saveCustomCliEngines(lmcHomeDir, current);
    const resolved = probeFn(record.command);
    return {
        ok: true,
        engine: {
            id: record.id,
            name: record.name,
            command: record.command,
            args: record.args,
            envKeys: Object.keys(record.env ?? {}),
            ...(record.description ? { description: record.description } : {}),
            enabled: record.enabled,
            installed: Boolean(resolved),
            ...(resolved ? { resolvedPath: resolved } : {}),
            updatedAt: record.updatedAt,
        },
    };
}

export function deleteCustomCliEngine(lmcHomeDir: string, engineId: string): { ok: boolean; error?: string } {
    const cleaned = engineId.trim().toLowerCase();
    const current = loadCustomCliEngines(lmcHomeDir);
    const next = current.filter((e) => e.id !== cleaned);
    if (next.length === current.length) {
        return { ok: false, error: `Custom engine "${cleaned}" not found.` };
    }
    saveCustomCliEngines(lmcHomeDir, next);
    return { ok: true };
}

export function buildSafeShellLaunchCommand(engine: Pick<CustomCliEngineStored, 'command' | 'args'>): string {
    const quote = (token: string) => {
        if (/^[A-Za-z0-9_./:@=-]+$/.test(token)) return token;
        return `'${token.replace(/'/g, "'\\''")}'`;
    };
    return [engine.command, ...engine.args].map(quote).join(' ');
}
