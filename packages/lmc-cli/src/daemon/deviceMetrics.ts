import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DeviceDiskMetric, DeviceMetricsSnapshot, DeviceTemperatureReading } from 'lmc-wire';

const execFileAsync = promisify(execFile);

const CACHE_TTL_MS = 5_000;
const CPU_SAMPLE_MS = 140;

function round1(value: number): number {
    return Math.round(value * 10) / 10;
}

function clampPct(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(100, round1(value)));
}

async function runCmd(cmd: string, args: string[], timeoutMs = 3_000): Promise<string | null> {
    try {
        const { stdout } = await execFileAsync(cmd, args, {
            timeout: timeoutMs,
            windowsHide: true,
            maxBuffer: 512 * 1024,
        });
        return typeof stdout === 'string' ? stdout : String(stdout);
    } catch {
        return null;
    }
}

export function computeCpuUsagePercent(
    start: readonly os.CpuInfo[],
    end: readonly os.CpuInfo[],
): number | null {
    if (!start.length || start.length !== end.length) return null;
    let idleDelta = 0;
    let totalDelta = 0;
    for (let i = 0; i < start.length; i += 1) {
        const a = start[i].times;
        const b = end[i].times;
        const aTotal = a.user + a.nice + a.sys + a.idle + a.irq;
        const bTotal = b.user + b.nice + b.sys + b.idle + b.irq;
        const dt = bTotal - aTotal;
        const di = b.idle - a.idle;
        if (dt > 0) {
            totalDelta += dt;
            idleDelta += Math.max(0, di);
        }
    }
    if (totalDelta <= 0) return null;
    return clampPct(((totalDelta - idleDelta) / totalDelta) * 100);
}

async function sampleCpuUsagePercent(): Promise<number | null> {
    const start = os.cpus();
    if (!start.length) return null;
    await new Promise((resolve) => setTimeout(resolve, CPU_SAMPLE_MS));
    const end = os.cpus();
    return computeCpuUsagePercent(start, end);
}

export function parseLinuxMeminfo(raw: string): { totalBytes: number; usedBytes: number; freeBytes: number; usagePercent: number } | null {
    let totalKb: number | null = null;
    let availKb: number | null = null;
    let freeKb: number | null = null;
    for (const line of raw.split('\n')) {
        const match = /^([A-Za-z0-9_()]+):\s+(\d+)\s+kB/.exec(line.trim());
        if (!match) continue;
        const key = match[1];
        const val = Number(match[2]);
        if (!Number.isFinite(val)) continue;
        if (key === 'MemTotal') totalKb = val;
        else if (key === 'MemAvailable') availKb = val;
        else if (key === 'MemFree') freeKb = val;
    }
    if (!totalKb || totalKb <= 0) return null;
    const effectiveFreeKb = availKb ?? freeKb ?? 0;
    const totalBytes = totalKb * 1024;
    const freeBytes = Math.min(totalBytes, Math.max(0, effectiveFreeKb * 1024));
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    return {
        totalBytes,
        usedBytes,
        freeBytes,
        usagePercent: clampPct((usedBytes / totalBytes) * 100),
    };
}

export function parseDarwinVmStat(raw: string, totalBytes: number): { totalBytes: number; usedBytes: number; freeBytes: number; usagePercent: number } | null {
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
    const pageSizeMatch = /page size of (\d+) bytes/i.exec(raw);
    const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 16384;
    if (!Number.isFinite(pageSize) || pageSize <= 0) return null;
    const readPages = (label: string): number => {
        const re = new RegExp(`^${label}:\\s+(\\d+)\\.?`, 'm');
        const m = re.exec(raw);
        return m ? Number(m[1]) : 0;
    };
    const active = readPages('Pages active');
    const wired = readPages('Pages wired down');
    const compressed = readPages('Pages occupied by compressor');
    const usedBytes = Math.min(totalBytes, Math.max(0, (active + wired + compressed) * pageSize));
    if (usedBytes <= 0) return null;
    const freeBytes = Math.max(0, totalBytes - usedBytes);
    return {
        totalBytes,
        usedBytes,
        freeBytes,
        usagePercent: clampPct((usedBytes / totalBytes) * 100),
    };
}

