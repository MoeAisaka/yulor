import { describe, expect, it } from 'vitest';
import { describeQueueEntry, isInterSessionQueueKind, parseQueuePreview, splitDutyTitle } from './queuePreview';

describe('queue strip entries that are mail, not typed prompts', () => {
    it('names a worker report by the worker, not by its routing header', () => {
        expect(parseQueuePreview('[from your worker · MacMini · Claude · 【部署】company-base] This is your worker session (abc) reporting.'))
            .toEqual({ kind: 'workerReport', from: '【部署】company-base' });
    });
    it('recognises hub tasks, other agent mail and takeover briefings', () => {
        expect(parseQueuePreview('[from your hub · MacMini · Claude · 【产品】 Yulor] This is your hub session')).toEqual({ kind: 'hubTask', from: '【产品】 Yulor' });
        expect(parseQueuePreview('[agent mail from MacBook · Codex · 【总控】MacBook] This is another agent')).toEqual({ kind: 'agentMail', from: '【总控】MacBook' });
        expect(parseQueuePreview('[handoff from Antigravity] You are taking over')).toEqual({ kind: 'handoff', from: 'Antigravity' });
    });
    it('still recognises a header the strip cut off before its closing bracket', () => {
        expect(parseQueuePreview('[from your worker · yukinamnideMini · Claude · 【部署】company-134-base-egr…')).toEqual({ kind: 'workerReport', from: '【部署】company-134-base-egr' });
        expect(parseQueuePreview('[from your worker · yu…')).toEqual({ kind: 'workerReport', from: '' });
    });
    it('recognises scheduled routines (local, remote-relayed, truncated, and legacy wrapped)', () => {
        expect(parseQueuePreview('[scheduled routine · Nightly Patrol]\nThis scheduled routine was triggered'))
            .toEqual({ kind: 'routine', from: 'Nightly Patrol' });
        expect(parseQueuePreview('[定时巡检 · 每日巡检]\n检查状态'))
            .toEqual({ kind: 'routine', from: '每日巡检' });
        expect(parseQueuePreview('[scheduled routine · Long Routine Title…'))
            .toEqual({ kind: 'routine', from: 'Long Routine Title' });
        expect(parseQueuePreview('[agent mail from HostA · Antigravity · Unrelated]\nThis is another agent.\n\n[定时巡检 · 回归巡检]\n检查状态'))
            .toEqual({ kind: 'routine', from: '回归巡检' });
    });
    it('leaves a person\'s own prompt alone, even one that quotes a header', () => {
        expect(parseQueuePreview('额度卡片的样式和风格、能力最好能统一')).toBeNull();
        expect(parseQueuePreview('看一下 [from your worker · x] 这条')).toBeNull();
        expect(parseQueuePreview('')).toBeNull();
        expect(parseQueuePreview(undefined)).toBeNull();
    });
});

describe('describeQueueEntry', () => {
    it('splits a worker report into duty, title and host/engine source detail', () => {
        expect(describeQueueEntry('[from your worker · MacMini · Claude · 【部署】company-base] This is your worker'))
            .toEqual({ kind: 'workerReport', duty: '部署', title: 'company-base', sourceDetail: 'MacMini · Claude' });
    });
    it('reads bracketed duties and titles without a duty', () => {
        expect(splitDutyTitle('[coding] Yulor')).toEqual({ duty: 'coding', title: 'Yulor' });
        expect(describeQueueEntry('[from your hub · Mac · Codex · Yulor] go')).toMatchObject({ kind: 'hubTask', duty: null, title: 'Yulor', sourceDetail: 'Mac · Codex' });
        expect(describeQueueEntry('[handoff from Antigravity] You are taking over')).toEqual({ kind: 'handoff', duty: null, title: 'Antigravity', sourceDetail: null });
        expect(describeQueueEntry('[agent mail from Box · Codex · 【总控】Box] hi')).toMatchObject({ kind: 'agentMail', duty: '总控', title: 'Box', sourceDetail: 'Box · Codex' });
    });
    it('keeps routines from the full text and treats anything else as the person’s own prompt', () => {
        expect(describeQueueEntry('[agent mail from A · B · Unrelated] x', '[agent mail from A · B · Unrelated]\nx\n\n[定时巡检 · Legacy Check]\nrun'))
            .toEqual({ kind: 'routine', duty: null, title: 'Legacy Check', sourceDetail: null });
        expect(describeQueueEntry('Run unit tests next')).toEqual({ kind: 'me', duty: null, title: 'Run unit tests next', sourceDetail: null });
        expect(describeQueueEntry('')).toMatchObject({ kind: 'me', title: '' });
    });
    it('marks only mail and orchestration as coming from another session', () => {
        expect(['me', 'routine', 'workerReport', 'hubTask', 'agentMail', 'handoff'].map((kind) => isInterSessionQueueKind(kind as any)))
            .toEqual([false, false, true, true, true, true]);
        expect(splitDutyTitle('【编码】')).toEqual({ duty: '编码', title: '编码' });
    });
});
