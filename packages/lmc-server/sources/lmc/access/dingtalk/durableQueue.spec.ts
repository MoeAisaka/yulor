import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDingtalkQueue } from './durableQueue';

describe('DingTalk durable recovery', () => {
    let directory: string;
    let now: number;
    const create = () => createDingtalkQueue<number>('bot', { directory, now: () => now, retentionMs: 60_000 });
    const file = () => {
        const folder = join(directory, 'lmc-dingtalk-queue');
        return join(folder, readdirSync(folder)[0]);
    };
    beforeEach(() => {
        directory = mkdtempSync(join(tmpdir(), 'ding-journal-'));
        now = 1000;
        vi.stubEnv('LMC_MASTER_KEY', '72'.repeat(32));
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        rmSync(directory, { recursive: true, force: true });
    });

    it('keeps the protected target until the response succeeds, then deduplicates across restarts', async () => {
        const queue = create();
        const target = { accountId: 'original-account', sessionId: 'original-session', posted: true };
        queue.start(async (_, __, journal) => {
            journal.checkpoint(target);
            return true;
        });
        await queue.record('message', 1)();
        queue.stop();
        const snapshot = readFileSync(file(), 'utf8');
        expect(snapshot).not.toContain('original-');
        expect(JSON.parse(snapshot)[0]).toHaveProperty('target');
        now += 15_000;
        const next = create();
        const seen: unknown[] = [];
        next.start(async (_, __, journal) => {
            seen.push(journal.target, journal.created);
            journal.replied();
            return false; // shutdown immediately after the reply
        });
        await next.record('message', 2)();
        next.stop();
        expect(seen).toEqual([target, 1000]);
        expect(readFileSync(file(), 'utf8')).not.toMatch(/sealed|target/);
    });

    it('expires pending rows by creation time and isolates unreadable rows from healthy work', async () => {
        const queue = create();
        queue.record('old', 0);
        now += 40_000;
        queue.record('bad', 1);
        queue.record('ok', 2);
        const rows = JSON.parse(readFileSync(file(), 'utf8'));
        rows[1].sealed = 'invalid';
        writeFileSync(file(), JSON.stringify(rows));
        now += 20_001;
        const seen: number[] = [];
        queue.start(async n => { seen.push(n); return true; });
        await new Promise(resolve => setImmediate(resolve));
        await queue.recover();
        queue.stop();
        expect(seen).toEqual([2]);
        expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject([{ quarantined: true }, { done: now }]);
    });

    it('drains independent deliveries with a bounded pool', async () => {
        const queue = create();
        for (let i = 0; i < 10; i++) queue.record(String(i), i);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const seen: number[] = [];
        queue.start(async n => { seen.push(n); await gate; return true; });
        expect(seen).toEqual([0, 1, 2, 3]);
        release();
        await new Promise(resolve => setImmediate(resolve));
        queue.stop();
        expect(seen).toHaveLength(10);
    });

    it('treats duplicate journal.replied() calls as idempotent without throwing', async () => {
        const queue = create();
        queue.start(async (_, __, journal) => {
            journal.replied();
            expect(() => journal.replied()).not.toThrow();
            return true;
        });
        await queue.record('dup-replied', 1)();
        queue.stop();
        expect(readFileSync(file(), 'utf8')).not.toMatch(/sealed|target/);
    });

    it('reschedules pending retryable entries when the retry timer fires during an active drain', async () => {
        vi.useFakeTimers();
        try {
            const queue = create();
            queue.record('slow', 1);
            queue.record('flaky', 2);
            let releaseSlow!: () => void;
            const slowGate = new Promise<void>(resolve => { releaseSlow = resolve; });
            let retryAttempts = 0;
            queue.start(async n => {
                if (n === 1) { await slowGate; return true; }
                retryAttempts++;
                return retryAttempts >= 2;
            });
            await Promise.resolve();
            await Promise.resolve();
            expect(retryAttempts).toBe(1);
            // Advance past the 10s backoff while the slow item still holds drainPending().
            now += 11_000;
            await vi.advanceTimersByTimeAsync(10_500);
            expect(retryAttempts).toBe(1);
            releaseSlow();
            await vi.advanceTimersByTimeAsync(0);
            // The rescan triggered right after the active drain finishes delivers the backed-off item.
            expect(retryAttempts).toBe(2);
            queue.stop();
        } finally {
            vi.useRealTimers();
        }
    });
});
