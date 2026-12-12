import { describe, expect, it } from 'vitest';
import { OrphanedQueueScan, ORPHAN_RECOVERY_MAX_PROMPTS, type HistoryRow } from './orphanedQueueRecovery';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

let nextSeq = 1;
function at(seq: number) { nextSeq = seq; }
function row(body: unknown, opts: { ageMs?: number; localId?: string } = {}): HistoryRow {
    return { seq: nextSeq++, localId: opts.localId ?? null, createdAt: NOW - (opts.ageMs ?? MIN), body };
}
const queued = (key: string, text = 'do it', opts: { ageMs?: number; displayText?: string } = {}) =>
    row({ role: 'user', localKey: key, content: { type: 'text', text }, meta: { sentFrom: 'web', intent: 'queue', queueKey: key, ...(opts.displayText ? { displayText: opts.displayText } : {}) } }, { ageMs: opts.ageMs, localId: key });
const idleSend = (key: string, text = 'hello', opts: { ageMs?: number; meta?: Record<string, unknown> } = {}) =>
    row({ role: 'user', localKey: key, content: { type: 'text', text }, meta: { sentFrom: 'web', ...opts.meta } }, { ageMs: opts.ageMs, localId: key });
const handoff = (key: string, ageMs: number) =>
    row({ role: 'user', localKey: key, content: { type: 'text', text: '[handoff from A]\n\nGoal: continue' }, meta: { displayText: '[handoff from A]', queueKey: key } }, { ageMs, localId: key });
const released = (...keys: string[]) => row({ role: 'agent', content: { id: 'e', type: 'event', data: { type: 'queue-released', keys } } });
const withdrawn = (key: string) => row({ role: 'agent', content: { id: 'e', type: 'event', data: { type: 'queue-withdrawn', key } } });
const ready = () => row({ role: 'agent', content: { id: 'e', type: 'event', data: { type: 'ready' } } });
const output = () => row({ role: 'agent', content: { type: 'acp', data: { type: 'message', message: 'working' } } });
const attachment = (key: string) => row({ role: 'session', meta: { queueKey: key }, content: { type: 'session', data: { id: 'f', time: 1, ev: { t: 'file', ref: 'r', name: 'a.png', size: 1 } } } });

function plan(rows: HistoryRow[], pageSize = 100) {
    const scan = new OrphanedQueueScan(NOW);
    const newestFirst = [...rows].sort((a, b) => b.seq - a.seq);
    for (let i = 0; i < newestFirst.length && !scan.done; i += pageSize) scan.add(newestFirst.slice(i, i + pageSize));
    return scan.plan();
}
const keysOf = (rows: HistoryRow[]) => rows.map(r => (r.body as any).localKey ?? `att:${(r.body as any).meta.queueKey}`);

describe('orphaned queued prompt recovery', () => {
    it('re-queues a queued prompt that no runner released, and leaves released or withdrawn ones alone', () => {
        at(10);
        const rows = [idleSend('first'), released('first'), output(), queued('a'), queued('b'), queued('c'), output(), released('a'), output(), withdrawn('b'), output()];
        const result = plan(rows);
        expect(keysOf(result.deliver)).toEqual(['c']);
        expect(result.prompts).toBe(1);
        expect(result.withdraw).toEqual([]);
        expect(result.overflow).toBe(false);
    });

    it('keeps the original order and puts each attachment before its prompt', () => {
        at(10);
        const rows = [idleSend('first'), released('first'), output(), attachment('a'), queued('a'), output(), queued('b'), output()];
        expect(keysOf(plan(rows).deliver)).toEqual(['att:a', 'a', 'b']);
    });

    it('retires a stale takeover briefing with a receipt instead of running it', () => {
        at(10);
        const rows = [idleSend('first'), released('first'), output(), ready(), handoff('old-briefing', 9 * 60 * MIN)];
        const result = plan(rows);
        expect(result.deliver).toEqual([]);
        expect(result.withdraw).toEqual(['old-briefing']);
    });

    it('still delivers a briefing the previous process posted moments before it died', () => {
        at(10);
        const rows = [idleSend('first'), released('first'), output(), ready(), handoff('fresh-briefing', 2 * MIN)];
        const result = plan(rows);
        expect(keysOf(result.deliver)).toEqual(['fresh-briefing']);
        expect(result.withdraw).toEqual([]);
    });

    it('treats everything older than a consumed idle send as drained', () => {
        at(10);
        // The shape left in a real migrated session: an unreleased briefing,
        // then a person typing into an idle engine, which answered.
        const rows = [handoff('ancient-briefing', 9 * 60 * MIN), idleSend('typed', 'status?', { ageMs: 9 * 60 * MIN }), released('typed'), output(), ready()];
        const result = plan(rows);
        expect(result.deliver).toEqual([]);
        expect(result.withdraw).toEqual([]);
    });

    it('delivers a prompt typed in the gap of a takeover, when no runner was attached to see it', () => {
        at(10);
        const rows = [idleSend('first'), released('first'), output(), ready(), queued('waiting'), idleSend('gap', 'and also this', { ageMs: 30_000 })];
        expect(keysOf(plan(rows).deliver)).toEqual(['waiting', 'gap']);
    });

    it('never revives old typing, answered prompts or answers to an engine question', () => {
        at(10);
        expect(plan([idleSend('first'), released('first'), output(), idleSend('old', 'typed into a dead session', { ageMs: 3 * 60 * MIN })]).deliver).toEqual([]);
        at(10);
        expect(plan([idleSend('lost-receipt', 'ran, receipt lost', { ageMs: 30_000 }), output()]).deliver).toEqual([]);
        at(10);
        expect(plan([output(), idleSend('answer', 'yes', { ageMs: 30_000, meta: { nativeQuestionAnswer: { id: 'q' } } })]).deliver).toEqual([]);
    });

    it('finds a receipt in a newer page for a prompt in an older one', () => {
        at(10);
        const rows: HistoryRow[] = [idleSend('first'), released('first'), queued('a'), queued('b')];
        for (let i = 0; i < 250; i++) rows.push(output());
        rows.push(released('a'));
        expect(keysOf(plan(rows, 100).deliver)).toEqual(['b']);
    });

    it('delivers nothing when the history holds more waiting prompts than a queue could', () => {
        at(10);
        const rows: HistoryRow[] = [idleSend('first'), released('first')];
        for (let i = 0; i <= ORPHAN_RECOVERY_MAX_PROMPTS; i++) rows.push(queued(`q${i}`));
        const result = plan(rows);
        expect(result.overflow).toBe(true);
        expect(result.deliver).toEqual([]);
        expect(result.prompts).toBe(0);
    });

    it('ignores rows it cannot read', () => {
        at(10);
        const rows = [idleSend('first'), released('first'), row(null), row('text'), row({ role: 'user', content: { type: 'text' } }), queued('a')];
        expect(keysOf(plan(rows).deliver)).toEqual(['a']);
    });
});
