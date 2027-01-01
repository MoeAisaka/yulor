import os from 'node:os';
import type { CliAccountsMetadata, DiscoveredModel, EngineModelCatalog, ModelCatalogs } from 'lmc-wire';
import { configuration } from '@/configuration';
import { applyDisabledCliProviders, readCliAccountSlots, readDisabledCliProviders } from './accountQuota';
import { detectCLIAvailability, type CLIAvailability } from '@/utils/detectCLI';
import { readModelCatalogs } from '@/runtime/modelCatalogCache';
import { readPoeSettings } from '@/runtime/poe';
import {
    createHttpKvClient,
    MACHINE_CAPABILITIES_KV_KEY,
    type KvClient,
} from '@/modules/yulor/routines';
import { logger } from '@/ui/logger';

export const MACHINE_CAPABILITIES_MAX_AGE_MS = 48 * 3_600_000;
const DEFAULT_INITIAL_DELAY_MS = 5_000;
const DEFAULT_PUBLISH_INTERVAL_MS = 15 * 60_000;
const DEFAULT_CHANGE_DEBOUNCE_MS = 5_000;

export interface MachineConcurrencySnapshot {
    activeTotal: number;
    activeOwner: number;
    activeShared: number;
    maxOwner: number;
    maxSharedAccount: number;
    maxMachineTotal: number;
    ownerRemaining: number | null;
    machineRemaining: number | null;
    unlimited: boolean;
}

export interface CompactCatalogModel {
    id: string;
    name: string;
    efforts?: string[];
    defaultEffort?: string;
    isDefault?: boolean;
    supportsFastMode?: boolean;
}

export interface CompactEngineModelCatalog {
    source?: 'native' | 'poe';
    stale?: boolean;
    runtimeVersion: string;
    capturedAt: number;
    models: CompactCatalogModel[];
}

export interface CompactModelCatalogs {
    claude?: CompactEngineModelCatalog;
    codex?: CompactEngineModelCatalog;
    agy?: CompactEngineModelCatalog;
}

export interface CompactCliAvailability {
    claude: boolean;
    codex: boolean;
    agy: boolean;
    gemini?: boolean;
    openclaw?: boolean;
    detectedAt?: number;
}

export interface MachineCapabilityEntry {
    machineId: string;
    hostname: string;
    platform: string;
    agentVersion: string;
    cliAvailability: CompactCliAvailability;
    cliAccounts?: CliAccountsMetadata;
    claudeProvider: 'poe' | 'native';
    modelCatalogs: CompactModelCatalogs;
    concurrency?: MachineConcurrencySnapshot;
    updatedAt: number;
}

export interface MachineCapabilitiesKvEnvelope {
    version: 1;
    updatedAt: number;
    machines: Record<string, MachineCapabilityEntry>;
}

const CAPABILITY_ENGINES = ['claude', 'codex', 'agy'] as const;

function sanitizeShortString(value: unknown, maxLen: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    const cleaned = value.replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ').trim();
    return cleaned.length > 0 ? cleaned.slice(0, maxLen) : undefined;
}

function sanitizeCliAccountSlot(raw: unknown): { poolId?: string; label?: string; egress?: string; concurrencyLimit?: number } | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    const poolId = typeof obj.poolId === 'string' && /^[a-zA-Z0-9._-]{1,48}$/.test(obj.poolId.trim())
        ? obj.poolId.trim()
        : undefined;
    const label = sanitizeShortString(obj.label, 40);
    const egress = sanitizeShortString(obj.egress, 40);
    const concurrencyLimit = typeof obj.concurrencyLimit === 'number' && Number.isInteger(obj.concurrencyLimit)
        && obj.concurrencyLimit >= 1 && obj.concurrencyLimit <= 99 ? obj.concurrencyLimit : undefined;
    if (!poolId && !label && !egress && concurrencyLimit === undefined) return undefined;
    return {
        ...(poolId ? { poolId } : {}),
        ...(label ? { label } : {}),
        ...(egress ? { egress } : {}),
        ...(concurrencyLimit !== undefined ? { concurrencyLimit } : {}),
    };
}

