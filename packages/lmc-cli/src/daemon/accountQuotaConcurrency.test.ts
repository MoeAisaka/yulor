import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('@/configuration', () => ({ configuration: { get lmcHomeDir() { return home.dir; } } }));
import { AccountQuotaSnapshotSchema, type AccountQuotaProvider, type AccountQuotaSnapshot } from 'lmc-wire';
import { applyQuotaConfiguration, attachConcurrency, createAccountQuotaHandler, createSetQuotaSlotHandler, readCliAccountSlots } from './accountQuota';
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

describe('concurrency on the account-quota reply', () => {
    it('reads the counts fresh on every reply while the quota reading stays cached for 15 s', async () => {
        const read = vi.fn(async (): Promise<AccountQuotaSnapshot> => ({ providers: [provider('claude'), provider('codex')] }));
        let busy = 1;
        const handler = createAccountQuotaHandler(read, () => counts(busy));
        const first = await handler();
        expect(first.snapshot?.providers.map(p => p.concurrency)).toEqual([{ busy: 1, live: 3 }, { busy: 0, live: 1 }]);
        busy = 2;
        const second = await handler();
        expect(read).toHaveBeenCalledTimes(1);
        expect(second.snapshot?.providers[0].concurrency).toEqual({ busy: 2, live: 3 });
        // The cached reading itself is not altered by attaching counts.
        expect(first.snapshot?.providers[0].concurrency).toEqual({ busy: 1, live: 3 });
        expect(AccountQuotaSnapshotSchema.safeParse(second.snapshot).success).toBe(true);
    });

    it('keeps the quota reading unchanged apart from the added counts, including unavailable providers', () => {
        const snapshot: AccountQuotaSnapshot = { providers: [provider('agy', { status: 'unavailable', capturedAt: null, refreshFailed: true, stale: true })] };
        const reply = attachConcurrency({ snapshot }, counts(0));
        const { concurrency, ...rest } = reply.snapshot!.providers[0];
        expect(rest).toEqual(snapshot.providers[0]);
        expect(concurrency).toEqual({ busy: 0, live: 0 });
    });

    it('does not invent providers when the machine has no quota reading', async () => {
        const handler = createAccountQuotaHandler(async () => { throw new Error('no source'); }, () => counts(4));
        expect(await handler()).toEqual({ error: 'unavailable' });
    });

    it('still answers when the counts cannot be read, and without a counter behaves as before', async () => {
        const read = async (): Promise<AccountQuotaSnapshot> => ({ providers: [provider('claude')] });
        const broken = createAccountQuotaHandler(read, () => { throw new Error('boom'); });
        expect((await broken()).snapshot?.providers[0]).not.toHaveProperty('concurrency');
        const legacy = createAccountQuotaHandler(read);
        expect((await legacy()).snapshot?.providers[0]).not.toHaveProperty('concurrency');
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
});
