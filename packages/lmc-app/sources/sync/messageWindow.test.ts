import { createReducer, reducer } from './reducer/reducer';
import { compareDisplayMessages } from './messageDisplayOrder';
import { describe, expect, it } from 'vitest';

import type { NormalizedMessage } from './typesRaw';
import {
    derivedMessagesEqual,
    estimateNormalizedMessageBytes,
    mergeAndSelectMessageWindow,
    rebuildDerivedMessageWindow,
} from './messageWindow';

function user(id: string, createdAt: number, text = id): NormalizedMessage {
    return {
        id,
        localId: `local-${id}`,
        createdAt,
        isSidechain: false,
        role: 'user',
        content: { type: 'text', text },
        serverSeq: createdAt,
    };
}

function agent(id: string, createdAt: number, text = id): NormalizedMessage {
    return {
        id,
        localId: null,
        createdAt,
        isSidechain: false,
        role: 'agent',
        content: [{ type: 'text', text, uuid: id, parentUUID: null }],
        serverSeq: createdAt,
    };
}

function ready(id: string, seq: number): NormalizedMessage {
    return { id, localId: null, createdAt: seq, serverSeq: seq, role: 'event', isSidechain: false, content: { type: 'ready' } };
}

describe('completed turn retention', () => {
    const a = [user('a', 1), agent('a-output', 2), ready('a-end', 3)];
    const b = [user('b', 4), agent('b-output', 5), ready('b-end', 6)];
    const c = [user('c', 7), agent('c-output', 8)];
    it('keeps A B and all of active C without truncating large output', () => {
        const huge = agent('large', 9, 'x'.repeat(600000));
        const result = mergeAndSelectMessageWindow([...a, ...b], [...c, huge], 'newest');
        expect(result.messages).toEqual([...a, ...b, ...c, huge]);
        expect(result.compactedIds).toEqual([]);
        expect(result.evictedIds).toEqual([]);
    });
    it('evicts A only when C ends, keeping full B and C', () => {
        const end = ready('c-end', 9);
        const result = mergeAndSelectMessageWindow([...a, ...b, ...c], [end], 'newest');
        expect(result.messages).toEqual([...b, ...c, end]);
        expect(result.evictedIds).toEqual(a.map(m => m.id));
    });
    it('does not treat mid-turn user replies or sidechain ready as completed turns', () => {
        const incoming = [user('answer', 9), agent('more', 10), { ...ready('child-end', 11), isSidechain: true }];
        expect(mergeAndSelectMessageWindow([...a, ...b, ...c], incoming, 'newest').evictedIds).toEqual([]);
    });
    it('keeps reloaded A during updates and duplicate replay until D completes', () => {
        const end = ready('c-end', 9);
        const reloaded = mergeAndSelectMessageWindow([...b, ...c, end], a, 'older').messages;
        expect(reloaded).toEqual([...a, ...b, ...c, end]);
        const active = mergeAndSelectMessageWindow(reloaded, [end, user('d', 10), agent('d-output', 11)], 'newest');
        expect(active.evictedIds).toEqual([]);
        expect(mergeAndSelectMessageWindow(active.messages, [ready('d-end', 12)], 'newest').messages.map(m => m.id)).toEqual(['c', 'c-output', 'c-end', 'd', 'd-output', 'd-end']);
    });
    it('ignores consecutive ready markers and retains messages without lifecycle evidence', () => {
        expect(mergeAndSelectMessageWindow([], [...a, ready('duplicate-a-end', 3.5), ...b], 'newest').evictedIds).toEqual([]);
        const long = Array.from({ length: 1000 }, (_, i) => agent('m' + i, i));
        expect(mergeAndSelectMessageWindow([], long, 'newest').messages).toEqual(long);
    });
    it('retains pre-cutoff queued prompts and attachments consumed inside kept turns while keeping windowStartSeq on the contiguous slice', () => {
        const queuedForA: NormalizedMessage = {
            ...user('q-a-user', 1, 'queued for A'),
            localId: 'q-a',
            serverSeq: 1,
            meta: { sentFrom: 'web', intent: 'queue', queueKey: 'q-a' },
        };
        const releaseA: NormalizedMessage = {
            id: 'rel-a',
            localId: null,
            createdAt: 2,
            serverSeq: 2,
            role: 'event',
            isSidechain: false,
            content: { type: 'queue-released', keys: ['q-a'] },
        };
        const queuedAttachment: NormalizedMessage = {
            id: 'q-file',
            localId: 'local-q-file',
            createdAt: 3,
            serverSeq: 3,
            isSidechain: false,
            role: 'agent',
            meta: { queueKey: 'q-c' },
            content: [{ type: 'tool-call', id: 'q-file', name: 'file', input: {}, description: null, uuid: 'q-file', parentUUID: null }],
        };
        const queuedForC: NormalizedMessage = {
            ...user('q-c-user', 4, 'queued during A for C'),
            localId: 'q-c',
            serverSeq: 4,
            meta: { sentFrom: 'web', intent: 'queue', queueKey: 'q-c' },
        };
        const stillWaiting: NormalizedMessage = {
            ...user('q-pending', 5, 'still waiting in queue'),
            localId: 'q-pending',
            serverSeq: 5,
            meta: { sentFrom: 'web', intent: 'queue', queueKey: 'q-pending' },
        };
        const turnA = [queuedForA, releaseA, queuedAttachment, queuedForC, stillWaiting, agent('a-output', 6), ready('a-end', 7)];
        const turnB = [agent('b-output', 8), ready('b-end', 9)];
        const releaseC: NormalizedMessage = {
            id: 'rel-c',
            localId: null,
            createdAt: 10,
            serverSeq: 10,
            role: 'event',
            isSidechain: false,
            content: { type: 'queue-released', keys: ['q-c'] },
        };
        const turnC = [releaseC, agent('c-output', 11)];
        const endC = ready('c-end', 12);

        const result = mergeAndSelectMessageWindow([...turnA, ...turnB, ...turnC], [endC], 'newest');
        expect(result.messages.map(m => m.id)).toEqual([
            'q-file',
            'q-c-user',
            'q-pending',
            'b-output',
            'b-end',
            'rel-c',
            'c-output',
            'c-end',
        ]);
        expect(result.evictedIds).toEqual(['q-a-user', 'rel-a', 'a-output', 'a-end']);
        expect(result.windowStartSeq).toBe(8);
    });

    it('retains the preceding human turn across consecutive overnight routine turns up to the routine cap', () => {
        const routine = (n: number, baseSeq: number, payload = `sync ${n} ok`): NormalizedMessage[] => [
            {
                ...user(`r${n}-u`, baseSeq, `run sync ${n}`),
                meta: { routineId: `rt_${n}`, displayText: `[定时巡检 · 同步 ${n}] run sync ${n}`, sentFrom: 'web' },
            },
            agent(`r${n}-a`, baseSeq + 1, payload),
            ready(`r${n}-end`, baseSeq + 2),
        ];

        const h1 = [user('h1', 1, 'earlier'), agent('h1-out', 2, 'done 1'), ready('h1-end', 3)];
        const h2 = [user('h2', 4, 'main work'), agent('h2-out', 5, '已完成。\n<!-- yulor-next: 检查下一步方案 -->'), ready('h2-end', 6)];

        // Stream 4 overnight routines after h2: h1 is evicted, h2 + r1..r4 stay resident.
        let windowMsgs: NormalizedMessage[] = [...h1, ...h2];
        for (let i = 1; i <= 4; i++) {
            const r = routine(i, 10 + i * 10);
            const res = mergeAndSelectMessageWindow(windowMsgs, r, 'newest');
            windowMsgs = res.messages;
        }
        expect(windowMsgs.some(m => m.id === 'h1')).toBe(false);
        expect(windowMsgs.some(m => m.id === 'h2-out')).toBe(true);
        for (let i = 1; i <= 4; i++) {
            expect(windowMsgs.some(m => m.id === `r${i}-a`)).toBe(true);
        }

        // Once the user replies and that human turn finishes, older routines and h2 are evicted cleanly.
        const h3 = [user('h3', 90, 'next task'), agent('h3-out', 91, 'done 3'), ready('h3-end', 92)];
        const afterHuman = mergeAndSelectMessageWindow(windowMsgs, h3, 'newest');
        expect(afterHuman.messages.some(m => m.id === 'h2-out')).toBe(false);
        expect(afterHuman.messages.some(m => m.id === 'r3-a')).toBe(false);
        expect(afterHuman.messages.some(m => m.id === 'r4-a')).toBe(true);
        expect(afterHuman.messages.some(m => m.id === 'h3-out')).toBe(true);
    });

    it('falls back to the default 2-turn window for routine-only sessions, >10 trailing routines, or oversized routines', () => {
        const routine = (n: number, baseSeq: number, payload = `sync ${n} ok`): NormalizedMessage[] => [
            {
                ...user(`ro${n}-u`, baseSeq, `run ${n}`),
                meta: { routineId: `rt_${n}`, sentFrom: 'web' },
            },
            agent(`ro${n}-a`, baseSeq + 1, payload),
            ready(`ro${n}-end`, baseSeq + 2),
        ];

        // Pure routine-only session has no human anchor to preserve -> keeps only last 2 turns.
        let routineOnly: NormalizedMessage[] = [];
        for (let i = 1; i <= 4; i++) {
            routineOnly = mergeAndSelectMessageWindow(routineOnly, routine(i, i * 10), 'newest').messages;
        }
        expect(routineOnly.map(m => m.id)).toEqual(['ro3-u', 'ro3-a', 'ro3-end', 'ro4-u', 'ro4-a', 'ro4-end']);

        // 10 routines after a human turn still keep the human anchor; the 11th drops back to last 2.
        const h = [user('h-anchor', 1, 'hi'), agent('h-anchor-out', 2, 'ok'), ready('h-anchor-end', 3)];
        let tenRoutines: NormalizedMessage[] = [...h];
        for (let i = 1; i <= 10; i++) {
            tenRoutines = mergeAndSelectMessageWindow(tenRoutines, routine(i, 100 + i * 10), 'newest').messages;
        }
        expect(tenRoutines.some(m => m.id === 'h-anchor-out')).toBe(true);
        const eleventh = mergeAndSelectMessageWindow(tenRoutines, routine(11, 300), 'newest');
        expect(eleventh.messages.some(m => m.id === 'h-anchor-out')).toBe(false);
        expect(eleventh.messages.map(m => m.id)).toEqual(['ro10-u', 'ro10-a', 'ro10-end', 'ro11-u', 'ro11-a', 'ro11-end']);

        // Oversized routine (>2 MB) stops bridging so heap stays bounded.
        const huge = 'x'.repeat(1_200_000); // ~2.4 MB in UTF-16 estimate
        const withHuge = mergeAndSelectMessageWindow(
            [...h, ...routine(1, 20, huge), ...routine(2, 30)],
            routine(3, 40),
            'newest',
        );
        expect(withHuge.messages.some(m => m.id === 'h-anchor-out')).toBe(false);
        expect(withHuge.messages.some(m => m.id === 'ro1-a')).toBe(false);
        expect(withHuge.messages.some(m => m.id === 'ro2-a')).toBe(true);
        expect(withHuge.messages.some(m => m.id === 'ro3-a')).toBe(true);
    });

    it('classifies queued routines and human prompts quoting routine headers accurately', () => {
        const h1 = [user('h1', 1, 'old'), agent('h1-out', 2, 'old out'), ready('h1-end', 3)];
        // Human message quoting a routine header from web must NOT be treated as a routine turn.
        const humanQuote = [
            { ...user('hq', 4, '[定时巡检 · 早报] 为什么没跑？'), meta: { sentFrom: 'web' } },
            agent('hq-out', 5, '排查完了。\n<!-- yulor-next: 补一个告警重试 -->'),
            ready('hq-end', 6),
        ];
        // Routine queued during hq, released in r1, followed by r2.
        const queuedRoutinePrompt: NormalizedMessage = {
            ...user('qr1-u', 5, 'sync 1'),
            localId: 'qr1',
            serverSeq: 5.5,
            meta: { routineId: 'rt_q1', queueKey: 'qr1', sentFrom: 'web' },
        };
        const r1: NormalizedMessage[] = [
            { id: 'rel-qr1', localId: null, createdAt: 7, serverSeq: 7, role: 'event', isSidechain: false, content: { type: 'queue-released', keys: ['qr1'] } },
            agent('r1-a', 8, 'sync 1 ok'),
            ready('r1-end', 9),
        ];
        const r2: NormalizedMessage[] = [
            { ...user('r2-u', 10, 'sync 2'), meta: { routineId: 'rt_2', sentFrom: 'web' } },
            agent('r2-a', 11, 'sync 2 ok'),
            ready('r2-end', 12),
        ];

        const afterR1 = mergeAndSelectMessageWindow([...h1, ...humanQuote, queuedRoutinePrompt], r1, 'newest');
        const afterR2 = mergeAndSelectMessageWindow(afterR1.messages, r2, 'newest');
        expect(afterR2.messages.some(m => m.id === 'h1')).toBe(false);
        expect(afterR2.messages.some(m => m.id === 'hq-out')).toBe(true);
        expect(afterR2.messages.some(m => m.id === 'r1-a')).toBe(true);
        expect(afterR2.messages.some(m => m.id === 'r2-a')).toBe(true);
    });

    it('bridges self-woken promptless turns mixed with routines while keeping oversized self-wakeups bounded', () => {
        const routine = (n: number, baseSeq: number): NormalizedMessage[] => [
            { ...user(`mr${n}-u`, baseSeq, `sync ${n}`), meta: { routineId: `rt_m${n}`, sentFrom: 'web' } },
            agent(`mr${n}-a`, baseSeq + 1, `sync ${n} ok`),
            ready(`mr${n}-end`, baseSeq + 2),
        ];
        const wakeup = (id: string, baseSeq: number, payload = 'wakeup ok'): NormalizedMessage[] => [
            agent(`${id}-a`, baseSeq, payload),
            ready(`${id}-end`, baseSeq + 1),
        ];
        const h1 = [user('mh1', 1, 'earlier'), agent('mh1-out', 2, 'done 1'), ready('mh1-end', 3)];
        const h2 = [user('mh2', 4, 'main'), agent('mh2-out', 5, 'done 2'), ready('mh2-end', 6)];

        // h1 h2 r1 w1 r2 r3 -> keeps h2 r1 w1 r2 r3, evicts h1
        let seqA: NormalizedMessage[] = [...h1, ...h2];
        for (const chunk of [routine(1, 10), wakeup('w1', 20), routine(2, 30), routine(3, 40)]) {
            seqA = mergeAndSelectMessageWindow(seqA, chunk, 'newest').messages;
        }
        expect(seqA.some(m => m.id === 'mh1')).toBe(false);
        expect(seqA.some(m => m.id === 'mh2-out')).toBe(true);
        expect(seqA.some(m => m.id === 'w1-a')).toBe(true);

        // h1 h2 r1 r2 w1 r3 r4 -> keeps h2 through r4
        let seqB: NormalizedMessage[] = [...h1, ...h2];
        for (const chunk of [routine(1, 10), routine(2, 20), wakeup('w2', 30), routine(3, 40), routine(4, 50)]) {
            seqB = mergeAndSelectMessageWindow(seqB, chunk, 'newest').messages;
        }
        expect(seqB.some(m => m.id === 'mh2-out')).toBe(true);
        expect(seqB.some(m => m.id === 'w2-a')).toBe(true);

        // h1 h2 r1 r2 w1 -> keeps h2 r1 r2 w1
        let seqC: NormalizedMessage[] = [...h1, ...h2];
        for (const chunk of [routine(1, 10), routine(2, 20), wakeup('w3', 30)]) {
            seqC = mergeAndSelectMessageWindow(seqC, chunk, 'newest').messages;
        }
        expect(seqC.some(m => m.id === 'mh2-out')).toBe(true);
        expect(seqC.some(m => m.id === 'w3-a')).toBe(true);

        // Oversized (>2 MB) self-woken turn stops bridging and is evicted
        const hugeWakeup = wakeup('w-huge', 20, 'x'.repeat(1_200_000));
        const afterHuge = mergeAndSelectMessageWindow(
            [...h1, ...h2, ...hugeWakeup, ...routine(2, 30)],
            routine(3, 40),
            'newest',
        );
        expect(afterHuge.messages.some(m => m.id === 'mh2-out')).toBe(false);
        expect(afterHuge.messages.some(m => m.id === 'w-huge-a')).toBe(false);
        expect(afterHuge.messages.some(m => m.id === 'mr2-a')).toBe(true);
        expect(afterHuge.messages.some(m => m.id === 'mr3-a')).toBe(true);

        // Truncated human head (no user prompt at index 0) followed by 3 routines still stays anchored
        const truncatedHead = [agent('head-a', 1, 'truncated reply'), ready('head-end', 2)];
        let seqTrunc: NormalizedMessage[] = [...truncatedHead];
        for (const chunk of [routine(1, 10), routine(2, 20), routine(3, 30)]) {
            seqTrunc = mergeAndSelectMessageWindow(seqTrunc, chunk, 'newest').messages;
        }
        expect(seqTrunc.some(m => m.id === 'head-a')).toBe(true);
    });
});