async function readMemoryMetric(platform: NodeJS.Platform): Promise<DeviceMetricsSnapshot['memory']> {
    const totalBytes = os.totalmem();
    if (platform === 'linux') {
        try {
            const raw = await readFile('/proc/meminfo', 'utf8');
            const parsed = parseLinuxMeminfo(raw);
            if (parsed) return parsed;
        } catch {
            // fall through to os.freemem
        }
    } else if (platform === 'darwin') {
        const raw = await runCmd('vm_stat', [], 2_000);
        if (raw) {
            const parsed = parseDarwinVmStat(raw, totalBytes);
            if (parsed) return parsed;
        }
    }
    const freeBytes = Math.min(totalBytes, Math.max(0, os.freemem()));
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    return {
        totalBytes,
        usedBytes,
        freeBytes,
        usagePercent: totalBytes > 0 ? clampPct((usedBytes / totalBytes) * 100) : 0,
    };
}

const SKIP_UNIX_MOUNTS = [
    '/dev',
    '/proc',
    '/sys',
    '/run',
    '/snap',
    '/boot/efi',
    '/System/Volumes/VM',
    '/System/Volumes/Preboot',
    '/System/Volumes/Update',
    '/System/Volumes/xarts',
    '/System/Volumes/iSCPreboot',
    '/System/Volumes/Hardware',
    '/System/Volumes/Recovery',
];

function shouldSkipUnixMount(mount: string, fsName: string): boolean {
    if (!mount.startsWith('/')) return true;
    const lowerFs = fsName.toLowerCase();
    if (
        lowerFs === 'tmpfs'
        || lowerFs === 'devtmpfs'
        || lowerFs === 'devfs'
        || lowerFs === 'map'
        || lowerFs === 'overlay'
        || lowerFs === 'squashfs'
        || lowerFs.startsWith('map ')
    ) {
        return true;
    }
    if (mount.startsWith('/var/lib/docker/') || mount.startsWith('/snap/') || mount.startsWith('/run/')) {
        return true;
    }
    return SKIP_UNIX_MOUNTS.some((prefix) => mount === prefix || mount.startsWith(`${prefix}/`));
}

export function parseUnixDfOutput(raw: string, platform: 'darwin' | 'linux'): DeviceDiskMetric[] {
    const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    const seenMounts = new Set<string>();
    const results: DeviceDiskMetric[] = [];
    for (let i = 1; i < lines.length; i += 1) {
        const line = lines[i];
        // POSIX df -kP: Filesystem 1024-blocks Used Available Capacity Mounted on
        const match = /^(\S+(?:\s+\S+)*?)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(\/.*)$/.exec(line);
        if (!match) continue;
        const fsName = match[1].trim();
        const totalKb = Number(match[2]);
        const usedKb = Number(match[3]);
        const availKb = Number(match[4]);
        let mount = match[6].trim();
        if (platform === 'darwin' && mount === '/System/Volumes/Data') {
            mount = '/';
        }
        if (shouldSkipUnixMount(mount, fsName)) continue;
        if (totalKb < 512 * 1024) continue; // skip tiny < 512MB pseudo mounts
        const totalBytes = totalKb * 1024;
        const availableBytes = Math.min(totalBytes, Math.max(0, availKb * 1024));
        // On APFS / ext4 with reserved blocks, total - available reflects real user-visible occupancy
        const usedBytes = platform === 'darwin'
            ? Math.max(0, totalBytes - availableBytes)
            : Math.min(totalBytes, Math.max(0, usedKb * 1024));
        const usagePercent = totalBytes > 0 ? clampPct((usedBytes / totalBytes) * 100) : 0;
        if (seenMounts.has(mount)) {
            // Prefer /System/Volumes/Data (mapped to '/') over sealed APFS root snapshot on macOS
            if (platform === 'darwin' && mount === '/' && match[6].trim() === '/System/Volumes/Data') {
                const idx = results.findIndex((r) => r.mount === '/');
                if (idx >= 0) results[idx] = { mount, totalBytes, usedBytes, availableBytes, usagePercent };
            }
            continue;
        }
        seenMounts.add(mount);
        results.push({ mount, totalBytes, usedBytes, availableBytes, usagePercent });
    }
    results.sort((a, b) => {
        if (a.mount === '/') return -1;
        if (b.mount === '/') return 1;
        return b.totalBytes - a.totalBytes;
    });
    return results.slice(0, 8);
}

