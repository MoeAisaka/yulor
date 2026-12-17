import { describe, expect, it } from 'vitest';
import { describeRole } from './roles';

describe('current execution policy in both role briefings', () => {
    const hub = describeRole({ role: 'hub', workers: [] }, 'fixture')!;
    const worker = describeRole({ role: 'worker', hub: { sessionId: 'hub', by: 'manual', boundAt: 1 } }, 'fixture')!;
    it('selects the executor machine catalog without a fixed model matrix', () => {
        expect(hub).toContain('catalog published by the executor machine');
        expect(hub).toContain('experiment');
        expect(hub).toContain('model and effort explicitly');
        expect(hub + worker).not.toMatch(/gpt-\d|claude-(opus|sonnet)|Fable \d|Model matrix/);
    });
    it('treats ordinary sessions as implicit hubs and keeps wake-first reuse, one return and quota-only handoff aligned', () => {
        const implicitHub = describeRole(undefined, 'fixture-default')!;
        expect(implicitHub).toContain('Hub fixture-default');
        expect(hub).toContain('Wake-first reuse & auto-archive');
        expect(hub).toContain('Pragmatic DIRECT vs worker routing');
        expect(hub).toContain('never force-spawn a worker just to delegate');
        for (const text of [hub, worker]) {
            expect(text).toContain('two attempts');
            expect(text).toContain('blocked: quota');
            expect(text).toContain('deadline');
            expect(text).toMatch(/cannot subdelegate|Do not subdelegate/);
        }
        expect(hub).toContain('Other blocked, rejected or in-flight tasks cannot change executor');
        expect(hub).toContain('Configuration/review receipts require no extra acknowledgement');
    });
    it('empowers the Hub to autonomously select CLI, model, effort, and host concurrency from live machine capabilities and quotas', () => {
        expect(hub).toContain('Autonomous CLI, model, effort, concurrency & hardware selection');
        expect(hub).toContain('list_machines');
        expect(hub).toContain('get_quota_status');
        expect(hub).toContain('quota headroom');
        expect(hub).toContain('concurrency headroom');
        expect(hub).toContain('proactively switch CLI');
        expect(hub).toContain('review_report(accepted)');
    });
    it('is shorter than the a82c26c1 role text for equal identities', () => {
        expect(hub.length).toBeLessThanOrEqual(5680);
        expect(worker.length).toBeLessThanOrEqual(1184);
    });
});