function sanitizeCliAccounts(raw: unknown): CliAccountsMetadata | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    const out: CliAccountsMetadata = {};
    for (const engine of CAPABILITY_ENGINES) {
        const slot = sanitizeCliAccountSlot(obj[engine]);
        if (slot) out[engine] = slot;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

function compactModel(model: DiscoveredModel | Record<string, unknown>): CompactCatalogModel | null {
    if (!model || typeof model !== 'object') return null;
    const m = model as Record<string, unknown>;
    const id = sanitizeShortString(m.id, 256);
    if (!id) return null;
    const name = sanitizeShortString(m.name, 256) ?? id;
    const efforts = Array.isArray(m.efforts)
        ? m.efforts
            .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
            .map((e) => e.trim().slice(0, 64))
            .slice(0, 32)
        : undefined;
    const defaultEffort = sanitizeShortString(m.defaultEffort, 64);
    const isDefault = typeof m.isDefault === 'boolean' ? m.isDefault : undefined;
    const supportsFastMode = typeof m.supportsFastMode === 'boolean' ? m.supportsFastMode : undefined;
    return {
        id,
        name,
        ...(efforts !== undefined ? { efforts } : {}),
        ...(defaultEffort !== undefined ? { defaultEffort } : {}),
        ...(isDefault !== undefined ? { isDefault } : {}),
        ...(supportsFastMode !== undefined ? { supportsFastMode } : {}),
    };
}

function compactEngineCatalog(raw: EngineModelCatalog | Record<string, unknown> | undefined): CompactEngineModelCatalog | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const cat = raw as Record<string, unknown>;
    if (!Array.isArray(cat.models)) return undefined;
    const models = cat.models
        .map((m) => compactModel(m as Record<string, unknown>))
        .filter((m): m is CompactCatalogModel => m !== null)
        .slice(0, 256);
    const source = cat.source === 'poe' || cat.source === 'native' ? cat.source : undefined;
    const stale = typeof cat.stale === 'boolean' ? cat.stale : undefined;
    const runtimeVersion = sanitizeShortString(cat.runtimeVersion, 128) ?? '';
    const capturedAt = typeof cat.capturedAt === 'number' && Number.isFinite(cat.capturedAt) ? cat.capturedAt : 0;
    return {
        ...(source ? { source } : {}),
        ...(stale !== undefined ? { stale } : {}),
        runtimeVersion,
        capturedAt,
        models,
    };
}

export function compactModelCatalogs(catalogs: ModelCatalogs | CompactModelCatalogs | null | undefined): CompactModelCatalogs {
    if (!catalogs || typeof catalogs !== 'object') return {};
    const out: CompactModelCatalogs = {};
    for (const engine of CAPABILITY_ENGINES) {
        const compact = compactEngineCatalog((catalogs as Record<string, unknown>)[engine] as Record<string, unknown> | undefined);
        if (compact) out[engine] = compact;
    }
    return out;
}

function compactCliAvailability(raw: CLIAvailability | Record<string, unknown> | undefined): CompactCliAvailability {
    const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return {
        claude: Boolean(obj.claude),
        codex: Boolean(obj.codex),
        agy: Boolean(obj.agy),
        ...(typeof obj.gemini === 'boolean' ? { gemini: obj.gemini } : {}),
        ...(typeof obj.openclaw === 'boolean' ? { openclaw: obj.openclaw } : {}),
        ...(typeof obj.detectedAt === 'number' && Number.isFinite(obj.detectedAt) ? { detectedAt: obj.detectedAt } : {}),
    };
}

function clampNonNegativeInt(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    return Math.floor(value);
}