export function parseWindowsDiskJson(raw: string): DeviceDiskMetric[] {
    try {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
        const results: DeviceDiskMetric[] = [];
        for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            const mount = typeof item.DeviceID === 'string' ? item.DeviceID.trim() : '';
            const totalBytes = Number(item.Size);
            const availableBytes = Number(item.FreeSpace);
            if (!mount || !Number.isFinite(totalBytes) || totalBytes <= 0) continue;
            const safeAvail = Number.isFinite(availableBytes) ? Math.min(totalBytes, Math.max(0, availableBytes)) : 0;
            const usedBytes = Math.max(0, totalBytes - safeAvail);
            results.push({
                mount,
                fsType: typeof item.FileSystem === 'string' ? item.FileSystem.trim().slice(0, 40) : undefined,
                totalBytes,
                usedBytes,
                availableBytes: safeAvail,
                usagePercent: clampPct((usedBytes / totalBytes) * 100),
            });
        }
        results.sort((a, b) => a.mount.localeCompare(b.mount));
        return results.slice(0, 8);
    } catch {
        return [];
    }
}

async function readDiskMetrics(platform: NodeJS.Platform): Promise<DeviceDiskMetric[]> {
    if (platform === 'win32') {
        const raw = await runCmd(
            'powershell.exe',
            [
                '-NoProfile',
                '-Command',
                'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,FileSystem,Size,FreeSpace | ConvertTo-Json -Compress',
            ],
            4_000,
        );
        return raw ? parseWindowsDiskJson(raw) : [];
    }
    const raw = await runCmd('df', ['-kP'], 3_000);
    if (!raw) return [];
    return parseUnixDfOutput(raw, platform === 'darwin' ? 'darwin' : 'linux');
}

function classifyLinuxThermal(name: string): { label: string; kind: DeviceTemperatureReading['kind']; priority: number } {
    const lower = name.toLowerCase();
    if (lower.includes('x86_pkg_temp') || lower.includes('package') || lower.includes('tctl') || lower.includes('tdie') || lower.includes('coretemp') || lower.includes('k10temp') || lower.includes('cpu')) {
        return { label: 'CPU', kind: 'cpu', priority: 1 };
    }
    if (lower.includes('nvme') || lower.includes('drivetemp') || lower.includes('ssd')) {
        return { label: 'NVMe / 磁盘', kind: 'disk', priority: 2 };
    }
    if (lower.includes('amdgpu') || lower.includes('nvidia') || lower.includes('nouveau') || lower.includes('gpu')) {
        return { label: 'GPU', kind: 'gpu', priority: 3 };
    }
    if (lower.includes('acpitz') || lower.includes('pch') || lower.includes('soc') || lower.includes('board')) {
        return { label: '主板 / 系统', kind: 'system', priority: 4 };
    }
    return { label: name.slice(0, 40), kind: 'system', priority: 5 };
}

