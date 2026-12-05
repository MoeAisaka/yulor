import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Default session concurrency limits (`0` = unlimited for personal/self-hosted use).
 *
 * When sharing a workstation with a team (e.g. a 32 GB shared host), hardware-safe
 * caps (such as 6 per shared member / 12 owner / 30 machine-wide) can be enabled
 * anytime via environment variables, `shared-account-policies.json`, or Settings ->
 * Devices -> Session concurrency limits without restarting the Agent.
 */
export const DEFAULT_MAX_CONCURRENT_SHARED_ACCOUNT = 0;
export const DEFAULT_MAX_CONCURRENT_OWNER = 0;
export const DEFAULT_MAX_CONCURRENT_MACHINE_TOTAL = 0;
export const MAX_CONFIGURABLE_CONCURRENCY_LIMIT = 200;

export type ConcurrencyLimitScope = 'account' | 'owner' | 'machine';

export interface ConcurrencyLimits {
    maxSharedAccount: number;
    maxOwner: number;
    maxMachineTotal: number;
    allowedPermissionModes: Set<string> | null;
}

export interface ParsedConcurrencyLimitError {
    scope: ConcurrencyLimitScope;
    current: number;
    limit: number;
    message: string;
}

const CANONICAL_SHARED_PERMISSION_MODES = new Set([
    'default',
    'acceptEdits',
    'plan',
    'bypassPermissions',
    'yolo',
    'read-only',
    'safe-yolo',
    'auto',
]);

const CONCURRENCY_LIMIT_TAG_RE = /^\[CONCURRENCY_LIMIT:(account|owner|machine):(\d+)\/(\d+)\]\s*([\s\S]+)$/;

function parseLimit(raw: unknown, fallback: number): number {
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
        const parsed = Number(raw);
        if (Number.isInteger(parsed) && parsed >= 0) return parsed;
    }
    return fallback;
}

function parseAllowedModes(raw: unknown): Set<string> | null {
    if (!Array.isArray(raw)) return null;
    const modes = raw
        .filter((v): v is string => typeof v === 'string' && CANONICAL_SHARED_PERMISSION_MODES.has(v.trim()))
        .map((v) => v.trim());
    return modes.length > 0 ? new Set(modes) : null;
}

export function isCanonicalSharedPermissionMode(mode: string): boolean {
    return CANONICAL_SHARED_PERMISSION_MODES.has(mode);
}

/**
 * Read effective concurrency limits for this machine (and optional shared account)
 * from environment variables and `<lmcHomeDir>/shared-account-policies.json`.
 */
