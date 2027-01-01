import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('@/configuration', () => ({ configuration: { get lmcHomeDir() { return home.dir; } } }));
import { AccountQuotaMachineConcurrencyListSchema, type AccountQuotaProvider, type AccountQuotaSnapshot } from 'lmc-wire';
import {
    applyDisabledCliProviders, applyQuotaConfiguration, createAccountQuotaHandler, createSetQuotaSlotHandler,
    machineConcurrencyCounts, readCliAccountSlots, readDisabledCliProviders,
} from './accountQuota';
import type { EngineConcurrency } from './engineConcurrency';

home.dir = mkdtempSync(join(tmpdir(), 'lmc-quota-concurrency-'));
afterAll(() => rmSync(home.dir, { recursive: true, force: true }));
const settingsFile = () => join(home.dir, 'quota-dashboard.json');

const provider = (engine: AccountQuotaProvider['engine'], overrides: Partial<AccountQuotaProvider> = {}): AccountQuotaProvider => ({
    engine, plan: null, capturedAt: 1_790_000_000_000, refreshFailed: false, stale: false, windows: [], resetCredits: null, ...overrides,
});
const counts = (claudeBusy: number): EngineConcurrency => ({
    claude: { busy: claudeBusy, live: 3 }, codex: { busy: 0, live: 1 }, agy: { busy: 0, live: 0 },
});

describe('provider availability in an isolated quota dashboard', () => {
    const path = join(home.dir, 'providers.json');
    const detected = Object.freeze({ claude: true, agy: true, codex: false, gemini: true, openclaw: true, detectedAt: 42 });
    it('masks only explicit false values on supported providers without changing detection', () => {
        writeFileSync(path, JSON.stringify({ providers: {
            claude: { enabled: false }, agy: { enabled: false }, codex: { enabled: true }, gemini: { enabled: false },
            openclaw: { enabled: false }, detectedAt: { enabled: false },
        } }));
        const disabled = readDisabledCliProviders(path);
        expect(disabled).toEqual(new Set(['claude', 'agy']));
        expect(applyDisabledCliProviders(detected, disabled)).toEqual({ ...detected, claude: false, agy: false });
        expect(detected.claude).toBe(true);
        expect(applyDisabledCliProviders(detected, new Set())).toEqual(detected);
    });

    it('ignores missing, malformed, oversized or non-boolean opt-outs', () => {
        expect(readDisabledCliProviders(join(home.dir, 'missing')).size).toBe(0);
        for (const data of ['{', 'null', '{"providers":[]}', JSON.stringify({ providers: {
            claude: { enabled: 'false' }, agy: { enabled: 0 }, codex: null,
        } }), JSON.stringify({ providers: { claude: { enabled: false } }, extra: 'x'.repeat(65536) })]) {
            writeFileSync(path, data);
            expect(readDisabledCliProviders(path).size).toBe(0);
        }
    });
});

describe('per-machine counts on the account-quota reply', () => {
    it('lists every engine with the slot pool id it has, and nothing else from the slot', () => {
        expect(machineConcurrencyCounts(counts(1), { claude: { poolId: 'max', label: 'Max', concurrencyLimit: 4 }, agy: { label: 'no pool' } })).toEqual([
            { engine: 'claude', poolId: 'max', busy: 1, live: 3 },
            { engine: 'codex', busy: 0, live: 1 },
            { engine: 'agy', busy: 0, live: 0 },
        ]);
        expect(machineConcurrencyCounts(counts(0), undefined).map(c => c.engine)).toEqual(['claude', 'codex', 'agy']);
    });

    it('reads the counts fresh on every reply while the quota reading stays cached and unaltered', async () => {
        const read = vi.fn(async (): Promise<AccountQuotaSnapshot> => ({ providers: [provider('claude'), provider('codex')] }));
        let busy = 1;
        const handler = createAccountQuotaHandler(read, () => machineConcurrencyCounts(counts(busy), undefined));
        const first = await handler();
        expect(first.machineConcurrency?.[0]).toEqual({ engine: 'claude', busy: 1, live: 3 });
        busy = 2;
        const second = await handler();
        expect(read).toHaveBeenCalledTimes(1);
        expect(second.machineConcurrency?.[0].busy).toBe(2);
        expect(second.snapshot).toEqual({ providers: [provider('claude'), provider('codex')] });
        expect(AccountQuotaMachineConcurrencyListSchema.safeParse(second.machineConcurrency).success).toBe(true);
    });

    it('still sends the counts when the machine has no quota reading, without inventing one', async () => {
        const handler = createAccountQuotaHandler(async () => { throw new Error('no source'); },
            () => machineConcurrencyCounts(counts(4), { claude: { poolId: 'max' } }));
        const reply = await handler();
        expect(reply.snapshot).toBeUndefined();
        expect(reply.error).toBe('unavailable');
        expect(reply.machineConcurrency?.[0]).toEqual({ engine: 'claude', poolId: 'max', busy: 4, live: 3 });
    });

    it('still answers when the counts cannot be read, and without a counter behaves as before', async () => {
        const read = async (): Promise<AccountQuotaSnapshot> => ({ providers: [provider('claude')] });
        const broken = createAccountQuotaHandler(read, () => { throw new Error('boom'); });
        expect(await broken()).toEqual({ snapshot: { providers: [provider('claude')] } });
        const legacy = createAccountQuotaHandler(read);
        expect(await legacy()).toEqual({ snapshot: { providers: [provider('claude')] } });
    });
});

