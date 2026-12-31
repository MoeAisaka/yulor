import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

/**
 * Persistent & live per-user server telemetry collector:
 * - Tracks live & peak per-account session RSS memory reported via session-alive heartbeats
 * - Tracks per-account real measured outbound AI provider traffic (Claude / OpenAI / Antigravity)
 *   AND Yulor center sync traffic in disk-persisted hourly buckets (survives restarts, strictly
 *   scoped to any requested [start, end) range up to 45 days).
 */

export type AiTrafficProvider = 'claude' | 'openai' | 'antigravity';
export const AI_TRAFFIC_PROVIDERS: readonly AiTrafficProvider[] = ['claude', 'openai', 'antigravity'];

export interface LiveSessionMemorySample {
    sessionId: string;
    accountId: string;
    machineId?: string | null;
    rssBytes: number;
    updatedAt: number;
}

export interface LiveSessionActivitySample {
    sessionId: string;
    accountId: string;
    machineId?: string | null;
    thinking: boolean;
    thinkingSince: number | null;
    updatedAt: number;
}

export interface FleetLiveConcurrencySnapshot {
    runningConcurrency: number;
    activeSessions: number;
    thinkingSessionIds: string[];
    byMachine: Record<string, { running: number; active: number }>;
    byAccount: Record<string, { running: number; active: number }>;
}

export interface FleetTrafficRangeSummary {
    aiUpBytes: number;
    aiDownBytes: number;
    aiTotalBytes: number;
    syncRxBytes: number;
    syncTxBytes: number;
    totalBytes: number;
    requests: number;
    byMachine: Record<string, { aiUpBytes: number; aiDownBytes: number; aiTotalBytes: number }>;
}

export interface UserTelemetrySnapshot {
    accountId: string;
    activeSessionCount: number;
    onlineSessionCount: number;
    runningConcurrency: number;
    liveMemoryBytes: number;
    peakMemoryBytes: number;
    rxBytes: number;
    txBytes: number;
    liveRequestCount: number;
    requestsLastHour: number;
    peakRequestsPerHour: number;
}

export interface HourlyAccountTrafficBucket {
    aiUpBytes: number;
    aiDownBytes: number;
    aiByProvider: Partial<Record<AiTrafficProvider, { up: number; down: number }>>;
    syncRxBytes: number;
    syncTxBytes: number;
    requests: number;
}

export interface AccountTrafficRangeSummary {
    aiUpBytes: number;
    aiDownBytes: number;
    aiTotalBytes: number;
    aiByProvider: Record<string, { up: number; down: number }>;
    measuredAiHours: Set<number>;
    syncRxBytes: number;
    syncTxBytes: number;
    requests: number;
    peakRequestsPerHour: number;
}

interface HourlyMachineTrafficBucket {
    aiUpBytes: number;
    aiDownBytes: number;
}

interface MinuteFleetTrafficBucket {
    aiUpBytes: number;
    aiDownBytes: number;
    syncRxBytes: number;
    syncTxBytes: number;
    requests: number;
}

type CompactMachineTrafficTuple = [number, number];
type CompactMinuteFleetTuple = [number, number, number, number, number];

interface StoredTrafficLedgerFile {
    schemaVersion: 1;
    accounts: Record<string, Record<string, HourlyAccountTrafficBucket>>;
    machines?: Record<string, Record<string, HourlyMachineTrafficBucket>>;
    fineRingStartedAtMs?: number | null;
    accountFineRingStartedAtMs?: number | null;
    fleetSeconds?: Record<string, MinuteFleetTrafficBucket | CompactMinuteFleetTuple>;
    machineSeconds?: Record<string, Record<string, HourlyMachineTrafficBucket | CompactMachineTrafficTuple>>;
    accountSeconds?: Record<string, Record<string, MinuteFleetTrafficBucket | CompactMinuteFleetTuple>>;
}

const SESSION_MEMORY_TTL_MS = 120_000;
const REQUEST_WINDOW_MS = 24 * 3600_000;
const MAX_TIMESTAMPS_PER_USER = 5000;
const TRAFFIC_RETENTION_HOURS = 45 * 24;
const SECOND_RING_RETENTION_SECONDS = 25 * 3600 + 60;
const FLUSH_DEBOUNCE_MS = 60_000;
const MAX_SINGLE_TRAFFIC_DELTA = 100 * 1024 * 1024 * 1024; // 100 GB sanity bound

interface AccountTelemetryBucket {
    peakMemoryBytes: number;
    rxBytes: number;
    txBytes: number;
    totalRequests: number;
    requestTimestamps: number[];
}

const sessionMemory = new Map<string, LiveSessionMemorySample>();
const sessionActivity = new Map<string, LiveSessionActivitySample>();
const accountBuckets = new Map<string, AccountTelemetryBucket>();
const hourlyLedger = new Map<string, Map<number, HourlyAccountTrafficBucket>>();
const machineHourlyLedger = new Map<string, Map<number, HourlyMachineTrafficBucket>>();
const fleetSecondTraffic = new Map<number, MinuteFleetTrafficBucket>();
const machineSecondTraffic = new Map<string, Map<number, HourlyMachineTrafficBucket>>();
const accountSecondTraffic = new Map<string, Map<number, MinuteFleetTrafficBucket>>();
let fineRingStartedAtMs: number | null = null;
let loadedLegacyHourlyWithoutFineRing = false;
let accountFineRingStartedAtMs: number | null = null;
let loadedLegacyHourlyWithoutAccountFineRing = false;

let loadedLedgerPath: string | null = null;
let ledgerLoadFailed = false;
let ledgerDirty = false;
let dirtyVersion = 0;
let flushGeneration = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let asyncFlushInFlight: Promise<void> | null = null;

function parseStoredMinuteFleetBucket(raw: unknown): MinuteFleetTrafficBucket | null {
    if (Array.isArray(raw)) {
        const b: MinuteFleetTrafficBucket = {
            aiUpBytes: safeNonNegInt(raw[0]),
            aiDownBytes: safeNonNegInt(raw[1]),
            syncRxBytes: safeNonNegInt(raw[2]),
            syncTxBytes: safeNonNegInt(raw[3]),
            requests: safeNonNegInt(raw[4]),
        };
        return (b.aiUpBytes || b.aiDownBytes || b.syncRxBytes || b.syncTxBytes || b.requests) ? b : null;
    }
    if (!raw || typeof raw !== 'object') return null;
    const rec = raw as Record<string, unknown>;
    const b: MinuteFleetTrafficBucket = {
        aiUpBytes: safeNonNegInt(rec.aiUpBytes),
        aiDownBytes: safeNonNegInt(rec.aiDownBytes),
        syncRxBytes: safeNonNegInt(rec.syncRxBytes),
        syncTxBytes: safeNonNegInt(rec.syncTxBytes),
        requests: safeNonNegInt(rec.requests),
    };
    return (b.aiUpBytes || b.aiDownBytes || b.syncRxBytes || b.syncTxBytes || b.requests) ? b : null;
}

function parseStoredMachineBucket(raw: unknown): HourlyMachineTrafficBucket | null {
    if (Array.isArray(raw)) {
        const up = safeNonNegInt(raw[0]);
        const down = safeNonNegInt(raw[1]);
        return (up > 0 || down > 0) ? { aiUpBytes: up, aiDownBytes: down } : null;
    }
    if (!raw || typeof raw !== 'object') return null;
    const rec = raw as Record<string, unknown>;
    const up = safeNonNegInt(rec.aiUpBytes);
    const down = safeNonNegInt(rec.aiDownBytes);
    return (up > 0 || down > 0) ? { aiUpBytes: up, aiDownBytes: down } : null;
}

function resolveLedgerPath(): string | null {
    const explicitDataDir = process.env.DATA_DIR?.trim();
    const isTest = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    if (isTest && !explicitDataDir) return null;
    return join(explicitDataDir || './data', 'lmc-account-traffic.json');
}

function safeNonNegInt(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
    return Math.round(value);
}

function emptyHourlyBucket(): HourlyAccountTrafficBucket {
    return {
        aiUpBytes: 0,
        aiDownBytes: 0,
        aiByProvider: {},
        syncRxBytes: 0,
        syncTxBytes: 0,
        requests: 0,
    };
}

