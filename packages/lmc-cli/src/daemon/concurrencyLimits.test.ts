import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    DEFAULT_MAX_CONCURRENT_MACHINE_TOTAL,
    DEFAULT_MAX_CONCURRENT_OWNER,
    DEFAULT_MAX_CONCURRENT_SHARED_ACCOUNT,
    formatConcurrencyLimitError,
    parseConcurrencyLimitError,
    readConcurrencyLimits,
    writeConcurrencyLimits,
} from './concurrencyLimits';

describe('concurrencyLimits', () => {
    let dir = '';
    const savedEnv: Record<string, string | undefined> = {};
    const envKeys = [
        'LMC_SHARED_MAX_CONCURRENT_PER_ACCOUNT',
        'LMC_OWNER_MAX_CONCURRENT',
        'LMC_MACHINE_MAX_CONCURRENT_TOTAL',
        'LMC_SHARED_MAX_CONCURRENT_TOTAL',
    ];

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'lmc-concurrency-limits-'));
        for (const key of envKeys) {
            savedEnv[key] = process.env[key];
            delete process.env[key];
        }
    });

    afterEach(() => {
        for (const key of envKeys) {
            if (savedEnv[key] === undefined) delete process.env[key];
            else process.env[key] = savedEnv[key];
        }
        rmSync(dir, { recursive: true, force: true });
    });

    it('defaults to unlimited (0 / 0 / 0) when no overrides exist', () => {
        expect(readConcurrencyLimits(null, dir)).toMatchObject({
            maxSharedAccount: DEFAULT_MAX_CONCURRENT_SHARED_ACCOUNT,
            maxOwner: DEFAULT_MAX_CONCURRENT_OWNER,
            maxMachineTotal: DEFAULT_MAX_CONCURRENT_MACHINE_TOTAL,
        });
        expect(DEFAULT_MAX_CONCURRENT_SHARED_ACCOUNT).toBe(0);
        expect(DEFAULT_MAX_CONCURRENT_OWNER).toBe(0);
        expect(DEFAULT_MAX_CONCURRENT_MACHINE_TOTAL).toBe(0);
    });

    it('supports defaultPolicy and per-account overrides from shared-account-policies.json', () => {
        writeFileSync(
            join(dir, 'shared-account-policies.json'),
            JSON.stringify({
                schemaVersion: 2,
                defaultPolicy: {
                    maxConcurrentSessions: 5,
                    maxOwnerSessions: 10,
                    maxTotalSessions: 25,
                },
                accounts: {
                    'acct-vip': { maxConcurrentSessions: 9 },
                },
            }),
        );
        expect(readConcurrencyLimits('acct-other', dir)).toMatchObject({
            maxSharedAccount: 5,
            maxOwner: 10,
            maxMachineTotal: 25,
        });
        expect(readConcurrencyLimits('acct-vip', dir)).toMatchObject({
            maxSharedAccount: 9,
            maxOwner: 10,
            maxMachineTotal: 25,
        });
    });

    it('formats and parses structured concurrency errors with archive guidance', () => {
        for (const scope of ['account', 'owner', 'machine'] as const) {
            const raw = formatConcurrencyLimitError(scope, 6, 6);
            const parsed = parseConcurrencyLimitError(raw);
            expect(parsed).toEqual({
                scope,
                current: 6,
                limit: 6,
                message: expect.stringContaining('归档'),
            });
            expect(parsed?.message).not.toContain('[CONCURRENCY_LIMIT');
        }
        expect(parseConcurrencyLimitError('ordinary error')).toBeNull();
    });

    it('writes updated limits atomically while preserving existing shared-account-policies.json fields', () => {
        const policyPath = join(dir, 'shared-account-policies.json');
        writeFileSync(
            policyPath,
            JSON.stringify({
                schemaVersion: 2,
                workspaceRoot: '/data/shared',
                nmemAutoProvision: true,
                defaultPolicy: {
                    allowedPermissionModes: ['default', 'bypassPermissions'],
                },
                accounts: {
                    'acct-1': { maxConcurrentSessions: 8, env: { FOO: 'bar' } },
                },
            }),
        );

        const res = writeConcurrencyLimits(dir, { sharedAccount: 8, owner: 16, machineTotal: 36 });
        expect(res).toEqual({ ok: true, limits: { sharedAccount: 8, owner: 16, machineTotal: 36 } });
        expect(existsSync(policyPath)).toBe(true);

        const raw = JSON.parse(readFileSync(policyPath, 'utf8'));
        expect(raw.workspaceRoot).toBe('/data/shared');
        expect(raw.nmemAutoProvision).toBe(true);
        expect(raw.accounts['acct-1']).toEqual({ maxConcurrentSessions: 8, env: { FOO: 'bar' } });
        expect(raw.defaultPolicy.allowedPermissionModes).toEqual(['default', 'bypassPermissions']);

        expect(readConcurrencyLimits(null, dir)).toMatchObject({
            maxSharedAccount: 8,
            maxOwner: 16,
            maxMachineTotal: 36,
        });

        expect(writeConcurrencyLimits(dir, { sharedAccount: -1, owner: 12, machineTotal: 30 }).ok).toBe(false);
        expect(writeConcurrencyLimits(dir, { sharedAccount: 6, owner: 201, machineTotal: 30 }).ok).toBe(false);

        // Non-object valid JSON (e.g. array) must fail closed without overwriting the file
        writeFileSync(policyPath, '["do-not-overwrite"]');
        expect(writeConcurrencyLimits(dir, { sharedAccount: 6, owner: 12, machineTotal: 30 }).ok).toBe(false);
        expect(readFileSync(policyPath, 'utf8')).toBe('["do-not-overwrite"]');
    });
});