export function computeMachineConcurrencySnapshot(
    counts: { activeOwner: number; activeShared: number },
    limits: { maxOwner: number; maxSharedAccount: number; maxMachineTotal: number },
): MachineConcurrencySnapshot {
    const activeOwner = clampNonNegativeInt(counts.activeOwner) ?? 0;
    const activeShared = clampNonNegativeInt(counts.activeShared) ?? 0;
    const activeTotal = activeOwner + activeShared;
    const maxOwner = clampNonNegativeInt(limits.maxOwner) ?? 0;
    const maxSharedAccount = clampNonNegativeInt(limits.maxSharedAccount) ?? 0;
    const maxMachineTotal = clampNonNegativeInt(limits.maxMachineTotal) ?? 0;
    return {
        activeTotal,
        activeOwner,
        activeShared,
        maxOwner,
        maxSharedAccount,
        maxMachineTotal,
        ownerRemaining: maxOwner === 0 ? null : Math.max(0, maxOwner - activeOwner),
        machineRemaining: maxMachineTotal === 0 ? null : Math.max(0, maxMachineTotal - activeTotal),
        unlimited: maxOwner === 0 && maxMachineTotal === 0,
    };
}

export function buildMachineConcurrencySnapshot(input: {
    activeTotal: number;
    activeOwner: number;
    activeShared: number;
    maxOwner: number;
    maxSharedAccount: number;
    maxMachineTotal: number;
}): MachineConcurrencySnapshot {
    const base = computeMachineConcurrencySnapshot(
        { activeOwner: input.activeOwner, activeShared: input.activeShared },
        {
            maxOwner: input.maxOwner,
            maxSharedAccount: input.maxSharedAccount,
            maxMachineTotal: input.maxMachineTotal,
        },
    );
    const activeTotal = clampNonNegativeInt(input.activeTotal) ?? base.activeTotal;
    return {
        ...base,
        activeTotal,
        machineRemaining: base.maxMachineTotal === 0 ? null : Math.max(0, base.maxMachineTotal - activeTotal),
    };
}

export function sanitizeMachineConcurrencySnapshot(raw: unknown): MachineConcurrencySnapshot | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    const activeTotal = clampNonNegativeInt(obj.activeTotal);
    const activeOwner = clampNonNegativeInt(obj.activeOwner);
    const activeShared = clampNonNegativeInt(obj.activeShared);
    const maxOwner = clampNonNegativeInt(obj.maxOwner);
    const maxSharedAccount = clampNonNegativeInt(obj.maxSharedAccount);
    const maxMachineTotal = clampNonNegativeInt(obj.maxMachineTotal);
    if (
        activeTotal === null
        || activeOwner === null
        || activeShared === null
        || maxOwner === null
        || maxSharedAccount === null
        || maxMachineTotal === null
    ) {
        return undefined;
    }
    return buildMachineConcurrencySnapshot({
        activeTotal,
        activeOwner,
        activeShared,
        maxOwner,
        maxSharedAccount,
        maxMachineTotal,
    });
}

/**
 * Strictly sanitize a capability entry so only whitelisted non-secret fields
 * can ever enter KV or MCP responses.
 */
export function sanitizeMachineCapabilityEntry(
    raw: unknown,
    fallbackMachineId?: string,
): MachineCapabilityEntry | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const machineId = sanitizeShortString(obj.machineId ?? fallbackMachineId, 128);
    const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : null;
    if (!machineId || updatedAt === null) return null;
    const hostname = sanitizeShortString(obj.hostname, 128) ?? machineId;
    const platform = sanitizeShortString(obj.platform, 64) ?? 'unknown';
    const agentVersion = sanitizeShortString(obj.agentVersion, 64) ?? '';
    const cliAccounts = sanitizeCliAccounts(obj.cliAccounts);
    const claudeProvider: 'poe' | 'native' = obj.claudeProvider === 'poe' ? 'poe' : 'native';
    const concurrency = sanitizeMachineConcurrencySnapshot(obj.concurrency);
    return {
        machineId,
        hostname,
        platform,
        agentVersion,
        cliAvailability: compactCliAvailability(obj.cliAvailability as Record<string, unknown> | undefined),
        ...(cliAccounts ? { cliAccounts } : {}),
        claudeProvider,
        modelCatalogs: compactModelCatalogs(obj.modelCatalogs as CompactModelCatalogs | undefined),
        ...(concurrency ? { concurrency } : {}),
        updatedAt,
    };
}