function sanitizeStoredBucket(raw: unknown): HourlyAccountTrafficBucket | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const bucket = emptyHourlyBucket();
    bucket.aiUpBytes = safeNonNegInt(r.aiUpBytes);
    bucket.aiDownBytes = safeNonNegInt(r.aiDownBytes);
    bucket.syncRxBytes = safeNonNegInt(r.syncRxBytes);
    bucket.syncTxBytes = safeNonNegInt(r.syncTxBytes);
    bucket.requests = safeNonNegInt(r.requests);
    if (r.aiByProvider && typeof r.aiByProvider === 'object') {
        for (const p of AI_TRAFFIC_PROVIDERS) {
            const entry = (r.aiByProvider as Record<string, unknown>)[p];
            if (entry && typeof entry === 'object') {
                const up = safeNonNegInt((entry as Record<string, unknown>).up);
                const down = safeNonNegInt((entry as Record<string, unknown>).down);
                if (up > 0 || down > 0) {
                    bucket.aiByProvider[p] = { up, down };
                }
            }
        }
    }
    if (
        bucket.aiUpBytes === 0
        && bucket.aiDownBytes === 0
        && bucket.syncRxBytes === 0
        && bucket.syncTxBytes === 0
        && bucket.requests === 0
    ) {
        return null;
    }
    return bucket;
}

function ensureLedgerLoaded(): void {
    const targetPath = resolveLedgerPath();
    if (targetPath === loadedLedgerPath) return;
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    flushGeneration += 1;
    hourlyLedger.clear();
    machineHourlyLedger.clear();
    fleetSecondTraffic.clear();
    machineSecondTraffic.clear();
    accountSecondTraffic.clear();
    fineRingStartedAtMs = null;
    loadedLegacyHourlyWithoutFineRing = false;
    accountFineRingStartedAtMs = null;
    loadedLegacyHourlyWithoutAccountFineRing = false;
    ledgerDirty = false;
    ledgerLoadFailed = false;
    dirtyVersion = 0;
    loadedLedgerPath = targetPath;
    if (!targetPath || !existsSync(targetPath)) return;
    try {
        const raw = JSON.parse(readFileSync(targetPath, 'utf8')) as Partial<StoredTrafficLedgerFile>;
        if (!raw || typeof raw !== 'object' || !raw.accounts || typeof raw.accounts !== 'object') {
            ledgerLoadFailed = true;
            return;
        }
        for (const [accountId, hoursObj] of Object.entries(raw.accounts)) {
            if (!accountId || !hoursObj || typeof hoursObj !== 'object') continue;
            const accountMap = new Map<number, HourlyAccountTrafficBucket>();
            for (const [hourStr, rawBucket] of Object.entries(hoursObj)) {
                const hourEpoch = Number(hourStr);
                if (!Number.isInteger(hourEpoch) || hourEpoch <= 0) continue;
                const clean = sanitizeStoredBucket(rawBucket);
                if (clean) accountMap.set(hourEpoch, clean);
            }
            if (accountMap.size > 0) {
                hourlyLedger.set(accountId, accountMap);
            }
        }
        if (raw.machines && typeof raw.machines === 'object') {
            for (const [machineId, hoursObj] of Object.entries(raw.machines)) {
                if (!machineId || !hoursObj || typeof hoursObj !== 'object') continue;
                const machineMap = new Map<number, HourlyMachineTrafficBucket>();
                for (const [hourStr, rawBucket] of Object.entries(hoursObj)) {
                    const hourEpoch = Number(hourStr);
                    if (!Number.isInteger(hourEpoch) || hourEpoch <= 0 || !rawBucket || typeof rawBucket !== 'object') continue;
                    const rec = rawBucket as unknown as Record<string, unknown>;
                    const up = safeNonNegInt(rec.aiUpBytes);
                    const down = safeNonNegInt(rec.aiDownBytes);
                    if (up > 0 || down > 0) {
                        machineMap.set(hourEpoch, { aiUpBytes: up, aiDownBytes: down });
                    }
                }
                if (machineMap.size > 0) {
                    machineHourlyLedger.set(machineId, machineMap);
                }
            }
        }
        if (raw.fleetSeconds && typeof raw.fleetSeconds === 'object') {
            for (const [secStr, rawBucket] of Object.entries(raw.fleetSeconds)) {
                const secEpoch = Number(secStr);
                if (!Number.isInteger(secEpoch) || secEpoch <= 0) continue;
                const b = parseStoredMinuteFleetBucket(rawBucket);
                if (b) fleetSecondTraffic.set(secEpoch, b);
            }
        }
        if (raw.machineSeconds && typeof raw.machineSeconds === 'object') {
            for (const [machineId, secsObj] of Object.entries(raw.machineSeconds)) {
                if (!machineId || !secsObj || typeof secsObj !== 'object') continue;
                const mMap = new Map<number, HourlyMachineTrafficBucket>();
                for (const [secStr, rawBucket] of Object.entries(secsObj)) {
                    const secEpoch = Number(secStr);
                    if (!Number.isInteger(secEpoch) || secEpoch <= 0) continue;
                    const b = parseStoredMachineBucket(rawBucket);
                    if (b) mMap.set(secEpoch, b);
                }
                if (mMap.size > 0) {
                    machineSecondTraffic.set(machineId, mMap);
                }
            }
        }
        if (raw.accountSeconds && typeof raw.accountSeconds === 'object') {
            for (const [accountId, secsObj] of Object.entries(raw.accountSeconds)) {
                if (!accountId || !secsObj || typeof secsObj !== 'object') continue;
                const aMap = new Map<number, MinuteFleetTrafficBucket>();
                for (const [secStr, rawBucket] of Object.entries(secsObj)) {
                    const secEpoch = Number(secStr);
                    if (!Number.isInteger(secEpoch) || secEpoch <= 0) continue;
                    const b = parseStoredMinuteFleetBucket(rawBucket);
                    if (b) aMap.set(secEpoch, b);
                }
                if (aMap.size > 0) {
                    accountSecondTraffic.set(accountId, aMap);
                }
            }
        }
        if (typeof raw.fineRingStartedAtMs === 'number' && Number.isFinite(raw.fineRingStartedAtMs) && raw.fineRingStartedAtMs >= 0) {
            fineRingStartedAtMs = Math.floor(raw.fineRingStartedAtMs);
            loadedLegacyHourlyWithoutFineRing = false;
        } else if (fleetSecondTraffic.size > 0) {
            let earliestSec = Infinity;
            for (const sec of fleetSecondTraffic.keys()) {
                if (sec < earliestSec) earliestSec = sec;
            }
            fineRingStartedAtMs = Number.isFinite(earliestSec) ? earliestSec * 1000 : null;
            loadedLegacyHourlyWithoutFineRing = false;
        } else {
            fineRingStartedAtMs = null;
            loadedLegacyHourlyWithoutFineRing = hourlyLedger.size > 0 || machineHourlyLedger.size > 0;
        }
        if (typeof raw.accountFineRingStartedAtMs === 'number' && Number.isFinite(raw.accountFineRingStartedAtMs) && raw.accountFineRingStartedAtMs >= 0) {
            accountFineRingStartedAtMs = Math.floor(raw.accountFineRingStartedAtMs);
            loadedLegacyHourlyWithoutAccountFineRing = false;
        } else if (accountSecondTraffic.size > 0) {
            let earliestAcctSec = Infinity;
            for (const secs of accountSecondTraffic.values()) {
                for (const sec of secs.keys()) {
                    if (sec < earliestAcctSec) earliestAcctSec = sec;
                }
            }
            accountFineRingStartedAtMs = Number.isFinite(earliestAcctSec) ? earliestAcctSec * 1000 : null;
            loadedLegacyHourlyWithoutAccountFineRing = false;
        } else {
            accountFineRingStartedAtMs = null;
            loadedLegacyHourlyWithoutAccountFineRing = hourlyLedger.size > 0;
        }
    } catch {
        // Fail closed on disk overwrite: keep serving in-memory telemetry, but refuse to clobber
        // an existing unreadable/corrupt ledger file on disk until the underlying file issue is fixed.
        ledgerLoadFailed = true;
    }
}

