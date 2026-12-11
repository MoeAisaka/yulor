import { z } from 'zod';

export const DeviceDiskMetricSchema = z.object({
    mount: z.string().min(1).max(200),
    fsType: z.string().max(40).optional(),
    totalBytes: z.number().finite().nonnegative(),
    usedBytes: z.number().finite().nonnegative(),
    availableBytes: z.number().finite().nonnegative(),
    usagePercent: z.number().finite().min(0).max(100),
});

export const DeviceTemperatureReadingSchema = z.object({
    label: z.string().min(1).max(60),
    celsius: z.number().finite().min(-40).max(150),
    kind: z.enum(['cpu', 'gpu', 'disk', 'battery', 'system']).optional(),
});

export const DeviceMetricsSnapshotSchema = z.object({
    collectedAt: z.number().finite().positive(),
    hostname: z.string().max(120),
    platform: z.enum(['darwin', 'linux', 'win32', 'other']),
    arch: z.string().max(32),
    osRelease: z.string().max(80),
    uptimeSec: z.number().finite().nonnegative(),
    cpu: z.object({
        model: z.string().max(120),
        cores: z.number().int().positive(),
        usagePercent: z.number().finite().min(0).max(100).nullable(),
        loadAvg: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).nullable(),
    }),
    memory: z.object({
        totalBytes: z.number().finite().nonnegative(),
        usedBytes: z.number().finite().nonnegative(),
        freeBytes: z.number().finite().nonnegative(),
        usagePercent: z.number().finite().min(0).max(100),
    }),
    disks: z.array(DeviceDiskMetricSchema).max(12),
    temperatures: z.array(DeviceTemperatureReadingSchema).max(8),
    thermalState: z.enum(['nominal', 'fair', 'serious', 'critical']).nullable().optional(),
});

export type DeviceDiskMetric = z.infer<typeof DeviceDiskMetricSchema>;
export type DeviceTemperatureReading = z.infer<typeof DeviceTemperatureReadingSchema>;
export type DeviceMetricsSnapshot = z.infer<typeof DeviceMetricsSnapshotSchema>;
