import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createClaudeQuotaReader,
    parseClaudeCredentialJson,
    parseClaudeUsagePayload,
    type ClaudeOAuthCredential,
} from './claudeQuota';

const tempDirs: string[] = [];
function makeTempCachePath(): string {
    const dir = mkdtempSync(join(os.tmpdir(), 'lmc-claude-quota-test-'));
    tempDirs.push(dir);
    return join(dir, 'claude-quota-cache.json');
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
});

describe('parseClaudeUsagePayload', () => {
    const now = 1_790_000_000_000;

    it('normalizes newer limits[] payload including Fable scoped weekly pool and naive UTC timestamps', () => {
        const result = parseClaudeUsagePayload(
            {
                limits: [
                    { kind: 'session', percent: 5.5, resets_at: '2026-12-14T08:00:00Z' },
                    { kind: 'weekly_all', percent: 26, resets_at: '2026-12-16T00:00:00' },
                    { kind: 'weekly_scoped', percent: 44, resets_at: '2026-12-16T00:00:00Z', scope: { model: { display_name: 'Fable 5.2' } } },
                ],
            },
            'max',
            now,
        )!;
        expect(result.engine).toBe('claude');
        expect(result.plan).toBe('max');
        expect(result.capturedAt).toBe(now);
        expect(result.stale).toBe(false);
        expect(result.refreshFailed).toBe(false);
        expect(result.windows).toEqual([
            { id: 'five_hour', remaining: 94.5, resetsAt: Date.parse('2026-12-14T08:00:00Z'), durationMins: 300, pending: false },
            { id: 'seven_day', remaining: 74, resetsAt: Date.parse('2026-12-16T00:00:00Z'), durationMins: 10080, pending: false },
            { id: 'fable_week', remaining: 56, resetsAt: Date.parse('2026-12-16T00:00:00Z'), durationMins: 10080, pending: false },
        ]);
    });

    it('falls back to legacy five_hour / seven_day fields and rejects out-of-range percents', () => {
        const result = parseClaudeUsagePayload(
            {
                five_hour: { utilization: 12, resets_at: '2026-12-14T09:00:00Z' },
                seven_day: { utilization: 150, resets_at: '2026-12-16T00:00:00Z' },
            },
            'pro',
            now,
        )!;
        expect(result.windows[0].remaining).toBe(88);
        expect(result.windows[1].remaining).toBeNull();
        expect(result.windows[2].remaining).toBeNull();
        expect(parseClaudeUsagePayload({ five_hour: { utilization: 200 } }, 'pro', now)).toBeNull();
    });
});

describe('parseClaudeCredentialJson', () => {
    it('extracts OAuth fields, hashes account identity, and rejects control characters in token', () => {
        const cred = parseClaudeCredentialJson(JSON.stringify({
            claudeAiOauth: {
                accessToken: 'sk-ant-oat01-secret-value',
                expiresAt: 1_800_000_000_000,
                subscriptionType: 'max',
                accountUuid: 'acct-1',
                organizationUuid: 'org-1',
            },
        }))!;
        expect(cred.accessToken).toBe('sk-ant-oat01-secret-value');
        expect(cred.subscriptionType).toBe('max');
        expect(cred.accountKey).toMatch(/^[a-f0-9]{16}$/);
        expect(cred.accountKey).not.toContain('secret');

        expect(parseClaudeCredentialJson(JSON.stringify({
            claudeAiOauth: { accessToken: 'bad\r\nheader' },
        }))).toBeNull();
    });
});

describe('createClaudeQuotaReader', () => {
    const baseCred = (expiresAtMs: number): ClaudeOAuthCredential => ({
        accessToken: 'sk-ant-oat01-never-persist',
        expiresAtMs,
        subscriptionType: 'max',
        accountKey: '0123456789abcdef',
    });

    it('shares host disk cache across readers without writing secrets and enforces 429 cooldown even on force', async () => {
        const cachePath = makeTempCachePath();
        let currentNow = 1_790_000_000_000;
        const fetchUsage = vi.fn().mockResolvedValueOnce({
            statusCode: 200,
            body: {
                five_hour: { utilization: 10, resets_at: '2026-12-14T08:00:00Z' },
                seven_day: { utilization: 25, resets_at: '2026-12-16T00:00:00Z' },
            },
        });

        const readerA = createClaudeQuotaReader({
            readCredential: async () => baseCred(currentNow + 3_600_000),
            fetchUsage,
            cachePath,
            now: () => currentNow,
        });
        const readerB = createClaudeQuotaReader({
            readCredential: async () => baseCred(currentNow + 3_600_000),
            fetchUsage,
            cachePath,
            now: () => currentNow,
        });

        const first = await readerA(false);
        expect(first.windows[0].remaining).toBe(90);
        expect(first.windows[1].remaining).toBe(75);
        expect(first.stale).toBe(false);
        expect(fetchUsage).toHaveBeenCalledTimes(1);

        // Cache file must never contain accessToken.
        const rawCache = readFileSync(cachePath, 'utf8');
        expect(rawCache).not.toContain('sk-ant-oat01-never-persist');

        // Sibling daemon reuses host disk cache within 5-minute TTL without calling Anthropic.
        currentNow += 120_000;
        const second = await readerB(false);
        expect(second.windows[1].remaining).toBe(75);
        expect(second.stale).toBe(false);
        expect(fetchUsage).toHaveBeenCalledTimes(1);

        // After TTL expires, simulate HTTP 429 with Retry-After: 420 -> retains last sample and enters cooldown.
        currentNow += 240_000;
        fetchUsage.mockResolvedValueOnce({ statusCode: 429, retryAfterSeconds: 420 });
        const rateLimited = await readerA(false);
        expect(rateLimited.stale).toBe(true);
        expect(rateLimited.refreshFailed).toBe(true);
        expect(rateLimited.windows[1].remaining).toBe(75);
        expect(fetchUsage).toHaveBeenCalledTimes(2);

        // Even manual force refresh must honor active cooldown.
        currentNow += 60_000;
        const stillCooling = await readerB(true);
        expect(stillCooling.windows[1].remaining).toBe(75);
        expect(stillCooling.refreshFailed).toBe(true);
        expect(fetchUsage).toHaveBeenCalledTimes(2);
    });

    it('short-circuits expired OAuth tokens without calling Anthropic and retains cached reading as stale', async () => {
        const cachePath = makeTempCachePath();
        let currentNow = 1_790_000_000_000;
        const fetchUsage = vi.fn().mockResolvedValueOnce({
            statusCode: 200,
            body: { seven_day: { utilization: 30, resets_at: '2026-12-16T00:00:00Z' } },
        });
        let expiresAt = currentNow + 3_600_000;

        const reader = createClaudeQuotaReader({
            readCredential: async () => baseCred(expiresAt),
            fetchUsage,
            cachePath,
            now: () => currentNow,
        });

        const ok = await reader(false);
        expect(ok.windows[1].remaining).toBe(70);
        expect(fetchUsage).toHaveBeenCalledTimes(1);

        currentNow += 400_000;
        expiresAt = currentNow - 1_000; // expired
        const expired = await reader(true);
        expect(expired.stale).toBe(true);
        expect(expired.refreshFailed).toBe(true);
        expect(expired.windows[1].remaining).toBe(70);
        expect(fetchUsage).toHaveBeenCalledTimes(1);
    });
});