function pruneOldHourlyBuckets(now: number): void {
    const minHour = Math.floor(now / 3600_000) - TRAFFIC_RETENTION_HOURS;
    for (const [accountId, hours] of hourlyLedger) {
        for (const hourEpoch of hours.keys()) {
            if (hourEpoch < minHour) {
                hours.delete(hourEpoch);
            }
        }
        if (hours.size === 0) {
            hourlyLedger.delete(accountId);
        }
    }
    for (const [machineId, hours] of machineHourlyLedger) {
        for (const hourEpoch of hours.keys()) {
            if (hourEpoch < minHour) {
                hours.delete(hourEpoch);
            }
        }
        if (hours.size === 0) {
            machineHourlyLedger.delete(machineId);
        }
    }
}

function pruneMinuteRings(now: number): void {
    const minSecond = Math.floor(now / 1000) - SECOND_RING_RETENTION_SECONDS;
    for (const secEpoch of fleetSecondTraffic.keys()) {
        if (secEpoch < minSecond) fleetSecondTraffic.delete(secEpoch);
    }
    for (const [machineId, secs] of machineSecondTraffic) {
        for (const secEpoch of secs.keys()) {
            if (secEpoch < minSecond) secs.delete(secEpoch);
        }
        if (secs.size === 0) machineSecondTraffic.delete(machineId);
    }
    for (const [accountId, secs] of accountSecondTraffic) {
        for (const secEpoch of secs.keys()) {
            if (secEpoch < minSecond) secs.delete(secEpoch);
        }
        if (secs.size === 0) accountSecondTraffic.delete(accountId);
    }
}

function recordFleetMinuteDelta(
    now: number,
    delta: Partial<MinuteFleetTrafficBucket>,
    machineId?: string | null,
    accountId?: string | null,
): void {
    const secEpoch = Math.floor(now / 1000);
    if (fineRingStartedAtMs === null) {
        fineRingStartedAtMs = loadedLegacyHourlyWithoutFineRing ? secEpoch * 1000 : 0;
        loadedLegacyHourlyWithoutFineRing = false;
    } else if (fineRingStartedAtMs > 0 && secEpoch * 1000 < fineRingStartedAtMs) {
        fineRingStartedAtMs = secEpoch * 1000;
    }

    let secBucket = fleetSecondTraffic.get(secEpoch);
    if (!secBucket) {
        secBucket = { aiUpBytes: 0, aiDownBytes: 0, syncRxBytes: 0, syncTxBytes: 0, requests: 0 };
        fleetSecondTraffic.set(secEpoch, secBucket);
    }
    if (delta.aiUpBytes) secBucket.aiUpBytes += delta.aiUpBytes;
    if (delta.aiDownBytes) secBucket.aiDownBytes += delta.aiDownBytes;
    if (delta.syncRxBytes) secBucket.syncRxBytes += delta.syncRxBytes;
    if (delta.syncTxBytes) secBucket.syncTxBytes += delta.syncTxBytes;
    if (delta.requests) secBucket.requests += delta.requests;

    const cleanMachine = typeof machineId === 'string' ? machineId.trim().slice(0, 191) : '';
    if (cleanMachine && ((delta.aiUpBytes ?? 0) > 0 || (delta.aiDownBytes ?? 0) > 0)) {
        let msMap = machineSecondTraffic.get(cleanMachine);
        if (!msMap) {
            msMap = new Map();
            machineSecondTraffic.set(cleanMachine, msMap);
        }
        let msBucket = msMap.get(secEpoch);
        if (!msBucket) {
            msBucket = { aiUpBytes: 0, aiDownBytes: 0 };
            msMap.set(secEpoch, msBucket);
        }
        if (delta.aiUpBytes) msBucket.aiUpBytes += delta.aiUpBytes;
        if (delta.aiDownBytes) msBucket.aiDownBytes += delta.aiDownBytes;
    }
    const cleanAccount = typeof accountId === 'string' ? accountId.trim().slice(0, 191) : '';
    if (cleanAccount) {
        if (accountFineRingStartedAtMs === null) {
            accountFineRingStartedAtMs = loadedLegacyHourlyWithoutAccountFineRing ? secEpoch * 1000 : 0;
            loadedLegacyHourlyWithoutAccountFineRing = false;
        } else if (accountFineRingStartedAtMs > 0 && secEpoch * 1000 < accountFineRingStartedAtMs) {
            accountFineRingStartedAtMs = secEpoch * 1000;
        }
        let asMap = accountSecondTraffic.get(cleanAccount);
        if (!asMap) {
            asMap = new Map();
            accountSecondTraffic.set(cleanAccount, asMap);
        }
        let asBucket = asMap.get(secEpoch);
        if (!asBucket) {
            asBucket = { aiUpBytes: 0, aiDownBytes: 0, syncRxBytes: 0, syncTxBytes: 0, requests: 0 };
            asMap.set(secEpoch, asBucket);
        }
        if (delta.aiUpBytes) asBucket.aiUpBytes += delta.aiUpBytes;
        if (delta.aiDownBytes) asBucket.aiDownBytes += delta.aiDownBytes;
        if (delta.syncRxBytes) asBucket.syncRxBytes += delta.syncRxBytes;
        if (delta.syncTxBytes) asBucket.syncTxBytes += delta.syncTxBytes;
        if (delta.requests) asBucket.requests += delta.requests;
    }
    if (fleetSecondTraffic.size > SECOND_RING_RETENTION_SECONDS + 300) {
        pruneMinuteRings(Math.max(now, Date.now()));
    }
}

function getMachineHourlyBucket(machineId: string, now: number): HourlyMachineTrafficBucket {
    ensureLedgerLoaded();
    const hourEpoch = Math.floor(now / 3600_000);
    let mMap = machineHourlyLedger.get(machineId);
    if (!mMap) {
        mMap = new Map();
        machineHourlyLedger.set(machineId, mMap);
    }
    let bucket = mMap.get(hourEpoch);
    if (!bucket) {
        bucket = { aiUpBytes: 0, aiDownBytes: 0 };
        mMap.set(hourEpoch, bucket);
    }
    return bucket;
}

function buildSerializedLedgerPayload(now: number): StoredTrafficLedgerFile {
    pruneOldHourlyBuckets(now);
    pruneMinuteRings(now);

    const accounts: StoredTrafficLedgerFile['accounts'] = {};
    for (const [accountId, hours] of hourlyLedger) {
        const serializedHours: Record<string, HourlyAccountTrafficBucket> = {};
        for (const [hourEpoch, bucket] of hours) {
            serializedHours[String(hourEpoch)] = bucket;
        }
        if (Object.keys(serializedHours).length > 0) {
            accounts[accountId] = serializedHours;
        }
    }
    const machines: NonNullable<StoredTrafficLedgerFile['machines']> = {};
    for (const [machineId, hours] of machineHourlyLedger) {
        const serializedHours: Record<string, HourlyMachineTrafficBucket> = {};
        for (const [hourEpoch, bucket] of hours) {
            serializedHours[String(hourEpoch)] = bucket;
        }
        if (Object.keys(serializedHours).length > 0) {
            machines[machineId] = serializedHours;
        }
    }
    // Persist per-second ring entries as compact numeric tuples (~5x smaller JSON on disk)
    // while keeping full backwards-compatible parsing of legacy object entries on load.
    const fleetSeconds: NonNullable<StoredTrafficLedgerFile['fleetSeconds']> = {};
    for (const [secEpoch, bucket] of fleetSecondTraffic) {
        fleetSeconds[String(secEpoch)] = [
            bucket.aiUpBytes,
            bucket.aiDownBytes,
            bucket.syncRxBytes,
            bucket.syncTxBytes,
            bucket.requests,
        ];
    }
    const machineSeconds: NonNullable<StoredTrafficLedgerFile['machineSeconds']> = {};
    for (const [machineId, secs] of machineSecondTraffic) {
        const serializedSecs: Record<string, CompactMachineTrafficTuple> = {};
        for (const [secEpoch, bucket] of secs) {
            serializedSecs[String(secEpoch)] = [bucket.aiUpBytes, bucket.aiDownBytes];
        }
        if (Object.keys(serializedSecs).length > 0) {
            machineSeconds[machineId] = serializedSecs;
        }
    }
    const accountSeconds: NonNullable<StoredTrafficLedgerFile['accountSeconds']> = {};
    for (const [accountId, secs] of accountSecondTraffic) {
        const serializedSecs: Record<string, CompactMinuteFleetTuple> = {};
        for (const [secEpoch, bucket] of secs) {
            serializedSecs[String(secEpoch)] = [
                bucket.aiUpBytes,
                bucket.aiDownBytes,
                bucket.syncRxBytes,
                bucket.syncTxBytes,
                bucket.requests,
            ];
        }
        if (Object.keys(serializedSecs).length > 0) {
            accountSeconds[accountId] = serializedSecs;
        }
    }
    return {
        schemaVersion: 1,
        accounts,
        ...(Object.keys(machines).length > 0 ? { machines } : {}),
        ...(fineRingStartedAtMs !== null ? { fineRingStartedAtMs } : {}),
        ...(accountFineRingStartedAtMs !== null ? { accountFineRingStartedAtMs } : {}),
        ...(Object.keys(fleetSeconds).length > 0 ? { fleetSeconds } : {}),
        ...(Object.keys(machineSeconds).length > 0 ? { machineSeconds } : {}),
        ...(Object.keys(accountSeconds).length > 0 ? { accountSeconds } : {}),
    };
}