export function readConcurrencyLimits(accountId: string | null, lmcHomeDir: string): ConcurrencyLimits {
    let maxSharedAccount = parseLimit(
        process.env.LMC_SHARED_MAX_CONCURRENT_PER_ACCOUNT,
        DEFAULT_MAX_CONCURRENT_SHARED_ACCOUNT,
    );
    let maxOwner = parseLimit(
        process.env.LMC_OWNER_MAX_CONCURRENT,
        DEFAULT_MAX_CONCURRENT_OWNER,
    );
    let maxMachineTotal = parseLimit(
        process.env.LMC_MACHINE_MAX_CONCURRENT_TOTAL ?? process.env.LMC_SHARED_MAX_CONCURRENT_TOTAL,
        DEFAULT_MAX_CONCURRENT_MACHINE_TOTAL,
    );
    let allowedPermissionModes: Set<string> | null = null;

    const policyPath = join(lmcHomeDir, 'shared-account-policies.json');
    if (existsSync(policyPath)) {
        try {
            const parsed = JSON.parse(readFileSync(policyPath, 'utf8'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const defaultPol = (parsed as Record<string, unknown>).defaultPolicy as Record<string, unknown> | undefined;
                if (defaultPol && typeof defaultPol === 'object') {
                    maxSharedAccount = parseLimit(defaultPol.maxConcurrentSessions, maxSharedAccount);
                    maxOwner = parseLimit(defaultPol.maxOwnerSessions, maxOwner);
                    maxMachineTotal = parseLimit(
                        defaultPol.maxTotalSessions ?? defaultPol.maxTotalSharedSessions,
                        maxMachineTotal,
                    );
                    allowedPermissionModes = parseAllowedModes(defaultPol.allowedPermissionModes) ?? allowedPermissionModes;
                }
                if (accountId) {
                    const accounts = (parsed as Record<string, unknown>).accounts as Record<string, unknown> | undefined;
                    const acctPol = accounts && Object.hasOwn(accounts, accountId)
                        ? accounts[accountId] as Record<string, unknown> | undefined
                        : undefined;
                    if (acctPol && typeof acctPol === 'object') {
                        maxSharedAccount = parseLimit(acctPol.maxConcurrentSessions, maxSharedAccount);
                        allowedPermissionModes = parseAllowedModes(acctPol.allowedPermissionModes) ?? allowedPermissionModes;
                    }
                }
            }
        } catch {
            // Keep default/env limits on unreadable policy file.
        }
    }

    return { maxSharedAccount, maxOwner, maxMachineTotal, allowedPermissionModes };
}

export interface ConcurrencyLimitsUpdateInput {
    sharedAccount: number;
    owner: number;
    machineTotal: number;
}

function isValidConfigurableLimit(value: unknown): value is number {
    return typeof value === 'number'
        && Number.isInteger(value)
        && value >= 0
        && value <= MAX_CONFIGURABLE_CONCURRENCY_LIMIT;
}

/**
 * Atomically persist updated machine-level concurrency defaults into
 * `<lmcHomeDir>/shared-account-policies.json` while preserving every existing
 * field (`nmemAutoProvision`, `workspaceRoot`, `isolatedBrowser`, `accounts`,
 * `allowedPermissionModes`, etc.). Takes effect immediately without daemon restart.
 */
export function writeConcurrencyLimits(
    lmcHomeDir: string,
    update: ConcurrencyLimitsUpdateInput,
): { ok: true; limits: { sharedAccount: number; owner: number; machineTotal: number } } | { ok: false; error: string } {
    if (
        !isValidConfigurableLimit(update.sharedAccount)
        || !isValidConfigurableLimit(update.owner)
        || !isValidConfigurableLimit(update.machineTotal)
    ) {
        return {
            ok: false,
            error: `并发上限必须是 0 到 ${MAX_CONFIGURABLE_CONCURRENCY_LIMIT} 之间的整数（0 表示不限）`,
        };
    }

    mkdirSync(lmcHomeDir, { recursive: true, mode: 0o700 });
    const policyPath = join(lmcHomeDir, 'shared-account-policies.json');
    let root: Record<string, unknown> = { schemaVersion: 2 };
    if (existsSync(policyPath)) {
        try {
            const parsed = JSON.parse(readFileSync(policyPath, 'utf8'));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return {
                    ok: false,
                    error: '宿主机 shared-account-policies.json 根节点不是有效对象，为避免覆盖现有配置已取消写入',
                };
            }
            root = { ...(parsed as Record<string, unknown>) };
        } catch {
            return {
                ok: false,
                error: '宿主机 shared-account-policies.json 格式损坏，为避免覆盖现有配置已取消写入',
            };
        }
    }

    const existingDefault = root.defaultPolicy && typeof root.defaultPolicy === 'object' && !Array.isArray(root.defaultPolicy)
        ? { ...(root.defaultPolicy as Record<string, unknown>) }
        : {};
    existingDefault.maxConcurrentSessions = update.sharedAccount;
    existingDefault.maxOwnerSessions = update.owner;
    existingDefault.maxTotalSessions = update.machineTotal;
    delete existingDefault.maxTotalSharedSessions;

    const nextDoc: Record<string, unknown> = {
        schemaVersion: typeof root.schemaVersion === 'number' ? root.schemaVersion : 2,
        ...root,
        defaultPolicy: existingDefault,
    };

    const tmpPath = join(lmcHomeDir, `shared-account-policies.${randomUUID()}.tmp`);
    try {
        writeFileSync(tmpPath, `${JSON.stringify(nextDoc, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        renameSync(tmpPath, policyPath);
    } catch (error) {
        try { unlinkSync(tmpPath); } catch { /* best-effort cleanup */ }
        return {
            ok: false,
            error: `保存并发配置失败：${error instanceof Error ? error.message : String(error)}`,
        };
    }

    return {
        ok: true,
        limits: {
            sharedAccount: update.sharedAccount,
            owner: update.owner,
            machineTotal: update.machineTotal,
        },
    };
}

/**
 * Format a machine-parseable yet user-friendly concurrency block message that
 * guides the user to archive unused sessions to free slots and memory.
 */
export function formatConcurrencyLimitError(
    scope: ConcurrencyLimitScope,
    current: number,
    limit: number,
): string {
    const safeCurrent = Math.max(0, Math.floor(current));
    const safeLimit = Math.max(1, Math.floor(limit));
    const tag = `[CONCURRENCY_LIMIT:${scope}:${safeCurrent}/${safeLimit}]`;
    if (scope === 'account') {
        return `${tag} 当前账号在此设备的活跃会话已达并发上限（${safeCurrent}/${safeLimit}），为避免占用并发名额和宿主机内存，请先归档无用的旧会话后再试。`;
    }
    if (scope === 'owner') {
        return `${tag} 本机主账号的活跃会话已达并发上限（${safeCurrent}/${safeLimit}），为避免占用并发名额和宿主机内存，请先归档无用的旧会话后再试。`;
    }
    return `${tag} 当前设备的活跃会话总数已达并发上限（${safeCurrent}/${safeLimit}），为避免占用宿主机内存，请先归档无用的旧会话后再试。`;
}

export function parseConcurrencyLimitError(raw: unknown): ParsedConcurrencyLimitError | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    const match = trimmed.match(CONCURRENCY_LIMIT_TAG_RE);
    if (!match) return null;
    return {
        scope: match[1] as ConcurrencyLimitScope,
        current: Number(match[2]),
        limit: Number(match[3]),
        message: match[4].trim(),
    };
}