async function readLinuxTemperatures(): Promise<{ temperatures: DeviceTemperatureReading[]; thermalState: DeviceMetricsSnapshot['thermalState'] }> {
    const candidates: Array<DeviceTemperatureReading & { priority: number }> = [];
    const seen = new Set<string>();

    // 1. /sys/class/thermal/thermal_zone*
    try {
        const entries = await readdir('/sys/class/thermal');
        for (const entry of entries) {
            if (!entry.startsWith('thermal_zone')) continue;
            const dir = path.join('/sys/class/thermal', entry);
            const [typeRaw, tempRaw] = await Promise.all([
                readFile(path.join(dir, 'type'), 'utf8').catch(() => ''),
                readFile(path.join(dir, 'temp'), 'utf8').catch(() => ''),
            ]);
            const milli = Number(tempRaw.trim());
            if (!Number.isFinite(milli)) continue;
            const celsius = round1(milli > 200 ? milli / 1000 : milli);
            if (celsius < -20 || celsius > 130) continue;
            const info = classifyLinuxThermal(typeRaw.trim() || entry);
            if (seen.has(info.label)) continue;
            seen.add(info.label);
            candidates.push({ label: info.label, celsius, kind: info.kind, priority: info.priority });
        }
    } catch {
        // ignore if thermal sysfs unavailable
    }

    // 2. /sys/class/hwmon/hwmon* (catches NVMe & AMD/Intel hwmon sensors)
    try {
        const hwmons = await readdir('/sys/class/hwmon');
        for (const hw of hwmons) {
            const dir = path.join('/sys/class/hwmon', hw);
            const hwName = (await readFile(path.join(dir, 'name'), 'utf8').catch(() => '')).trim();
            const files = await readdir(dir).catch(() => []);
            for (const f of files) {
                const m = /^temp(\d+)_input$/.exec(f);
                if (!m) continue;
                const idx = m[1];
                const [labelRaw, tempRaw] = await Promise.all([
                    readFile(path.join(dir, `temp${idx}_label`), 'utf8').catch(() => ''),
                    readFile(path.join(dir, f), 'utf8').catch(() => ''),
                ]);
                const milli = Number(tempRaw.trim());
                if (!Number.isFinite(milli)) continue;
                const celsius = round1(milli > 200 ? milli / 1000 : milli);
                if (celsius < -20 || celsius > 130) continue;
                const rawName = labelRaw.trim() || hwName || `${hw}-temp${idx}`;
                const info = classifyLinuxThermal(rawName);
                if (seen.has(info.label)) continue;
                seen.add(info.label);
                candidates.push({ label: info.label, celsius, kind: info.kind, priority: info.priority });
            }
        }
    } catch {
        // ignore
    }

    candidates.sort((a, b) => a.priority - b.priority || b.celsius - a.celsius);
    const temperatures: DeviceTemperatureReading[] = candidates.slice(0, 6).map(({ label, celsius, kind }) => ({
        label,
        celsius,
        kind,
    }));
    const maxCpu = temperatures.find((t) => t.kind === 'cpu')?.celsius ?? temperatures[0]?.celsius ?? null;
    const thermalState: DeviceMetricsSnapshot['thermalState'] = maxCpu === null
        ? null
        : maxCpu >= 85
            ? 'critical'
            : maxCpu >= 75
                ? 'serious'
                : maxCpu >= 65
                    ? 'fair'
                    : 'nominal';
    return { temperatures, thermalState };
}

async function readDarwinTemperatures(): Promise<{ temperatures: DeviceTemperatureReading[]; thermalState: DeviceMetricsSnapshot['thermalState'] }> {
    const temperatures: DeviceTemperatureReading[] = [];
    let thermalState: DeviceMetricsSnapshot['thermalState'] = null;

    // 1. Optional CPU temperature binary (smctemp or osx-cpu-temp)
    const smc = await runCmd('smctemp', ['-c'], 1_500);
    if (smc) {
        const val = Number(smc.trim());
        if (Number.isFinite(val) && val > 0 && val < 130) {
            temperatures.push({ label: 'CPU', celsius: round1(val), kind: 'cpu' });
        }
    } else {
        const osx = await runCmd('osx-cpu-temp', [], 1_500);
        const m = osx ? /([\d.]+)\s*°?C/i.exec(osx) : null;
        if (m) {
            const val = Number(m[1]);
            if (Number.isFinite(val) && val > 0 && val < 130) {
                temperatures.push({ label: 'CPU', celsius: round1(val), kind: 'cpu' });
            }
        }
    }

    // 2. Battery temperature on MacBooks via ioreg (zero sudo)
    const batt = await runCmd('ioreg', ['-rn', 'AppleSmartBattery'], 1_500);
    if (batt) {
        const m = /"Temperature"\s*=\s*(\d+)/.exec(batt);
        if (m) {
            const raw = Number(m[1]);
            // AppleSmartBattery Temperature is in centi-Kelvin (e.g. 3035 = 30.35°C on modern macOS, or ~30000 cK)
            const c = raw > 10_000 ? round1(raw / 100 - 273.15) : raw > 500 ? round1(raw / 100) : null;
            if (c !== null && c > 0 && c < 85) {
                temperatures.push({ label: '电池', celsius: c, kind: 'battery' });
            }
        }
    }

    // 3. macOS thermal pressure via pmset -g therm (zero sudo)
    const therm = await runCmd('pmset', ['-g', 'therm'], 1_500);
    if (therm) {
        const speedMatch = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(therm);
        const speedLimit = speedMatch ? Number(speedMatch[1]) : 100;
        if (therm.includes('No thermal warning level has been recorded') || speedLimit >= 95) {
            thermalState = 'nominal';
        } else if (speedLimit >= 75) {
            thermalState = 'fair';
        } else if (speedLimit >= 50) {
            thermalState = 'serious';
        } else {
            thermalState = 'critical';
        }
    }

    return { temperatures, thermalState };
}