function armFlushTimer(): void {
    if (!loadedLedgerPath || flushTimer || asyncFlushInFlight || !ledgerDirty) return;
    flushTimer = setTimeout(() => {
        flushTimer = null;
        void flushUserTrafficLedgerAsync();
    }, FLUSH_DEBOUNCE_MS);
    flushTimer.unref?.();
}

export function flushUserTrafficLedgerAsync(now = Date.now()): Promise<void> {
    ensureLedgerLoaded();
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    if (asyncFlushInFlight) return asyncFlushInFlight;
    const targetPath = loadedLedgerPath;
    if (!targetPath || !ledgerDirty) return Promise.resolve();
    if (ledgerLoadFailed) {
        if (existsSync(targetPath)) return Promise.resolve();
        // The unreadable/corrupt file was explicitly removed; recover cleanly so future flushes persist.
        ledgerLoadFailed = false;
    }

    const startGen = flushGeneration;
    const writtenVersion = dirtyVersion;
    const serialized = JSON.stringify(buildSerializedLedgerPayload(now));
    const tmp = `${targetPath}.${randomUUID()}.tmp`;

    let task!: Promise<void>;
    task = (async () => {
        try {
            if (flushGeneration !== startGen || loadedLedgerPath !== targetPath) return;
            await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
            if (flushGeneration !== startGen || loadedLedgerPath !== targetPath) return;
            await writeFile(tmp, serialized, { mode: 0o600, flag: 'wx' });
            // Check generation and commit rename synchronously in the same event-loop turn so an
            // interleaved synchronous shutdown flush can never be overwritten by an older snapshot.
            if (flushGeneration !== startGen || loadedLedgerPath !== targetPath) return;
            renameSync(tmp, targetPath);
            if (flushGeneration === startGen && dirtyVersion === writtenVersion) {
                ledgerDirty = false;
            }
        } catch {
            // Best-effort disk write; keep dirty so next flush retries.
        } finally {
            try { await unlink(tmp); } catch { /* ignore */ }
            if (asyncFlushInFlight === task) {
                asyncFlushInFlight = null;
            }
            if (ledgerDirty && loadedLedgerPath) {
                armFlushTimer();
            }
        }
    })();

    asyncFlushInFlight = task;
    return task;
}

export function flushUserTrafficLedger(now = Date.now()): void {
    ensureLedgerLoaded();
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    const targetPath = loadedLedgerPath;
    if (!targetPath || !ledgerDirty) return;
    if (ledgerLoadFailed) {
        if (existsSync(targetPath)) return;
        // The unreadable/corrupt file was explicitly removed; recover cleanly so future flushes persist.
        ledgerLoadFailed = false;
    }
    // Invalidate any in-flight background async flush so it cannot overwrite this newer sync flush.
    flushGeneration += 1;
    const serialized = JSON.stringify(buildSerializedLedgerPayload(now));
    const tmp = `${targetPath}.${randomUUID()}.tmp`;
    try {
        mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
        writeFileSync(tmp, serialized, { mode: 0o600, flag: 'wx' });
        renameSync(tmp, targetPath);
        ledgerDirty = false;
    } catch {
        // Best-effort disk write; keep dirty so next flush retries.
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch { /* ignore */ }
        }
    }
}

function scheduleLedgerFlush(): void {
    dirtyVersion += 1;
    ledgerDirty = true;
    armFlushTimer();
}

function getHourlyBucket(accountId: string, now: number): HourlyAccountTrafficBucket {
    ensureLedgerLoaded();
    const hourEpoch = Math.floor(now / 3600_000);
    let accountMap = hourlyLedger.get(accountId);
    if (!accountMap) {
        accountMap = new Map();
        hourlyLedger.set(accountId, accountMap);
    }
    let bucket = accountMap.get(hourEpoch);
    if (!bucket) {
        bucket = emptyHourlyBucket();
        accountMap.set(hourEpoch, bucket);
    }
    return bucket;
}

function getBucket(accountId: string): AccountTelemetryBucket {
    let b = accountBuckets.get(accountId);
    if (!b) {
        b = {
            peakMemoryBytes: 0,
            rxBytes: 0,
            txBytes: 0,
            totalRequests: 0,
            requestTimestamps: [],
        };
        accountBuckets.set(accountId, b);
    }
    return b;
}

function pruneStaleMemory(now: number): void {
    for (const [sid, sample] of sessionMemory) {
        if (now - sample.updatedAt > SESSION_MEMORY_TTL_MS) {
            sessionMemory.delete(sid);
        }
    }
    for (const [sid, sample] of sessionActivity) {
        if (now - sample.updatedAt > SESSION_MEMORY_TTL_MS) {
            sessionActivity.delete(sid);
        }
    }
}

type SessionIdleEvent = {
    sessionId: string;
    accountId?: string;
    reason: 'idle' | 'cleared';
};
type SessionIdleListener = (event: SessionIdleEvent) => void;
const sessionIdleListeners = new Set<SessionIdleListener>();

export function onSessionIdle(listener: SessionIdleListener): () => void {
    sessionIdleListeners.add(listener);
    return () => {
        sessionIdleListeners.delete(listener);
    };
}

function emitSessionIdle(event: SessionIdleEvent): void {
    if (sessionIdleListeners.size === 0) return;
    for (const listener of sessionIdleListeners) {
        try {
            listener(event);
        } catch {
            // Never let a telemetry listener disrupt socket heartbeats or cleanup.
        }
    }
}

export function isSessionCurrentlyThinking(sessionId: string, now = Date.now()): boolean {
    if (!sessionId) return false;
    const sample = sessionActivity.get(sessionId);
    if (!sample) return false;
    if (now - sample.updatedAt > SESSION_MEMORY_TTL_MS) {
        sessionActivity.delete(sessionId);
        return false;
    }
    return sample.thinking === true;
}

/** Returns how long a session has continuously stayed `thinking === true` (0 when idle or stale). */
export function getSessionThinkingDurationMs(sessionId: string, now = Date.now()): number {
    if (!sessionId) return 0;
    const sample = sessionActivity.get(sessionId);
    if (!sample) return 0;
    if (now - sample.updatedAt > SESSION_MEMORY_TTL_MS) {
        sessionActivity.delete(sessionId);
        return 0;
    }
    if (!sample.thinking) return 0;
    const since = sample.thinkingSince ?? sample.updatedAt;
    return Math.max(0, now - since);
}