describe('derivedMessagesEqual', () => {
    it('treats structurally identical plain-data graphs as equal', () => {
        expect(derivedMessagesEqual(
            { id: 'a', kind: 'text', children: [{ text: 'hi', done: true }], count: 2 },
            { id: 'a', kind: 'text', children: [{ text: 'hi', done: true }], count: 2 },
        )).toBe(true);
    });

    it('detects nested differences, missing keys, and array-length changes', () => {
        expect(derivedMessagesEqual({ a: [1, 2] }, { a: [1, 2, 3] })).toBe(false);
        expect(derivedMessagesEqual({ a: { b: 1 } }, { a: { b: 2 } })).toBe(false);
        expect(derivedMessagesEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
        expect(derivedMessagesEqual(null, {})).toBe(false);
    });
});

describe('rebuildDerivedMessageWindow', () => {
    it('replays the same sources to the same derived ids', () => {
        // Derived ids must be deterministic: a trim-triggered rebuild that
        // renumbered rows gave every row a new React key and flashed the chat.
        const sources = [
            user('u1', 1, 'prompt'),
            agent('a1', 2, 'reply'),
            agent('a2', 3, 'more'),
        ];
        const first = rebuildDerivedMessageWindow(sources);
        const second = rebuildDerivedMessageWindow(sources);
        expect(first.messages.length).toBeGreaterThan(0);
        expect(second.messages.map((message) => message.id))
            .toEqual(first.messages.map((message) => message.id));
    });


    it('releases reducer dedupe and rendered entries for evicted sources', () => {
        const selected = mergeAndSelectMessageWindow(
            [],
            [agent('m1', 1), ready('end1', 2), agent('m2', 3), ready('end2', 4), agent('m3', 5), ready('end3', 6)],
            'newest',
        );

        const rebuilt = rebuildDerivedMessageWindow(selected.messages, null);

        expect(rebuilt.reducerState.messageIds.has('m1')).toBe(false);
        expect(rebuilt.reducerState.messageIds.has('m2')).toBe(true);
        expect(rebuilt.reducerState.messageIds.has('m3')).toBe(true);
        expect(rebuilt.messages.map((message) => message.kind === 'agent-text' ? message.text : message.kind))
            .toEqual(['m3', 'm2']);
        expect(Object.keys(rebuilt.messagesMap)).toHaveLength(2);
    });

    it('regenerates a pending permission independently of retained history', () => {
        const rebuilt = rebuildDerivedMessageWindow([], {
            requests: {
                permission1: {
                    tool: 'Bash',
                    arguments: { command: 'pwd' },
                    createdAt: 123,
                },
            },
            completedRequests: {},
        } as any);

        expect(rebuilt.messages).toHaveLength(1);
        const message = rebuilt.messages[0];
        expect(message.kind).toBe('tool-call');
        expect(message.kind === 'tool-call' && message.tool.permission).toMatchObject({
            id: 'permission1',
            status: 'pending',
        });
    });
});


describe('display ordering across clock changes', () => {
    it('preserves server order when a newer message has an older device timestamp', () => {
        const older = { ...agent('older', 2000), serverSeq: 10 };
        const newer = { ...agent('newer', 1000), serverSeq: 11 };
        const result = rebuildDerivedMessageWindow([older, newer]);
        expect(result.messages.map(m => m.kind === 'agent-text' ? m.text : '')).toEqual(['newer', 'older']);
    });
});


describe('incremental display ordering', () => {
    it('keeps equal-time messages in server order across reverse arrival batches', () => {
        const state = createReducer();
        const newest = reducer(state, [{ ...agent('new', 1000), serverSeq: 11 }]).messages;
        const older = reducer(state, [{ ...agent('old', 1000), serverSeq: 10 }]).messages;
        expect([...older, ...newest].sort(compareDisplayMessages).map(m => m.kind === 'agent-text' ? m.text : '')).toEqual(['new', 'old']);
    });
});