export function parseMachineCapabilitiesEnvelope(
    raw: string | null | undefined,
    now = Date.now(),
    maxAgeMs = MACHINE_CAPABILITIES_MAX_AGE_MS,
): Record<string, MachineCapabilityEntry> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || !parsed.machines || typeof parsed.machines !== 'object') {
            return {};
        }
        const machines: Record<string, MachineCapabilityEntry> = {};
        for (const [mId, rawEntry] of Object.entries(parsed.machines as Record<string, unknown>)) {
            const entry = sanitizeMachineCapabilityEntry(rawEntry, mId);
            if (!entry) continue;
            if (now - entry.updatedAt > maxAgeMs) continue;
            machines[entry.machineId] = entry;
        }
        return machines;
    } catch {
        return {};
    }
}

export function detectLocalClaudeProvider(readPoe = readPoeSettings): 'poe' | 'native' {
    try {
        return readPoe()?.enabled ? 'poe' : 'native';
    } catch {
        return 'native';
    }
}

export interface BuildLocalCapabilityOptions {
    machineId: string;
    catalogs?: ModelCatalogs;
    concurrency?: MachineConcurrencySnapshot;
    getConcurrency?: () => MachineConcurrencySnapshot | undefined;
    includeAccountSlots?: boolean;
    now?: () => number;
    detectCli?: () => CLIAvailability;
    readDisabledProviders?: () => ReadonlySet<string>;
    readAccounts?: () => CliAccountsMetadata | undefined;
    readCatalogs?: () => ModelCatalogs;
    readConcurrency?: () => MachineConcurrencySnapshot | undefined;
    readPoe?: typeof readPoeSettings;
    hostname?: string;
    platform?: string;
    agentVersion?: string;
}

/**
 * Build a compact, strictly non-secret capability snapshot for the current machine.
 * Never reads or returns API keys, tokens, credentials, or user emails.
 */
export function buildLocalMachineCapabilities(opts: BuildLocalCapabilityOptions): MachineCapabilityEntry {
    const now = opts.now ?? Date.now;
    const includeAccountSlots = opts.includeAccountSlots !== false;
    const cliAvailability = compactCliAvailability(applyDisabledCliProviders(
        (opts.detectCli ?? detectCLIAvailability)(),
        (opts.readDisabledProviders ?? readDisabledCliProviders)(),
    ));
    const cliAccounts = includeAccountSlots
        ? sanitizeCliAccounts((opts.readAccounts ?? readCliAccountSlots)())
        : undefined;
    const claudeProvider: 'poe' | 'native' = includeAccountSlots
        ? detectLocalClaudeProvider(opts.readPoe ?? readPoeSettings)
        : 'native';
    const rawCatalogs = opts.catalogs ?? (opts.readCatalogs ?? readModelCatalogs)();
    const modelCatalogs = compactModelCatalogs(rawCatalogs);
    const concurrency = sanitizeMachineConcurrencySnapshot(
        opts.concurrency ?? opts.getConcurrency?.() ?? opts.readConcurrency?.(),
    );
    const hostname = sanitizeShortString(opts.hostname ?? os.hostname(), 128) ?? opts.machineId;
    const platform = sanitizeShortString(opts.platform ?? process.platform, 64) ?? 'unknown';
    const agentVersion = sanitizeShortString(opts.agentVersion ?? configuration.currentCliVersion, 64) ?? '';

    return {
        machineId: opts.machineId,
        hostname,
        platform,
        agentVersion,
        cliAvailability,
        ...(cliAccounts ? { cliAccounts } : {}),
        claudeProvider,
        modelCatalogs,
        ...(concurrency ? { concurrency } : {}),
        updatedAt: now(),
    };
}

export async function publishMachineCapabilityToKv(
    kv: KvClient,
    entry: MachineCapabilityEntry,
    now = Date.now(),
    maxAgeMs = MACHINE_CAPABILITIES_MAX_AGE_MS,
    maxAttempts = 5,
): Promise<boolean> {
    const cleanEntry = sanitizeMachineCapabilityEntry(entry);
    if (!cleanEntry) return false;
    let existing = await kv.get(MACHINE_CAPABILITIES_KV_KEY);
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const machines = parseMachineCapabilitiesEnvelope(existing?.value, now, maxAgeMs);
        machines[cleanEntry.machineId] = cleanEntry;
        const envelope: MachineCapabilitiesKvEnvelope = {
            version: 1,
            updatedAt: now,
            machines,
        };
        const write = await kv.set(
            MACHINE_CAPABILITIES_KV_KEY,
            JSON.stringify(envelope),
            existing?.version ?? -1,
        );
        if (write.ok) return true;
        existing = { value: write.currentValue ?? '', version: write.currentVersion };
    }
    return false;
}