describe('recommended concurrency limit on the CLI account slot', () => {
    it('stores, publishes and clears an integer limit from 1 to 99', async () => {
        writeFileSync(settingsFile(), JSON.stringify({ providers: { claude: { enabled: true, label: 'Max' } } }));
        const changed = vi.fn();
        const set = createSetQuotaSlotHandler(changed);
        expect(await set({ engine: 'claude', concurrencyLimit: 4 })).toEqual({ ok: true, slot: { label: 'Max', concurrencyLimit: 4 } });
        expect(JSON.parse(readFileSync(settingsFile(), 'utf8')).providers.claude).toMatchObject({ label: 'Max', concurrencyLimit: 4 });
        expect(readCliAccountSlots(settingsFile())).toEqual({ claude: { label: 'Max', concurrencyLimit: 4 } });
        const configured = applyQuotaConfiguration({ providers: [provider('claude')] }, JSON.parse(readFileSync(settingsFile(), 'utf8')).providers);
        expect(configured.providers[0].concurrencyLimit).toBe(4);
        // Other fields are kept when only the limit changes, and the limit is kept when it is not sent.
        expect(await set({ engine: 'claude', label: 'Max 2' })).toEqual({ ok: true, slot: { label: 'Max 2', concurrencyLimit: 4 } });
        expect(await set({ engine: 'claude', concurrencyLimit: null })).toEqual({ ok: true, slot: { label: 'Max 2' } });
        expect(changed).toHaveBeenCalledTimes(3);
    });

    it('refuses a limit that is not an integer from 1 to 99 without writing anything', async () => {
        writeFileSync(settingsFile(), JSON.stringify({ providers: { codex: { enabled: true, concurrencyLimit: 5 } } }));
        const set = createSetQuotaSlotHandler();
        for (const bad of [0, 100, 2.5, '5', -1, Number.NaN, true]) {
            expect(await set({ engine: 'codex', concurrencyLimit: bad })).toEqual({ ok: false, error: 'invalid_concurrency_limit' });
        }
        expect(JSON.parse(readFileSync(settingsFile(), 'utf8')).providers.codex.concurrencyLimit).toBe(5);
    });

    it('ignores a hand-edited invalid limit in the settings file', () => {
        writeFileSync(settingsFile(), JSON.stringify({ providers: { agy: { enabled: true, poolId: 'p', concurrencyLimit: 500 } } }));
        expect(readCliAccountSlots(settingsFile())).toEqual({ agy: { poolId: 'p' } });
        const configured = applyQuotaConfiguration({ providers: [provider('agy')] }, { agy: { enabled: true, concurrencyLimit: 500 } });
        expect(configured.providers[0]).not.toHaveProperty('concurrencyLimit');
    });

    it('never snapshot-bakes enabled:false for untouched engines when creating quota-dashboard.json', async () => {
        rmSync(settingsFile(), { force: true });
        const set = createSetQuotaSlotHandler();
        expect(await set({ engine: 'claude', label: 'Primary' })).toEqual({ ok: true, slot: { label: 'Primary' } });
        const saved = JSON.parse(readFileSync(settingsFile(), 'utf8'));
        expect(saved.providers.claude).toEqual({ label: 'Primary' });
        expect(saved.providers.codex).toBeUndefined();
        expect(saved.providers.agy).toBeUndefined();

        // Explicit enable/disable still persists cleanly when requested
        expect(await set({ engine: 'codex', enabled: false })).toEqual({ ok: true, slot: undefined });
        expect(readDisabledCliProviders()).toEqual(new Set(['codex']));
        expect(JSON.parse(readFileSync(settingsFile(), 'utf8')).providers.codex).toEqual({ enabled: false });
        expect(await set({ engine: 'codex', enabled: true })).toEqual({ ok: true, slot: undefined });
        expect(readDisabledCliProviders().size).toBe(0);
        expect(JSON.parse(readFileSync(settingsFile(), 'utf8')).providers.codex).toEqual({ enabled: true });
    });
});