export function recordSessionActivitySample(input: {
    sessionId: string;
    accountId: string;
    machineId?: string | null;
    thinking: boolean;
    now?: number;
}): void {
    if (!input.sessionId || !input.accountId) return;
    const now = input.now ?? Date.now();
    const thinking = Boolean(input.thinking);
    const prior = sessionActivity.get(input.sessionId);
    const priorFreshThinking = Boolean(
        prior
        && prior.thinking
        && now - prior.updatedAt <= SESSION_MEMORY_TTL_MS,
    );
    const thinkingSince = thinking
        ? (priorFreshThinking ? (prior!.thinkingSince ?? prior!.updatedAt) : now)
        : null;
    const machineId = typeof input.machineId === 'string' && input.machineId.trim()
        ? input.machineId.trim().slice(0, 191)
        : (prior?.machineId ?? sessionMemory.get(input.sessionId)?.machineId ?? null);
    sessionActivity.set(input.sessionId, {
        sessionId: input.sessionId,
        accountId: input.accountId,
        machineId,
        thinking,
        thinkingSince,
        updatedAt: now,
    });
    pruneStaleMemory(now);
    if (!thinking) {
        emitSessionIdle({ sessionId: input.sessionId, accountId: input.accountId, reason: 'idle' });
    }
}

export function clearSessionTelemetrySample(sessionId: string): void {
    if (!sessionId) return;
    const prior = sessionActivity.get(sessionId);
    sessionMemory.delete(sessionId);
    sessionActivity.delete(sessionId);
    emitSessionIdle({ sessionId, accountId: prior?.accountId, reason: 'cleared' });
}

/**
 * Returns live per-session RSS samples owned strictly by `accountId`.
 * Used to enrich shared-machine memory views without exposing other users' sessions.
 */
export function getAccountLiveSessionMemoryMap(
    accountId: string,
    now = Date.now(),
): Record<string, { rssBytes: number; processes: number }> {
    if (!accountId) return {};
    pruneStaleMemory(now);
    const out: Record<string, { rssBytes: number; processes: number }> = {};
    for (const sample of sessionMemory.values()) {
        if (sample.accountId !== accountId) continue;
        if (!Number.isFinite(sample.rssBytes) || sample.rssBytes <= 0) continue;
        out[sample.sessionId] = { rssBytes: sample.rssBytes, processes: 1 };
    }
    return out;
}

export function recordSessionMemorySample(input: {
    sessionId: string;
    accountId: string;
    machineId?: string | null;
    rssBytes: number;
    now?: number;
}): void {
    if (!input.sessionId || !input.accountId) return;
    if (!Number.isFinite(input.rssBytes) || input.rssBytes <= 0 || input.rssBytes > 256 * 1024 * 1024 * 1024) return;
    const now = input.now ?? Date.now();
    sessionMemory.set(input.sessionId, {
        sessionId: input.sessionId,
        accountId: input.accountId,
        machineId: input.machineId ?? null,
        rssBytes: Math.round(input.rssBytes),
        updatedAt: now,
    });
    pruneStaleMemory(now);
    let currentSum = 0;
    for (const s of sessionMemory.values()) {
        if (s.accountId === input.accountId) currentSum += s.rssBytes;
    }
    const bucket = getBucket(input.accountId);
    if (currentSum > bucket.peakMemoryBytes) {
        bucket.peakMemoryBytes = currentSum;
    }
}

export function recordAccountTraffic(input: {
    accountId: string;
    rxBytes?: number;
    txBytes?: number;
    countRequest?: boolean;
    now?: number;
}): void {
    if (!input.accountId) return;
    const now = input.now ?? Date.now();
    const bucket = getBucket(input.accountId);
    const rx = typeof input.rxBytes === 'number' && Number.isFinite(input.rxBytes) && input.rxBytes > 0
        ? Math.min(MAX_SINGLE_TRAFFIC_DELTA, Math.round(input.rxBytes))
        : 0;
    const tx = typeof input.txBytes === 'number' && Number.isFinite(input.txBytes) && input.txBytes > 0
        ? Math.min(MAX_SINGLE_TRAFFIC_DELTA, Math.round(input.txBytes))
        : 0;
    if (rx > 0) bucket.rxBytes += rx;
    if (tx > 0) bucket.txBytes += tx;
    if (input.countRequest) {
        bucket.totalRequests += 1;
        bucket.requestTimestamps.push(now);
        const cutoff = now - REQUEST_WINDOW_MS;
        while (bucket.requestTimestamps.length > 0 && bucket.requestTimestamps[0] < cutoff) {
            bucket.requestTimestamps.shift();
        }
        if (bucket.requestTimestamps.length > MAX_TIMESTAMPS_PER_USER) {
            bucket.requestTimestamps.splice(0, bucket.requestTimestamps.length - MAX_TIMESTAMPS_PER_USER);
        }
    }
    if (rx > 0 || tx > 0 || input.countRequest) {
        const hourly = getHourlyBucket(input.accountId, now);
        hourly.syncRxBytes += rx;
        hourly.syncTxBytes += tx;
        if (input.countRequest) hourly.requests += 1;
        recordFleetMinuteDelta(now, { syncRxBytes: rx, syncTxBytes: tx, requests: input.countRequest ? 1 : 0 }, null, input.accountId);
        scheduleLedgerFlush();
    }
}

/**
 * Record real measured outbound AI provider network bytes (Claude / OpenAI / Antigravity)
 * attributed to a specific member account via their session on a daemon host.
 */
export function recordAccountAiTraffic(input: {
    accountId: string;
    provider: AiTrafficProvider;
    machineId?: string | null;
    upBytes?: number;
    downBytes?: number;
    occurredAt?: number;
}): void {
    if (!input.accountId) return;
    const up = typeof input.upBytes === 'number' && Number.isFinite(input.upBytes) && input.upBytes > 0
        ? Math.min(MAX_SINGLE_TRAFFIC_DELTA, Math.round(input.upBytes))
        : 0;
    const down = typeof input.downBytes === 'number' && Number.isFinite(input.downBytes) && input.downBytes > 0
        ? Math.min(MAX_SINGLE_TRAFFIC_DELTA, Math.round(input.downBytes))
        : 0;
    if (up === 0 && down === 0) return;

    const occurredAt = typeof input.occurredAt === 'number' && Number.isFinite(input.occurredAt) && input.occurredAt > 946684800000
        ? input.occurredAt
        : Date.now();
    const hourly = getHourlyBucket(input.accountId, occurredAt);
    hourly.aiUpBytes += up;
    hourly.aiDownBytes += down;
    const prov = hourly.aiByProvider[input.provider] ?? { up: 0, down: 0 };
    prov.up += up;
    prov.down += down;
    hourly.aiByProvider[input.provider] = prov;
    const cleanMachine = typeof input.machineId === 'string' ? input.machineId.trim().slice(0, 191) : '';
    if (cleanMachine) {
        const mh = getMachineHourlyBucket(cleanMachine, occurredAt);
        mh.aiUpBytes += up;
        mh.aiDownBytes += down;
    }
    recordFleetMinuteDelta(occurredAt, { aiUpBytes: up, aiDownBytes: down }, cleanMachine || null, input.accountId);
    scheduleLedgerFlush();
}

export function getFleetLiveConcurrencySnapshot(now = Date.now()): FleetLiveConcurrencySnapshot {
    pruneStaleMemory(now);
    const activeSessionIds = new Set<string>();
    const thinkingSessionIds: string[] = [];
    const byMachineSessions = new Map<string, Set<string>>();
    const byMachineRunning = new Map<string, number>();
    const byAccountSessions = new Map<string, Set<string>>();
    const byAccountRunning = new Map<string, number>();
    let runningConcurrency = 0;

    const attachMachineSession = (machineId: string | null | undefined, sessionId: string) => {
        if (!machineId) return;
        let set = byMachineSessions.get(machineId);
        if (!set) {
            set = new Set();
            byMachineSessions.set(machineId, set);
        }
        set.add(sessionId);
    };
    const attachAccountSession = (accountId: string | null | undefined, sessionId: string) => {
        if (!accountId) return;
        let set = byAccountSessions.get(accountId);
        if (!set) {
            set = new Set();
            byAccountSessions.set(accountId, set);
        }
        set.add(sessionId);
    };

    for (const sample of sessionMemory.values()) {
        activeSessionIds.add(sample.sessionId);
        attachMachineSession(sample.machineId, sample.sessionId);
        attachAccountSession(sample.accountId, sample.sessionId);
    }
    for (const sample of sessionActivity.values()) {
        activeSessionIds.add(sample.sessionId);
        const mid = sample.machineId ?? sessionMemory.get(sample.sessionId)?.machineId ?? null;
        attachMachineSession(mid, sample.sessionId);
        attachAccountSession(sample.accountId, sample.sessionId);
        if (sample.thinking) {
            runningConcurrency += 1;
            thinkingSessionIds.push(sample.sessionId);
            if (mid) {
                byMachineRunning.set(mid, (byMachineRunning.get(mid) ?? 0) + 1);
            }
            if (sample.accountId) {
                byAccountRunning.set(sample.accountId, (byAccountRunning.get(sample.accountId) ?? 0) + 1);
            }
        }
    }

    const byMachine: Record<string, { running: number; active: number }> = {};
    const machineIds = new Set([...byMachineSessions.keys(), ...byMachineRunning.keys()]);
    for (const mid of machineIds) {
        byMachine[mid] = {
            running: byMachineRunning.get(mid) ?? 0,
            active: byMachineSessions.get(mid)?.size ?? 0,
        };
    }

    const byAccount: Record<string, { running: number; active: number }> = {};
    const accountIds = new Set([...byAccountSessions.keys(), ...byAccountRunning.keys()]);
    for (const aid of accountIds) {
        byAccount[aid] = {
            running: byAccountRunning.get(aid) ?? 0,
            active: byAccountSessions.get(aid)?.size ?? 0,
        };
    }

    return {
        runningConcurrency,
        activeSessions: activeSessionIds.size,
        thinkingSessionIds,
        byMachine,
        byAccount,
    };
}

