import { readFile, statfs } from 'node:fs/promises';
import os from 'node:os';

export type ServerHealthStatus = 'ok' | 'busy' | 'tight';

export interface ControlPlaneServerHealth {
    status: ServerHealthStatus;
    capturedAt: number;
    hostname: string;
    platform: string;
    arch: string;
    nodeVersion: string;
    processUptimeSeconds: number;
    hostUptimeSeconds: number;
    cpu: {
        cores: number;
        load1m: number;
        load5m: number;
        load15m: number;
        loadPct: number;
    };
    memory: {
        totalGb: number;
        availableGb: number;
        usedGb: number;
        availablePct: number;
        processRssMb: number;
        swapTotalGb: number;
        swapUsedGb: number;
        source: 'cgroup' | 'proc_meminfo' | 'os';
    };
    disk: {
        totalGb: number;
        availableGb: number;
        usedGb: number;
        usedPct: number;
    } | null;
    database: {
        ok: boolean;
        latencyMs: number | null;
    };
}

const BYTES_PER_GB = 1024 * 1024 * 1024;
const BYTES_PER_MB = 1024 * 1024;

function round1(value: number): number {
    return Math.round(value * 10) / 10;
}

function round2(value: number): number {
    return Math.round(value * 100) / 100;
}

export function parseLinuxMeminfo(raw: string): {
    totalBytes: number;
    availableBytes: number;
    swapTotalBytes: number;
    swapFreeBytes: number;
} | null {
    const readKb = (key: string): number | null => {
        const m = new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm').exec(raw);
        if (!m?.[1]) return null;
        const n = Number(m[1]);
        return Number.isFinite(n) && n >= 0 ? n * 1024 : null;
    };
    const totalBytes = readKb('MemTotal');
    if (!totalBytes || totalBytes <= 0) return null;
    const availableBytes = readKb('MemAvailable') ?? readKb('MemFree') ?? 0;
    const swapTotalBytes = readKb('SwapTotal') ?? 0;
    const swapFreeBytes = readKb('SwapFree') ?? swapTotalBytes;
    return {
        totalBytes,
        availableBytes: Math.min(totalBytes, availableBytes),
        swapTotalBytes,
        swapFreeBytes: Math.min(swapTotalBytes, swapFreeBytes),
    };
}

export function parseCgroupInactiveFileBytes(raw: string): number {
    const match = /^inactive_file\s+(\d+)$/m.exec(raw);
    if (!match?.[1]) return 0;
    const n = Number(match[1]);
    return Number.isFinite(n) && n >= 0 ? n : 0;
}

async function readLinuxMemoryStats(): Promise<{
    totalBytes: number;
    availableBytes: number;
    swapTotalBytes: number;
    swapUsedBytes: number;
    source: 'cgroup' | 'proc_meminfo' | 'os';
}> {
    let hostTotal = os.totalmem();
    let hostAvail = os.freemem();
    let swapTotal = 0;
    let swapUsed = 0;
    let source: 'cgroup' | 'proc_meminfo' | 'os' = 'os';

    if (process.platform === 'linux') {
        try {
            const rawMeminfo = await readFile('/proc/meminfo', 'utf8');
            const parsed = parseLinuxMeminfo(rawMeminfo);
            if (parsed) {
                hostTotal = parsed.totalBytes;
                hostAvail = parsed.availableBytes;
                swapTotal = parsed.swapTotalBytes;
                swapUsed = Math.max(0, parsed.swapTotalBytes - parsed.swapFreeBytes);
                source = 'proc_meminfo';
            }
        } catch {
            // Fall back to os.totalmem()/freemem()
        }

        // Respect cgroup v2 hard memory cap when smaller than host RAM, subtracting
        // reclaimable inactive_file page cache so cache-heavy containers do not read as tight.
        try {
            const [maxRaw, curRaw, statRaw] = await Promise.all([
                readFile('/sys/fs/cgroup/memory.max', 'utf8'),
                readFile('/sys/fs/cgroup/memory.current', 'utf8'),
                readFile('/sys/fs/cgroup/memory.stat', 'utf8').catch(() => ''),
            ]);
            const maxTrim = maxRaw.trim();
            if (maxTrim !== 'max' && /^\d+$/.test(maxTrim)) {
                const limitBytes = Number(maxTrim);
                const curBytes = Number(curRaw.trim());
                if (Number.isFinite(limitBytes) && limitBytes > 0 && limitBytes < hostTotal && Number.isFinite(curBytes) && curBytes >= 0) {
                    const reclaimableBytes = statRaw ? parseCgroupInactiveFileBytes(statRaw) : 0;
                    const effectiveUsedBytes = Math.max(0, curBytes - reclaimableBytes);
                    const cgroupAvail = Math.max(0, limitBytes - effectiveUsedBytes);
                    return {
                        totalBytes: limitBytes,
                        availableBytes: Math.min(cgroupAvail, hostAvail),
                        swapTotalBytes: swapTotal,
                        swapUsedBytes: swapUsed,
                        source: 'cgroup',
                    };
                }
            }
        } catch {
            // Not inside a bounded cgroup v2 container
        }
    }

    return {
        totalBytes: hostTotal,
        availableBytes: Math.min(hostTotal, Math.max(0, hostAvail)),
        swapTotalBytes: swapTotal,
        swapUsedBytes: swapUsed,
        source,
    };
}

