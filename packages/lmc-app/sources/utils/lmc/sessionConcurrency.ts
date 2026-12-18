import type { MachineMetadata, Session } from '@/sync/storageTypes';
import { isSessionArchived } from '@/sync/sessionArchive';

/**
 * Default session concurrency limits matching the daemon (`0` = unlimited).
 * Team/shared hosts can still configure explicit caps per device at runtime.
 */
export const DEFAULT_SHARED_ACCOUNT_CONCURRENCY_LIMIT = 0;
export const DEFAULT_OWNER_CONCURRENCY_LIMIT = 0;
export const DEFAULT_MACHINE_TOTAL_CONCURRENCY_LIMIT = 0;

export type ConcurrencyLimitScope = 'account' | 'owner' | 'machine';

export interface ParsedConcurrencyLimitError {
    scope: ConcurrencyLimitScope;
    current?: number;
    limit?: number;
    message: string;
}

export interface SharedMachineConcurrencyInput {
    concurrencyLimits?: {
        accountLimit: number;
        /** Whole-machine cap; only administrators receive it. */
        machineTotalLimit?: number;
    };
}

export interface MachineConcurrencyStatus {
    activeCount: number;
    limit: number;
    machineTotalLimit: number;
    atLimit: boolean;
    archivableSessions: Session[];
}

const CONCURRENCY_TAG_RE = /^\[CONCURRENCY_LIMIT:(account|owner|machine):(\d+)\/(\d+)\]\s*([\s\S]+)$/;
const COUNT_PAIR_RE = /[（(](\d+)\s*\/\s*(\d+)[）)]/;
const MAX_SINGLE_RE = /最多\s*(\d+)\s*个/;

export interface StructuredConcurrencyDetails {
    scope?: ConcurrencyLimitScope;
    current?: number;
    limit?: number;
}

/**
 * Detect whether a daemon RPC error or server HTTP error represents a session
 * concurrency limit block, stripping any internal wire prefix tag.
 */
export function parseConcurrencyLimitError(
    errorMessage?: string | null,
    code?: string | null,
    rawErrorMessage?: string | null,
    structured?: StructuredConcurrencyDetails | null,
): ParsedConcurrencyLimitError | null {
    const primary = typeof errorMessage === 'string' ? errorMessage.trim() : '';
    const raw = typeof rawErrorMessage === 'string' && rawErrorMessage.trim()
        ? rawErrorMessage.trim()
        : primary;
    if (
        structured
        && (structured.scope === 'account' || structured.scope === 'owner' || structured.scope === 'machine')
    ) {
        return {
            scope: structured.scope,
            ...(typeof structured.current === 'number' ? { current: structured.current } : {}),
            ...(typeof structured.limit === 'number' ? { limit: structured.limit } : {}),
            message: primary || raw,
        };
    }
    const tagged = raw.match(CONCURRENCY_TAG_RE) ?? primary.match(CONCURRENCY_TAG_RE);
    if (tagged) {
        return {
            scope: tagged[1] as ConcurrencyLimitScope,
            current: Number(tagged[2]),
            limit: Number(tagged[3]),
            message: primary && primary !== raw ? primary : tagged[4].trim(),
        };
    }

    const looksLikeConcurrency =
        code === 'concurrency_limit'
        || raw.includes('已达并发上限')
        || raw.includes('已達併發上限')
        || raw.includes('同时运行的共享会话已达上限')
        || raw.includes('共享会话总数已达上限')
        || raw.includes('concurrency_limit')
        || raw.toLowerCase().includes('concurrency limit');

    if (!looksLikeConcurrency) return null;

    const scope: ConcurrencyLimitScope =
        raw.includes('总数已达') || raw.includes('设备的活跃会话总数') || raw.toLowerCase().includes('total active sessions')
            ? 'machine'
            : raw.includes('主账号')
                ? 'owner'
                : 'account';

    const pair = raw.match(COUNT_PAIR_RE);
    if (pair) {
        return {
            scope,
            current: Number(pair[1]),
            limit: Number(pair[2]),
            message: primary || raw,
        };
    }
    const single = raw.match(MAX_SINGLE_RE);
    if (single) {
        const limit = Number(single[1]);
        return {
            scope,
            current: limit,
            limit,
            message: primary || raw,
        };
    }
    return { scope, message: primary || raw };
}

/**
 * Evaluate the current user's live active sessions on a machine against the
 * configured concurrency cap, returning archivable sessions sorted idle-first
 * and oldest-active first so the user can free slots with one click.
 */
export function evaluateMachineConcurrency(input: {
    machineId: string | null | undefined;
    sessions: readonly Session[];
    isSharedMachine: boolean;
    machineMetadata?: MachineMetadata | null;
    sharedMachine?: SharedMachineConcurrencyInput | null;
}): MachineConcurrencyStatus {
    const advertisedOwner = input.machineMetadata?.concurrencyLimits?.owner;
    const advertisedShared = input.sharedMachine?.concurrencyLimits?.accountLimit
        ?? input.machineMetadata?.concurrencyLimits?.sharedAccount;
    const advertisedTotal = input.sharedMachine?.concurrencyLimits?.machineTotalLimit
        ?? input.machineMetadata?.concurrencyLimits?.machineTotal;

    const limit = input.isSharedMachine
        ? (typeof advertisedShared === 'number' && advertisedShared >= 0
            ? advertisedShared
            : DEFAULT_SHARED_ACCOUNT_CONCURRENCY_LIMIT)
        : (typeof advertisedOwner === 'number' && advertisedOwner >= 0
            ? advertisedOwner
            : DEFAULT_OWNER_CONCURRENCY_LIMIT);
    const machineTotalLimit = typeof advertisedTotal === 'number' && advertisedTotal >= 0
        ? advertisedTotal
        : DEFAULT_MACHINE_TOTAL_CONCURRENCY_LIMIT;

    if (!input.machineId) {
        return {
            activeCount: 0,
            limit,
            machineTotalLimit,
            atLimit: false,
            archivableSessions: [],
        };
    }

    const ownActiveOnMachine = input.sessions.filter((session) =>
        session.active
        && !session.shared
        && !session.metadata?.isSideChat
        && !isSessionArchived(session)
        && session.metadata?.machineId === input.machineId,
    );

    // Sort idle sessions before currently-thinking sessions, and oldest-updated first.
    const archivableSessions = [...ownActiveOnMachine].sort((a, b) => {
        const aBusy = a.thinking ? 1 : 0;
        const bBusy = b.thinking ? 1 : 0;
        if (aBusy !== bBusy) return aBusy - bBusy;
        return (a.updatedAt ?? 0) - (b.updatedAt ?? 0);
    });

    const activeCount = ownActiveOnMachine.length;
    return {
        activeCount,
        limit,
        machineTotalLimit,
        atLimit: limit > 0 && activeCount >= limit,
        archivableSessions,
    };
}