/**
 * Query aggregate fleet AI outbound + Yulor sync traffic across all accounts and per machine
 * within [startMs, endMs]. Uses persisted 25h 1-second buckets for exact rolling <= 24h windows
 * (seamlessly bridged with any pre-upgrade legacy hourly buckets before `fineRingStartedAtMs`),
 * and proportionally weighted hourly buckets for multi-day or pre-upgrade legacy ledgers.
 */
export function queryFleetTrafficRange(
    startMs: number,
    endMs: number,
    now = Date.now(),
): FleetTrafficRangeSummary {
    ensureLedgerLoaded();
    pruneMinuteRings(now);
    const spanMs = Math.max(0, endMs - startMs);
    const byMachine: Record<string, { aiUpBytes: number; aiDownBytes: number; aiTotalBytes: number }> = {};

    const sumSecondsInRange = (rangeStartMs: number, rangeEndMs: number) => {
        const startSec = Math.ceil(rangeStartMs / 1000);
        const endSec = Math.floor(rangeEndMs / 1000);
        let aiUp = 0;
        let aiDown = 0;
        let syncRx = 0;
        let syncTx = 0;
        let reqs = 0;
        for (const [secEpoch, bucket] of fleetSecondTraffic) {
            if (secEpoch < startSec || secEpoch > endSec) continue;
            aiUp += bucket.aiUpBytes;
            aiDown += bucket.aiDownBytes;
            syncRx += bucket.syncRxBytes;
            syncTx += bucket.syncTxBytes;
            reqs += bucket.requests;
        }
        const mTotals = new Map<string, { up: number; down: number }>();
        for (const [machineId, secs] of machineSecondTraffic) {
            let mUp = 0;
            let mDown = 0;
            for (const [secEpoch, bucket] of secs) {
                if (secEpoch < startSec || secEpoch > endSec) continue;
                mUp += bucket.aiUpBytes;
                mDown += bucket.aiDownBytes;
            }
            if (mUp > 0 || mDown > 0) mTotals.set(machineId, { up: mUp, down: mDown });
        }
        return { aiUp, aiDown, syncRx, syncTx, reqs, mTotals };
    };

    const sumLegacyHourlyPortion = (
        rangeStartMs: number,
        rangeEndMs: number,
        subtractFineSecondsInHour: boolean,
    ) => {
        const startHour = Math.floor(rangeStartMs / 3600_000);
        const endHour = Math.floor(Math.max(rangeStartMs, rangeEndMs - 1) / 3600_000);
        const fineByHour = new Map<number, MinuteFleetTrafficBucket>();
        const fineMachineByHour = new Map<string, Map<number, HourlyMachineTrafficBucket>>();
        if (subtractFineSecondsInHour) {
            for (const [secEpoch, bucket] of fleetSecondTraffic) {
                const h = Math.floor(secEpoch / 3600);
                if (h < startHour || h > endHour) continue;
                let acc = fineByHour.get(h);
                if (!acc) {
                    acc = { aiUpBytes: 0, aiDownBytes: 0, syncRxBytes: 0, syncTxBytes: 0, requests: 0 };
                    fineByHour.set(h, acc);
                }
                acc.aiUpBytes += bucket.aiUpBytes;
                acc.aiDownBytes += bucket.aiDownBytes;
                acc.syncRxBytes += bucket.syncRxBytes;
                acc.syncTxBytes += bucket.syncTxBytes;
                acc.requests += bucket.requests;
            }
            for (const [machineId, secs] of machineSecondTraffic) {
                for (const [secEpoch, bucket] of secs) {
                    const h = Math.floor(secEpoch / 3600);
                    if (h < startHour || h > endHour) continue;
                    let hm = fineMachineByHour.get(machineId);
                    if (!hm) {
                        hm = new Map();
                        fineMachineByHour.set(machineId, hm);
                    }
                    let acc = hm.get(h);
                    if (!acc) {
                        acc = { aiUpBytes: 0, aiDownBytes: 0 };
                        hm.set(h, acc);
                    }
                    acc.aiUpBytes += bucket.aiUpBytes;
                    acc.aiDownBytes += bucket.aiDownBytes;
                }
            }
        }

        const hourTotals = new Map<number, MinuteFleetTrafficBucket>();
        for (const hours of hourlyLedger.values()) {
            for (const [hourEpoch, bucket] of hours) {
                if (hourEpoch < startHour || hourEpoch > endHour) continue;
                let acc = hourTotals.get(hourEpoch);
                if (!acc) {
                    acc = { aiUpBytes: 0, aiDownBytes: 0, syncRxBytes: 0, syncTxBytes: 0, requests: 0 };
                    hourTotals.set(hourEpoch, acc);
                }
                acc.aiUpBytes += bucket.aiUpBytes;
                acc.aiDownBytes += bucket.aiDownBytes;
                acc.syncRxBytes += bucket.syncRxBytes;
                acc.syncTxBytes += bucket.syncTxBytes;
                acc.requests += bucket.requests;
            }
        }

        const hourWeight = (hourEpoch: number): number => {
            const hStart = hourEpoch * 3600_000;
            const hEnd = hStart + 3600_000;
            const legacyCutoff = subtractFineSecondsInHour && fineRingStartedAtMs !== null && fineRingStartedAtMs > hStart && fineRingStartedAtMs < hEnd
                ? fineRingStartedAtMs
                : (hStart < now && now < hEnd ? Math.max(hStart + 1, now) : hEnd);
            if (hStart >= rangeStartMs && legacyCutoff <= rangeEndMs) return 1;
            const overlap = Math.max(0, Math.min(legacyCutoff, rangeEndMs) - Math.max(hStart, rangeStartMs));
            return overlap / Math.max(1, legacyCutoff - hStart);
        };

        let aiUp = 0;
        let aiDown = 0;
        let syncRx = 0;
        let syncTx = 0;
        let reqs = 0;
        for (const [hourEpoch, bucket] of hourTotals) {
            const sub = fineByHour.get(hourEpoch);
            const remUp = Math.max(0, bucket.aiUpBytes - (sub?.aiUpBytes ?? 0));
            const remDown = Math.max(0, bucket.aiDownBytes - (sub?.aiDownBytes ?? 0));
            const remRx = Math.max(0, bucket.syncRxBytes - (sub?.syncRxBytes ?? 0));
            const remTx = Math.max(0, bucket.syncTxBytes - (sub?.syncTxBytes ?? 0));
            const remReq = Math.max(0, bucket.requests - (sub?.requests ?? 0));
            const w = hourWeight(hourEpoch);
            if (w <= 0) continue;
            aiUp += w === 1 ? remUp : Math.round(remUp * w);
            aiDown += w === 1 ? remDown : Math.round(remDown * w);
            syncRx += w === 1 ? remRx : Math.round(remRx * w);
            syncTx += w === 1 ? remTx : Math.round(remTx * w);
            reqs += w === 1 ? remReq : Math.round(remReq * w);
        }

        const mTotals = new Map<string, { up: number; down: number }>();
        for (const [machineId, hours] of machineHourlyLedger) {
            let mUp = 0;
            let mDown = 0;
            const fineHm = fineMachineByHour.get(machineId);
            for (const [hourEpoch, bucket] of hours) {
                if (hourEpoch < startHour || hourEpoch > endHour) continue;
                const sub = fineHm?.get(hourEpoch);
                const remUp = Math.max(0, bucket.aiUpBytes - (sub?.aiUpBytes ?? 0));
                const remDown = Math.max(0, bucket.aiDownBytes - (sub?.aiDownBytes ?? 0));
                const w = hourWeight(hourEpoch);
                if (w <= 0) continue;
                mUp += w === 1 ? remUp : Math.round(remUp * w);
                mDown += w === 1 ? remDown : Math.round(remDown * w);
            }
            if (mUp > 0 || mDown > 0) mTotals.set(machineId, { up: mUp, down: mDown });
        }
        return { aiUp, aiDown, syncRx, syncTx, reqs, mTotals };
    };

    const fineRetentionFloorMs = (Math.floor(now / 1000) - SECOND_RING_RETENTION_SECONDS) * 1000;
    const fineCoverageStartMs = fineRingStartedAtMs !== null ? Math.max(fineRingStartedAtMs, fineRetentionFloorMs) : null;

    // Rolling <= 25h window with active fine-grained 1-second ring (seamlessly bridged to any pre-upgrade legacy hourly history)
    if (spanMs > 0 && spanMs <= 25 * 3600_000 && endMs >= now - 60_000 && fineCoverageStartMs !== null) {
        let aiUpBytes = 0;
        let aiDownBytes = 0;
        let syncRxBytes = 0;
        let syncTxBytes = 0;
        let requests = 0;
        const machineAcc = new Map<string, { up: number; down: number }>();
        const addMachine = (machineId: string, up: number, down: number) => {
            if (up <= 0 && down <= 0) return;
            const prev = machineAcc.get(machineId);
            if (prev) {
                prev.up += up;
                prev.down += down;
            } else {
                machineAcc.set(machineId, { up, down });
            }
        };

        const fineStart = Math.max(startMs, fineCoverageStartMs);
        if (fineStart <= endMs) {
            const sec = sumSecondsInRange(fineStart, endMs);
            aiUpBytes += sec.aiUp;
            aiDownBytes += sec.aiDown;
            syncRxBytes += sec.syncRx;
            syncTxBytes += sec.syncTx;
            requests += sec.reqs;
            for (const [mid, vals] of sec.mTotals) addMachine(mid, vals.up, vals.down);
        }

        // Only bridge pre-upgrade legacy hourly history that predates fineRingStartedAtMs
        if (fineRingStartedAtMs !== null && fineRingStartedAtMs > 0 && startMs < fineRingStartedAtMs) {
            const legacyEnd = Math.min(endMs, fineRingStartedAtMs);
            if (legacyEnd > startMs) {
                const legacy = sumLegacyHourlyPortion(startMs, legacyEnd, true);
                aiUpBytes += legacy.aiUp;
                aiDownBytes += legacy.aiDown;
                syncRxBytes += legacy.syncRx;
                syncTxBytes += legacy.syncTx;
                requests += legacy.reqs;
                for (const [mid, vals] of legacy.mTotals) addMachine(mid, vals.up, vals.down);
            }
        }

        for (const [machineId, vals] of machineAcc) {
            byMachine[machineId] = { aiUpBytes: vals.up, aiDownBytes: vals.down, aiTotalBytes: vals.up + vals.down };
        }
        const aiTotalBytes = aiUpBytes + aiDownBytes;
        return {
            aiUpBytes,
            aiDownBytes,
            aiTotalBytes,
            syncRxBytes,
            syncTxBytes,
            totalBytes: aiTotalBytes + syncRxBytes + syncTxBytes,
            requests,
            byMachine,
        };
    }

    // Multi-day window or legacy pre-fine-ring ledger fallback
    const legacy = sumLegacyHourlyPortion(startMs, endMs, false);
    for (const [machineId, vals] of legacy.mTotals) {
        byMachine[machineId] = { aiUpBytes: vals.up, aiDownBytes: vals.down, aiTotalBytes: vals.up + vals.down };
    }
    const aiTotalBytes = legacy.aiUp + legacy.aiDown;
    return {
        aiUpBytes: legacy.aiUp,
        aiDownBytes: legacy.aiDown,
        aiTotalBytes,
        syncRxBytes: legacy.syncRx,
        syncTxBytes: legacy.syncTx,
        totalBytes: aiTotalBytes + legacy.syncRx + legacy.syncTx,
        requests: legacy.reqs,
        byMachine,
    };
}