async function readWindowsTemperatures(): Promise<{ temperatures: DeviceTemperatureReading[]; thermalState: DeviceMetricsSnapshot['thermalState'] }> {
    const raw = await runCmd(
        'powershell.exe',
        [
            '-NoProfile',
            '-Command',
            'Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object InstanceName,CurrentTemperature | ConvertTo-Json -Compress',
        ],
        3_000,
    );
    if (!raw || !raw.trim()) return { temperatures: [], thermalState: null };
    try {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
        const temperatures: DeviceTemperatureReading[] = [];
        for (let i = 0; i < list.length && temperatures.length < 4; i += 1) {
            const item = list[i];
            const dK = Number(item?.CurrentTemperature);
            if (!Number.isFinite(dK) || dK <= 0) continue;
            const celsius = round1(dK / 10 - 273.15);
            if (celsius < -20 || celsius > 130) continue;
            const name = typeof item?.InstanceName === 'string' && item.InstanceName.trim()
                ? `ACPI #${i + 1}`
                : `热区 #${i + 1}`;
            temperatures.push({ label: name, celsius, kind: 'system' });
        }
        const maxTemp = temperatures.reduce<number | null>((acc, t) => (acc === null ? t.celsius : Math.max(acc, t.celsius)), null);
        const thermalState: DeviceMetricsSnapshot['thermalState'] = maxTemp === null
            ? null
            : maxTemp >= 85
                ? 'critical'
                : maxTemp >= 75
                    ? 'serious'
                    : maxTemp >= 65
                        ? 'fair'
                        : 'nominal';
        return { temperatures, thermalState };
    } catch {
        return { temperatures: [], thermalState: null };
    }
}

export async function collectDeviceMetrics(): Promise<DeviceMetricsSnapshot> {
    const platform = process.platform;
    const normalizedPlatform: DeviceMetricsSnapshot['platform'] = platform === 'darwin' || platform === 'linux' || platform === 'win32'
        ? platform
        : 'other';
    const cpus = os.cpus();
    const cpuModel = (cpus[0]?.model || 'Unknown CPU').replace(/\s+/g, ' ').trim().slice(0, 120);

    const [usagePercent, memory, disks, therm] = await Promise.all([
        sampleCpuUsagePercent(),
        readMemoryMetric(platform),
        readDiskMetrics(platform),
        platform === 'linux'
            ? readLinuxTemperatures()
            : platform === 'darwin'
                ? readDarwinTemperatures()
                : platform === 'win32'
                    ? readWindowsTemperatures()
                    : Promise.resolve({ temperatures: [], thermalState: null }),
    ]);

    const rawLoad = os.loadavg();
    const loadAvg: [number, number, number] | null = platform === 'win32'
        ? null
        : [round1(rawLoad[0] ?? 0), round1(rawLoad[1] ?? 0), round1(rawLoad[2] ?? 0)];

    return {
        collectedAt: Date.now(),
        hostname: os.hostname().slice(0, 120),
        platform: normalizedPlatform,
        arch: os.arch().slice(0, 32),
        osRelease: os.release().slice(0, 80),
        uptimeSec: Math.max(0, Math.floor(os.uptime())),
        cpu: {
            model: cpuModel,
            cores: Math.max(1, cpus.length),
            usagePercent,
            loadAvg,
        },
        memory,
        disks,
        temperatures: therm.temperatures,
        thermalState: therm.thermalState,
    };
}

export function createDeviceMetricsHandler() {
    let cached: DeviceMetricsSnapshot | null = null;
    let inFlight: Promise<DeviceMetricsSnapshot> | null = null;

    return async (params: unknown): Promise<{ snapshot: DeviceMetricsSnapshot }> => {
        const req = (params && typeof params === 'object' ? params : {}) as { force?: boolean };
        const force = req.force === true;
        if (!force && cached && Date.now() - cached.collectedAt < CACHE_TTL_MS) {
            return { snapshot: cached };
        }
        if (!inFlight) {
            inFlight = collectDeviceMetrics()
                .then((snap) => {
                    cached = snap;
                    return snap;
                })
                .finally(() => {
                    inFlight = null;
                });
        }
        const snapshot = await inFlight;
        return { snapshot };
    };
}
