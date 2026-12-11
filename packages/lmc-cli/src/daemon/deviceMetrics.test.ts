import { describe, expect, it } from 'vitest';
import {
    computeCpuUsagePercent,
    parseDarwinVmStat,
    parseLinuxMeminfo,
    parseUnixDfOutput,
    parseWindowsDiskJson,
} from './deviceMetrics';

describe('deviceMetrics parsers', () => {
    it('computes accurate CPU usage percentage from start/end snapshots', () => {
        const start = [
            { model: 'M4', speed: 3000, times: { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 } },
            { model: 'M4', speed: 3000, times: { user: 200, nice: 0, sys: 50, idle: 750, irq: 0 } },
        ];
        const end = [
            { model: 'M4', speed: 3000, times: { user: 130, nice: 0, sys: 70, idle: 900, irq: 0 } },
            { model: 'M4', speed: 3000, times: { user: 230, nice: 0, sys: 70, idle: 800, irq: 0 } },
        ];
        // Each core: +50 busy, +50 idle => 50%
        expect(computeCpuUsagePercent(start, end)).toBe(50);
    });

    it('parses Linux /proc/meminfo using MemAvailable instead of raw MemFree', () => {
        const raw = [
            'MemTotal:       16384000 kB',
            'MemFree:         1000000 kB',
            'MemAvailable:    8192000 kB',
        ].join('\n');
        const mem = parseLinuxMeminfo(raw);
        expect(mem).not.toBeNull();
        expect(mem!.usagePercent).toBe(50);
        expect(mem!.totalBytes).toBe(16384000 * 1024);
    });

    it('parses macOS vm_stat active + wired + compressed memory', () => {
        const raw = [
            'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
            'Pages free:                               100000.',
            'Pages active:                             262144.',
            'Pages inactive:                           200000.',
            'Pages wired down:                         131072.',
            'Pages occupied by compressor:             131072.',
        ].join('\n');
        const totalBytes = 16 * 1024 * 1024 * 1024; // 16 GiB
        const mem = parseDarwinVmStat(raw, totalBytes);
        expect(mem).not.toBeNull();
        // (262144 + 131072 + 131072) * 16384 = 8 GiB => 50%
        expect(mem!.usagePercent).toBe(50);
    });

    it('parses Unix df -kP output and filters pseudo mounts', () => {
        const raw = [
            'Filesystem     1024-blocks      Used Available Capacity Mounted on',
            '/dev/nvme0n1p2   950000000 100000000 800000000      12% /',
            'tmpfs              8000000      1000   7999000       1% /run',
            '/dev/sda1       3900000000 500000000 3400000000     13% /data',
        ].join('\n');
        const disks = parseUnixDfOutput(raw, 'linux');
        expect(disks.map((d) => d.mount)).toEqual(['/', '/data']);
        expect(disks[0].totalBytes).toBe(950000000 * 1024);
    });

    it('parses Windows Get-CimInstance logical disk JSON', () => {
        const raw = JSON.stringify([
            { DeviceID: 'D:', FileSystem: 'NTFS', Size: 2000000000000, FreeSpace: 1500000000000 },
            { DeviceID: 'C:', FileSystem: 'NTFS', Size: 500000000000, FreeSpace: 100000000000 },
        ]);
        const disks = parseWindowsDiskJson(raw);
        expect(disks.map((d) => d.mount)).toEqual(['C:', 'D:']);
        expect(disks[0].usagePercent).toBe(80);
        expect(disks[1].usagePercent).toBe(25);
    });
});
