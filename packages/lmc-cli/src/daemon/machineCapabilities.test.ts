import { describe, expect, it, vi } from 'vitest';
import {
    buildLocalMachineCapabilities,
    computeMachineConcurrencySnapshot,
    MACHINE_CAPABILITIES_MAX_AGE_MS,
    parseMachineCapabilitiesEnvelope,
    publishMachineCapabilityToKv,
    sanitizeMachineCapabilityEntry,
    sanitizeMachineConcurrencySnapshot,
    startMachineCapabilitiesPublisher,
    type MachineCapabilityEntry,
} from './machineCapabilities';
import { MACHINE_CAPABILITIES_KV_KEY, type KvClient } from '@/modules/yulor/routines';
import type { ModelCatalogs } from 'lmc-wire';

function createMemoryKv(): KvClient & { store: Map<string, { value: string; version: number }> } {
    const store = new Map<string, { value: string; version: number }>();
    return {
        store,
        async get(key) {
            return store.get(key) ?? null;
        },
        async set(key, value, expectedVersion) {
            const current = store.get(key);
            const curVer = current ? current.version : -1;
            if (curVer !== expectedVersion) {
                return {
                    ok: false,
                    conflict: true,
                    currentVersion: curVer,
                    currentValue: current?.value ?? null,
                };
            }
            const nextVer = curVer + 1;
            if (value === null) {
                store.delete(key);
            } else {
                store.set(key, { value, version: nextVer });
            }
            return { ok: true, version: nextVer };
        },
    };
}

const sampleCatalogs: ModelCatalogs = {
    claude: {
        source: 'poe',
        stale: false,
        runtimeVersion: '2.1.0',
        capturedAt: 1796000000000,
        models: [
            {
                id: 'claude-sonnet-4-6',
                name: 'Sonnet 4.6',
                description: 'Verbose description that should be omitted from compact KV payload',
                aliases: ['sonnet'],
                efforts: ['low', 'medium', 'high'],
                defaultEffort: 'medium',
                isDefault: true,
                supportsFastMode: false,
            },
        ],
    },
    codex: {
        source: 'native',
        stale: false,
        runtimeVersion: '0.120.0',
        capturedAt: 1796000001000,
        models: [
            {
                id: 'gpt-5.4',
                name: 'GPT-5.4',
                efforts: ['low', 'medium', 'high', 'xhigh'],
                defaultEffort: 'high',
                isDefault: true,
                supportsFastMode: true,
            },
        ],
    },
    agy: {
        source: 'native',
        stale: false,
        runtimeVersion: '1.8.0',
        capturedAt: 1796000002000,
        models: [
            {
                id: 'gemini-3-pro',
                name: 'Gemini 3 Pro',
                efforts: ['low', 'medium', 'high'],
                defaultEffort: 'high',
                isDefault: true,
            },
        ],
    },
};