/**
 * Query exact 1-second rolling per-account traffic within [startMs, endMs] (for 1h/24h live telemetry),
 * blending pre-upgrade legacy hourly buckets strictly before `fineRingStartedAtMs` without window bleed.
 */
export function queryAccountRollingTrafficRange(
    accountId: string,
    startMs: number,
    endMs: number,
    now = Date.now(),
): { aiUpBytes: number; aiDownBytes: number; aiTotalBytes: number; syncRxBytes: number; syncTxBytes: number; totalBytes: number; requests: number } {
    ensureLedgerLoaded();
    pruneMinuteRings(now);
    const spanMs = Math.max(0, endMs - startMs);
    const accountSecs = accountSecondTraffic.get(accountId);
    const accountHours = hourlyLedger.get(accountId);

    const sumLegacyHourly = (rangeStartMs: number, rangeEndMs: number, subtractFine: boolean) => {
        if (!accountHours || rangeEndMs <= rangeStartMs) {
            return { aiUp: 0, aiDown: 0, syncRx: 0, syncTx: 0, reqs: 0 };
        }
        const startHour = Math.floor(rangeStartMs / 3600_000);
        const endHour = Math.floor(Math.max(rangeStartMs, rangeEndMs - 1) / 3600_000);
        const fineByHour = new Map<number, MinuteFleetTrafficBucket>();
        if (subtractFine && accountSecs) {
            for (const [secEpoch, bucket] of accountSecs) {
                const h = Math.floor(secEpoch / 3600);
                if (h < startHour || h > endHour) continue;
                let acc = fineByHour.get(h);
                if (!acc) {
                    acc = { aiUpBytes: 0, aiDownBytes: 0, syncRxBytes: 0, syncTxBytes: 0, requests: 0 };
                    fineByHour.set(h, acc);
                }
                acc.aiUpBytes += bucket.aiUpBytes;
                acc.aiDownBytes += bucket.aiDownBytes;
                acc.syncRxBytes += bucket.syncRxBytes;
                acc.syncTxBytes += bucket.syncTxBytes;
                acc.requests += bucket.requests;
            }
        }
        let aiUp = 0, aiDown = 0, syncRx = 0, syncTx = 0, reqs = 0;
        for (const [hourEpoch, bucket] of accountHours) {
            if (hourEpoch < startHour || hourEpoch > endHour) continue;
            const hourStartMs = hourEpoch * 3600_000;
            const hourEndMs = hourStartMs + 3600_000;
            const overlapStart = Math.max(rangeStartMs, hourStartMs);
            const overlapEnd = Math.min(rangeEndMs, hourEndMs);
            if (overlapEnd <= overlapStart) continue;
            const weight = (overlapEnd - overlapStart) / 3600_000;
            const fine = subtractFine ? fineByHour.get(hourEpoch) : undefined;
            const remAiUp = Math.max(0, bucket.aiUpBytes - (fine?.aiUpBytes ?? 0));
            const remAiDown = Math.max(0, bucket.aiDownBytes - (fine?.aiDownBytes ?? 0));
            const remSyncRx = Math.max(0, bucket.syncRxBytes - (fine?.syncRxBytes ?? 0));
            const remSyncTx = Math.max(0, bucket.syncTxBytes - (fine?.syncTxBytes ?? 0));
            const remReqs = Math.max(0, bucket.requests - (fine?.requests ?? 0));
            aiUp += Math.round(remAiUp * weight);
            aiDown += Math.round(remAiDown * weight);
            syncRx += Math.round(remSyncRx * weight);
            syncTx += Math.round(remSyncTx * weight);
            reqs += Math.round(remReqs * weight);
        }
        return { aiUp, aiDown, syncRx, syncTx, reqs };
    };

    if (spanMs > 0 && spanMs <= 24 * 3600_000 + 1_000 && accountFineRingStartedAtMs !== null) {
        const fineBoundary = Math.max(startMs, accountFineRingStartedAtMs);
        let aiUpBytes = 0, aiDownBytes = 0, syncRxBytes = 0, syncTxBytes = 0, requests = 0;
        if (accountSecs && endMs >= fineBoundary) {
            const startSec = Math.ceil(fineBoundary / 1000);
            const endSec = Math.floor(endMs / 1000);
            for (const [secEpoch, bucket] of accountSecs) {
                if (secEpoch < startSec || secEpoch > endSec) continue;
                aiUpBytes += bucket.aiUpBytes;
                aiDownBytes += bucket.aiDownBytes;
                syncRxBytes += bucket.syncRxBytes;
                syncTxBytes += bucket.syncTxBytes;
                requests += bucket.requests;
            }
        }
        if (startMs < accountFineRingStartedAtMs) {
            const legacy = sumLegacyHourly(startMs, Math.min(endMs, accountFineRingStartedAtMs), true);
            aiUpBytes += legacy.aiUp;
            aiDownBytes += legacy.aiDown;
            syncRxBytes += legacy.syncRx;
            syncTxBytes += legacy.syncTx;
            requests += legacy.reqs;
        }
        const aiTotalBytes = aiUpBytes + aiDownBytes;
        return { aiUpBytes, aiDownBytes, aiTotalBytes, syncRxBytes, syncTxBytes, totalBytes: aiTotalBytes + syncRxBytes + syncTxBytes, requests };
    }

    const legacy = sumLegacyHourly(startMs, endMs, false);
    const aiTotalBytes = legacy.aiUp + legacy.aiDown;
    return {
        aiUpBytes: legacy.aiUp,
        aiDownBytes: legacy.aiDown,
        aiTotalBytes,
        syncRxBytes: legacy.syncRx,
        syncTxBytes: legacy.syncTx,
        totalBytes: aiTotalBytes + legacy.syncRx + legacy.syncTx,
        requests: legacy.reqs,
    };
}