async function readDiskStats(targetPath: string): Promise<ControlPlaneServerHealth['disk']> {
    try {
        const st = await statfs(targetPath);
        const blockSize = Number(st.bsize);
        const totalBytes = Number(st.blocks) * blockSize;
        const freeBytes = Number(st.bfree) * blockSize;
        const availBytes = Number(st.bavail) * blockSize;
        if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
        const usedBytes = Math.max(0, totalBytes - freeBytes);
        const usedPct = Math.min(100, Math.max(0, round1((usedBytes / totalBytes) * 100)));
        return {
            totalGb: round1(totalBytes / BYTES_PER_GB),
            availableGb: round1(Math.max(0, availBytes) / BYTES_PER_GB),
            usedGb: round1(usedBytes / BYTES_PER_GB),
            usedPct,
        };
    } catch {
        return null;
    }
}

export function classifyServerHealthStatus(input: {
    dbOk: boolean;
    memAvailablePct: number;
    diskUsedPct: number | null;
    loadPct: number;
}): ServerHealthStatus {
    if (!input.dbOk) return 'tight';
    if (input.memAvailablePct < 12) return 'tight';
    if (input.diskUsedPct !== null && input.diskUsedPct >= 90) return 'tight';
    if (input.memAvailablePct < 25) return 'busy';
    if (input.diskUsedPct !== null && input.diskUsedPct >= 80) return 'busy';
    if (input.loadPct >= 85) return 'busy';
    return 'ok';
}

export async function collectControlPlaneServerHealth(opts: {
    pingDatabase: () => Promise<void>;
    dataDir?: string;
    dbTimeoutMs?: number;
}): Promise<ControlPlaneServerHealth> {
    const startedDb = Date.now();
    const dbTimeoutMs = opts.dbTimeoutMs ?? 3_000;
    const dbProbePromise = (async (): Promise<{ ok: boolean; latencyMs: number | null }> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                opts.pingDatabase(),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error('db_ping_timeout')), dbTimeoutMs);
                    timer.unref?.();
                }),
            ]);
            return { ok: true, latencyMs: Math.max(0, Date.now() - startedDb) };
        } catch {
            return { ok: false, latencyMs: null };
        } finally {
            if (timer) clearTimeout(timer);
        }
    })();

    const diskPath = opts.dataDir?.trim() || process.env.DATA_DIR?.trim() || process.cwd();
    const [mem, disk, database] = await Promise.all([
        readLinuxMemoryStats(),
        readDiskStats(diskPath),
        dbProbePromise,
    ]);

    const cores = Math.max(1, os.cpus()?.length || 1);
    const [load1mRaw, load5mRaw, load15mRaw] = os.loadavg();
    const load1m = round2(Number.isFinite(load1mRaw) ? load1mRaw : 0);
    const load5m = round2(Number.isFinite(load5mRaw) ? load5mRaw : 0);
    const load15m = round2(Number.isFinite(load15mRaw) ? load15mRaw : 0);
    const loadPct = Math.min(999, Math.max(0, Math.round((load1m / cores) * 100)));

    const totalGb = round2(mem.totalBytes / BYTES_PER_GB);
    const availableGb = round2(mem.availableBytes / BYTES_PER_GB);
    const usedGb = round2(Math.max(0, mem.totalBytes - mem.availableBytes) / BYTES_PER_GB);
    const availablePct = mem.totalBytes > 0
        ? Math.min(100, Math.max(0, round1((mem.availableBytes / mem.totalBytes) * 100)))
        : 0;
    const processRssMb = Math.round(process.memoryUsage().rss / BYTES_PER_MB);

    const status = classifyServerHealthStatus({
        dbOk: database.ok,
        memAvailablePct: availablePct,
        diskUsedPct: disk?.usedPct ?? null,
        loadPct,
    });

    return {
        status,
        capturedAt: Date.now(),
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        processUptimeSeconds: Math.max(0, Math.floor(process.uptime())),
        hostUptimeSeconds: Math.max(0, Math.floor(os.uptime())),
        cpu: {
            cores,
            load1m,
            load5m,
            load15m,
            loadPct,
        },
        memory: {
            totalGb,
            availableGb,
            usedGb,
            availablePct,
            processRssMb,
            swapTotalGb: round2(mem.swapTotalBytes / BYTES_PER_GB),
            swapUsedGb: round2(mem.swapUsedBytes / BYTES_PER_GB),
            source: mem.source,
        },
        disk,
        database,
    };
}