describe('machineCapabilities snapshot builder & KV publisher', () => {
    it.each([true, false])('honors disabled engines even when account slot publication is %s', includeAccountSlots => {
        const detected = { claude: true, codex: true, agy: true, gemini: false, openclaw: true, detectedAt: 42 };
        const opts = {
            machineId: 'fixture', includeAccountSlots, detectCli: () => detected,
            readAccounts: () => undefined, readPoe: () => null, catalogs: sampleCatalogs,
        };
        const entry = buildLocalMachineCapabilities({ ...opts, readDisabledProviders: () => new Set(['codex']) });
        expect(entry.cliAvailability).toEqual({ ...detected, codex: false });
        expect(buildLocalMachineCapabilities({ ...opts, readDisabledProviders: () => new Set() }).cliAvailability).toEqual(detected);
    });

    it('builds a compact non-secret snapshot without leaking Poe apiKey or verbose fields', () => {
        const entry = buildLocalMachineCapabilities({
            machineId: 'mach-mini',
            hostname: 'MacMini',
            platform: 'darwin',
            agentVersion: '0.15.9',
            now: () => 1796000005000,
            detectCli: () => ({ claude: true, codex: true, agy: true, gemini: false, openclaw: false, detectedAt: 1796000004000 }),
            readDisabledProviders: () => new Set(),
            readAccounts: () => ({ claude: { poolId: 'claude-main', label: 'Primary', egress: 'JP' }, codex: { concurrencyLimit: 4 }, agy: { concurrencyLimit: 500 } as any }),
            readPoe: () => ({ version: 1, enabled: true, apiKey: 'poe-super-secret-token-999' }),
            readCatalogs: () => sampleCatalogs,
        });

        expect(entry.machineId).toBe('mach-mini');
        expect(entry.hostname).toBe('MacMini');
        expect(entry.platform).toBe('darwin');
        expect(entry.agentVersion).toBe('0.15.9');
        expect(entry.claudeProvider).toBe('poe');
        expect(entry.cliAvailability).toMatchObject({ claude: true, codex: true, agy: true });
        expect(entry.cliAccounts?.claude).toEqual({ poolId: 'claude-main', label: 'Primary', egress: 'JP' });
        expect(entry.cliAccounts?.codex).toEqual({ concurrencyLimit: 4 });
        expect(entry.cliAccounts?.agy).toBeUndefined();
        expect(entry.modelCatalogs.claude?.models[0]).toEqual({
            id: 'claude-sonnet-4-6',
            name: 'Sonnet 4.6',
            efforts: ['low', 'medium', 'high'],
            defaultEffort: 'medium',
            isDefault: true,
            supportsFastMode: false,
        });
        expect((entry.modelCatalogs.claude?.models[0] as any).description).toBeUndefined();
        expect(JSON.stringify(entry)).not.toContain('poe-super-secret-token-999');
    });

    it('falls back to native claudeProvider when readPoe throws and omits account slots when disabled', () => {
        const entry = buildLocalMachineCapabilities({
            machineId: 'mach-shared',
            includeAccountSlots: false,
            now: () => 1796000005000,
            detectCli: () => ({ claude: false, codex: true, agy: false, gemini: false, openclaw: false, detectedAt: 1796000004000 }),
            readDisabledProviders: () => new Set(),
            readAccounts: () => ({ claude: { poolId: 'owner-only', label: 'Owner' } }),
            readPoe: () => { throw new Error('bad poe config'); },
            readCatalogs: () => ({ codex: sampleCatalogs.codex }),
        });

        expect(entry.claudeProvider).toBe('native');
        expect(entry.cliAccounts).toBeUndefined();
        expect(entry.cliAvailability.codex).toBe(true);
    });

    it('merges via CAS on conflict, prunes entries older than 48h, and strips unexpected secret fields', async () => {
        const kv = createMemoryKv();
        const now = 1_800_000_000_000;
        const staleUpdatedAt = now - MACHINE_CAPABILITIES_MAX_AGE_MS - 1_000;
        const freshOther: MachineCapabilityEntry = {
            machineId: 'mach-book',
            hostname: 'MacBook',
            platform: 'darwin',
            agentVersion: '0.15.9',
            cliAvailability: { claude: true, codex: true, agy: false },
            claudeProvider: 'native',
            modelCatalogs: {},
            updatedAt: now - 3_600_000,
        };
        const staleWin: MachineCapabilityEntry = {
            ...freshOther,
            machineId: 'mach-stale',
            hostname: 'OldWin',
            updatedAt: staleUpdatedAt,
        };

        await kv.set(
            MACHINE_CAPABILITIES_KV_KEY,
            JSON.stringify({
                version: 1,
                updatedAt: now - 3_600_000,
                machines: {
                    'mach-book': { ...freshOther, apiKey: 'should-be-stripped', token: 'secret' },
                    'mach-stale': staleWin,
                },
            }),
            -1,
        );

        // Simulate a CAS conflict on the first write attempt
        let setCalls = 0;
        const origSet = kv.set.bind(kv);
        const flakyKv: KvClient = {
            get: kv.get.bind(kv),
            async set(key, value, expectedVersion) {
                setCalls++;
                if (setCalls === 1) {
                    // Concurrent machine write bumps version before our write lands
                    await origSet(
                        key,
                        JSON.stringify({
                            version: 1,
                            updatedAt: now - 1000,
                            machines: {
                                'mach-book': freshOther,
                                'mach-win': { ...freshOther, machineId: 'mach-win', hostname: 'WinPC', platform: 'win32', updatedAt: now - 1000 },
                            },
                        }),
                        0,
                    );
                }
                return origSet(key, value, expectedVersion);
            },
        };

        const localEntry: MachineCapabilityEntry = {
            machineId: 'mach-mini',
            hostname: 'MacMini',
            platform: 'darwin',
            agentVersion: '0.15.9',
            cliAvailability: { claude: true, codex: true, agy: true },
            claudeProvider: 'native',
            modelCatalogs: {},
            updatedAt: now,
        };
        const published = await publishMachineCapabilityToKv(flakyKv, localEntry, now);
        expect(published).toBe(true);
        expect(setCalls).toBe(2);

        const stored = await kv.get(MACHINE_CAPABILITIES_KV_KEY);
        expect(stored?.value).toBeTruthy();
        expect(stored!.value).not.toContain('should-be-stripped');
        const parsed = parseMachineCapabilitiesEnvelope(stored!.value, now);
        expect(Object.keys(parsed).sort()).toEqual(['mach-book', 'mach-mini', 'mach-win']);
        expect(parsed['mach-stale']).toBeUndefined();
    });

    it('startMachineCapabilitiesPublisher publishes immediately via publishNow(catalogs) and cleans up on stop()', async () => {
        const kv = createMemoryKv();
        const now = 1_800_000_000_000;
        const handle = startMachineCapabilitiesPublisher({
            token: 'unused',
            machineId: 'mach-mini',
            kv,
            now: () => now,
            initialDelayMs: 60_000,
            intervalMs: 900_000,
            buildEntry: (catalogs) => buildLocalMachineCapabilities({
                machineId: 'mach-mini',
                hostname: 'MacMini',
                platform: 'darwin',
                agentVersion: '0.15.9',
                now: () => now,
                detectCli: () => ({ claude: true, codex: true, agy: true, gemini: false, openclaw: false, detectedAt: now }),
                readDisabledProviders: () => new Set(),
                readAccounts: () => undefined,
                readPoe: () => null,
                catalogs: catalogs ?? {},
            }),
        });

        try {
            const ok = await handle.publishNow(sampleCatalogs);
            expect(ok).toBe(true);
            const raw = await kv.get(MACHINE_CAPABILITIES_KV_KEY);
            const parsed = parseMachineCapabilitiesEnvelope(raw?.value, now);
            expect(parsed['mach-mini'].modelCatalogs.codex?.models[0].id).toBe('gpt-5.4');
            expect(parsed['mach-mini'].modelCatalogs.agy?.models[0].id).toBe('gemini-3-pro');
        } finally {
            handle.stop();
        }
        // After stop(), publishNow is a no-op
        expect(await handle.publishNow(sampleCatalogs)).toBe(false);
    });

    it('computes & sanitizes MachineConcurrencySnapshot and publishes live concurrency via getConcurrency + debounced schedulePublish()', async () => {
        const bounded = computeMachineConcurrencySnapshot(
            { activeOwner: 4, activeShared: 3 },
            { maxOwner: 12, maxSharedAccount: 6, maxMachineTotal: 30 },
        );
        expect(bounded).toEqual({
            activeTotal: 7,
            activeOwner: 4,
            activeShared: 3,
            maxOwner: 12,
            maxSharedAccount: 6,
            maxMachineTotal: 30,
            ownerRemaining: 8,
            machineRemaining: 23,
            unlimited: false,
        });

        const unlimited = sanitizeMachineConcurrencySnapshot({
            activeTotal: 2,
            activeOwner: 2,
            activeShared: 0,
            maxOwner: 0,
            maxSharedAccount: 0,
            maxMachineTotal: 0,
            secretField: 'must-strip',
        });
        expect(unlimited).toEqual({
            activeTotal: 2,
            activeOwner: 2,
            activeShared: 0,
            maxOwner: 0,
            maxSharedAccount: 0,
            maxMachineTotal: 0,
            ownerRemaining: null,
            machineRemaining: null,
            unlimited: true,
        });
        expect(JSON.stringify(unlimited)).not.toContain('must-strip');

        const sanitizedEntry = sanitizeMachineCapabilityEntry({
            machineId: 'mach-mini',
            hostname: 'MacMini',
            platform: 'darwin',
            agentVersion: '0.15.9',
            cliAvailability: { claude: true, codex: true, agy: true },
            claudeProvider: 'native',
            modelCatalogs: {},
            concurrency: {
                activeTotal: 5,
                activeOwner: 3,
                activeShared: 2,
                maxOwner: 10,
                maxSharedAccount: 4,
                maxMachineTotal: 20,
                memberSecret: 'never-keep',
            },
            updatedAt: 1_800_000_000_000,
        });
        expect(sanitizedEntry?.concurrency).toMatchObject({
            activeTotal: 5,
            activeOwner: 3,
            activeShared: 2,
            ownerRemaining: 7,
            machineRemaining: 15,
            unlimited: false,
        });
        expect(JSON.stringify(sanitizedEntry)).not.toContain('never-keep');

        const kv = createMemoryKv();
        const now = 1_800_000_000_000;
        let currentActive = 3;
        const handle = startMachineCapabilitiesPublisher({
            token: 'unused',
            machineId: 'mach-mini',
            kv,
            now: () => now,
            initialDelayMs: 60_000,
            intervalMs: 900_000,
            changeDebounceMs: 20,
            getConcurrency: () => computeMachineConcurrencySnapshot(
                { activeOwner: currentActive, activeShared: 0 },
                { maxOwner: 10, maxSharedAccount: 4, maxMachineTotal: 20 },
            ),
        });
        try {
            currentActive = 5;
            handle.schedulePublish();
            handle.schedulePublish(); // debounced into one publish
            await new Promise((r) => setTimeout(r, 80));
            const raw = await kv.get(MACHINE_CAPABILITIES_KV_KEY);
            const parsed = parseMachineCapabilitiesEnvelope(raw?.value, now);
            expect(parsed['mach-mini'].concurrency).toMatchObject({
                activeTotal: 5,
                activeOwner: 5,
                maxOwner: 10,
                ownerRemaining: 5,
                machineRemaining: 15,
                unlimited: false,
            });
        } finally {
            handle.stop();
        }
    });
});