export interface MachineCapabilitiesPublisherHandle {
    publishNow: (catalogs?: ModelCatalogs) => Promise<boolean>;
    schedulePublish: () => void;
    notifyChanged: () => void;
    stop: () => void;
}

/**
 * Periodically publishes this machine's non-secret CLI availability, subscription
 * slot labels, Claude provider mode, live host concurrency snapshot, and compact
 * model/effort catalogs to account KV so Hub agents on any machine can pick the
 * right machine, CLI, model, and effort while respecting concurrency headroom.
 */
export function startMachineCapabilitiesPublisher(opts: {
    token: string;
    machineId: string;
    serverUrl?: string;
    getCatalogs?: () => ModelCatalogs;
    getConcurrency?: () => MachineConcurrencySnapshot | undefined;
    kv?: KvClient;
    buildEntry?: (catalogs?: ModelCatalogs) => MachineCapabilityEntry | Promise<MachineCapabilityEntry>;
    now?: () => number;
    initialDelayMs?: number;
    intervalMs?: number;
    changeDebounceMs?: number;
}): MachineCapabilitiesPublisherHandle {
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const kv = opts.kv ?? createHttpKvClient(opts.token, base);
    const now = opts.now ?? Date.now;
    const debounceMs = opts.changeDebounceMs ?? DEFAULT_CHANGE_DEBOUNCE_MS;
    let stopped = false;
    let publishing = false;
    let queuedCatalogs: ModelCatalogs | undefined;
    let hasQueuedPublish = false;
    let latestCatalogs: ModelCatalogs | undefined;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const doPublish = async (catalogs?: ModelCatalogs): Promise<boolean> => {
        if (stopped) return false;
        if (catalogs) latestCatalogs = catalogs;
        if (publishing) {
            hasQueuedPublish = true;
            queuedCatalogs = catalogs ?? latestCatalogs;
            return false;
        }
        publishing = true;
        try {
            const effectiveCatalogs = catalogs ?? opts.getCatalogs?.() ?? latestCatalogs;
            const entry = opts.buildEntry
                ? await opts.buildEntry(effectiveCatalogs)
                : buildLocalMachineCapabilities({
                    machineId: opts.machineId,
                    catalogs: effectiveCatalogs,
                    concurrency: opts.getConcurrency?.(),
                    now,
                });
            if (stopped) return false;
            return await publishMachineCapabilityToKv(kv, entry, now());
        } catch (error) {
            logger.debug('[DAEMON CAPABILITIES-KV] snapshot publish skipped', error);
            return false;
        } finally {
            publishing = false;
            if (hasQueuedPublish && !stopped) {
                const nextCatalogs = queuedCatalogs;
                hasQueuedPublish = false;
                queuedCatalogs = undefined;
                void doPublish(nextCatalogs);
            }
        }
    };

    const initialTimer = setTimeout(() => { void doPublish(); }, opts.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS);
    initialTimer.unref?.();
    const interval = setInterval(() => { void doPublish(); }, opts.intervalMs ?? DEFAULT_PUBLISH_INTERVAL_MS);
    interval.unref?.();

    const schedulePublish = () => {
        if (stopped) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            void doPublish();
        }, debounceMs);
        debounceTimer.unref?.();
    };

    return {
        publishNow: (catalogs?: ModelCatalogs) => doPublish(catalogs),
        schedulePublish,
        notifyChanged: schedulePublish,
        stop: () => {
            stopped = true;
            hasQueuedPublish = false;
            queuedCatalogs = undefined;
            clearTimeout(initialTimer);
            clearInterval(interval);
            if (debounceTimer) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
            }
        },
    };
}