/**
 * Query persisted per-account AI outbound & Yulor sync traffic strictly within [startMs, endMs).
 */
export function queryAccountTrafficRange(
    accountId: string,
    startMs: number,
    endMs: number,
): AccountTrafficRangeSummary {
    ensureLedgerLoaded();
    const startHour = Math.floor(startMs / 3600_000);
    const endHour = Math.floor(Math.max(startMs, endMs - 1) / 3600_000);

    let aiUpBytes = 0;
    let aiDownBytes = 0;
    let syncRxBytes = 0;
    let syncTxBytes = 0;
    let requests = 0;
    let peakRequestsPerHour = 0;
    const aiByProvider: Record<string, { up: number; down: number }> = {};
    const measuredAiHours = new Set<number>();

    const accountMap = hourlyLedger.get(accountId);
    if (accountMap) {
        for (const [hourEpoch, bucket] of accountMap) {
            if (hourEpoch < startHour || hourEpoch > endHour) continue;
            aiUpBytes += bucket.aiUpBytes;
            aiDownBytes += bucket.aiDownBytes;
            syncRxBytes += bucket.syncRxBytes;
            syncTxBytes += bucket.syncTxBytes;
            requests += bucket.requests;
            if (bucket.requests > peakRequestsPerHour) {
                peakRequestsPerHour = bucket.requests;
            }
            if (bucket.aiUpBytes > 0 || bucket.aiDownBytes > 0) {
                measuredAiHours.add(hourEpoch);
            }
            for (const [provider, counts] of Object.entries(bucket.aiByProvider)) {
                if (!counts) continue;
                const agg = aiByProvider[provider] ?? { up: 0, down: 0 };
                agg.up += counts.up;
                agg.down += counts.down;
                aiByProvider[provider] = agg;
            }
        }
    }

    return {
        aiUpBytes,
        aiDownBytes,
        aiTotalBytes: aiUpBytes + aiDownBytes,
        aiByProvider,
        measuredAiHours,
        syncRxBytes,
        syncTxBytes,
        requests,
        peakRequestsPerHour,
    };
}

export function getUserTelemetrySnapshot(accountId: string, now = Date.now()): UserTelemetrySnapshot {
    pruneStaleMemory(now);
    let activeSessionCount = 0;
    let liveMemoryBytes = 0;
    const onlineSessionIds = new Set<string>();
    let runningConcurrency = 0;
    for (const sample of sessionMemory.values()) {
        if (sample.accountId === accountId) {
            activeSessionCount += 1;
            liveMemoryBytes += sample.rssBytes;
            onlineSessionIds.add(sample.sessionId);
        }
    }
    for (const sample of sessionActivity.values()) {
        if (sample.accountId === accountId) {
            onlineSessionIds.add(sample.sessionId);
            if (sample.thinking) {
                runningConcurrency += 1;
            }
        }
    }
    const onlineSessionCount = onlineSessionIds.size;
    const bucket = accountBuckets.get(accountId);
    if (!bucket) {
        return {
            accountId,
            activeSessionCount,
            onlineSessionCount,
            runningConcurrency,
            liveMemoryBytes,
            peakMemoryBytes: liveMemoryBytes,
            rxBytes: 0,
            txBytes: 0,
            liveRequestCount: 0,
            requestsLastHour: 0,
            peakRequestsPerHour: 0,
        };
    }

    const hourAgo = now - 3600_000;
    const cutoff = now - REQUEST_WINDOW_MS;
    const hourlyCounts = new Map<number, number>();
    let requestsLastHour = 0;
    for (const ts of bucket.requestTimestamps) {
        if (ts < cutoff) continue;
        if (ts >= hourAgo) requestsLastHour += 1;
        const hourKey = Math.floor(ts / 3600_000);
        hourlyCounts.set(hourKey, (hourlyCounts.get(hourKey) ?? 0) + 1);
    }
    let peakRequestsPerHour = 0;
    for (const c of hourlyCounts.values()) {
        if (c > peakRequestsPerHour) peakRequestsPerHour = c;
    }

    return {
        accountId,
        activeSessionCount,
        onlineSessionCount,
        runningConcurrency,
        liveMemoryBytes,
        peakMemoryBytes: Math.max(bucket.peakMemoryBytes, liveMemoryBytes),
        rxBytes: bucket.rxBytes,
        txBytes: bucket.txBytes,
        liveRequestCount: bucket.totalRequests,
        requestsLastHour,
        peakRequestsPerHour,
    };
}

export function getLiveSessionRuntimeState(
    sessionId: string,
    now = Date.now(),
): { thinking: boolean; online: boolean; rssBytes: number } {
    const act = sessionActivity.get(sessionId);
    const mem = sessionMemory.get(sessionId);
    const actFresh = Boolean(act && now - act.updatedAt <= SESSION_MEMORY_TTL_MS);
    const memFresh = Boolean(mem && now - mem.updatedAt <= SESSION_MEMORY_TTL_MS);
    return {
        thinking: Boolean(actFresh && act?.thinking),
        online: actFresh || memFresh,
        rssBytes: memFresh && mem ? mem.rssBytes : 0,
    };
}

export function resetUserTelemetryForTests(): void {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    flushGeneration += 1;
    sessionMemory.clear();
    sessionActivity.clear();
    accountBuckets.clear();
    hourlyLedger.clear();
    machineHourlyLedger.clear();
    fleetSecondTraffic.clear();
    machineSecondTraffic.clear();
    accountSecondTraffic.clear();
    fineRingStartedAtMs = null;
    loadedLegacyHourlyWithoutFineRing = false;
    accountFineRingStartedAtMs = null;
    loadedLegacyHourlyWithoutAccountFineRing = false;
    loadedLedgerPath = null;
    ledgerDirty = false;
    dirtyVersion = 0;
}
