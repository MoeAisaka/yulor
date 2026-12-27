import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/tools/knownTools', () => ({ knownTools: {} }));
vi.mock('@/text', () => ({ t: (key: string) => key, isChineseLanguage: () => true }));

import { groupMessagesForDisplay } from '@/hooks/useGroupedMessages';
import { resolvePatrolWakeup } from './patrolWakeup';

const at = (text: string, displayText?: string, meta?: object) => resolvePatrolWakeup({ text, displayText, meta } as any);

describe('resolvePatrolWakeup', () => {
    it('reads what the app, the runner and a mission send', () => {
        expect(at('Check the logs', '[定时巡检 · 早报] Check the logs', { routineId: 'r1', sentFrom: 'web' })).toEqual({ kind: 'routine', title: '早报', prompt: 'Check the logs' });
        expect(at('Check\nthe logs', '[Scheduled Routine · Morning]', { routineId: 'r1' })).toEqual({ kind: 'routine', title: 'Morning', prompt: 'Check\nthe logs' });
        expect(at('Next step', '[Autopilot · Ship it]', { missionDispatch: true })).toEqual({ kind: 'autopilot', title: 'Ship it', prompt: 'Next step' });
        expect(at('Next step', '[Autopilot · Ship it]')).toMatchObject({ kind: 'autopilot', title: 'Ship it' });
    });
    it('goes by the mark alone when there is no header', () => {
        expect(at('Check', undefined, { routineId: 'r1' })).toEqual({ kind: 'routine', title: '', prompt: 'Check' });
        expect(at('Go on', undefined, { missionDispatch: true })).toEqual({ kind: 'autopilot', title: '', prompt: 'Go on' });
        expect(at('Check', undefined, { routineId: ' ' })).toBeNull();
    });
    it('unwraps a routine relayed by another host', () => {
        const note = 'This scheduled routine was triggered on behalf of your user (relayed via another online host). Run the routine directly; do not reply with send_to_session.';
        expect(at(`[scheduled routine · 早报]\n${note}\n\n[定时巡检 · 早报]\nCheck the logs\nand report`)).toEqual({ kind: 'routine', title: '早报', prompt: 'Check the logs\nand report' });
        expect(at(`[scheduled routine]\n${note}\n\nCheck`)).toEqual({ kind: 'routine', title: '', prompt: 'Check' });
    });
    it('keeps brackets that belong to the title', () => {
        expect(at('Go', '[定时巡检 · [P0] 线上] Go', { routineId: 'r' })?.title).toBe('[P0] 线上');
        expect(at('Go', '[Scheduled Routine · [P0] Live]', { routineId: 'r' })?.title).toBe('[P0] Live');
    });
    it('never takes a person\'s words for a wakeup', () => {
        for (const text of ['定时巡检 · 早报 为什么没跑', '[定时巡检 · 早报] 为什么没跑？', 'See [Autopilot · Ship it]', '[Autopilot] stop', '[Scheduled Routine · x] failed', '[from your hub · x]\n\nhi', 'autopilot', '']) expect(at(text)).toBeNull();
        // Pasted whole, header line and all, it is still typed in the app.
        expect(at('[定时巡检 · 早报]\nwhy did this fail', undefined, { sentFrom: 'web' })).toBeNull();
    });
});

describe('files next to a wakeup', () => {
    const file = { kind: 'tool-call', id: 'f', localId: null, createdAt: 1_000, children: [], tool: { name: 'file', state: 'completed', input: { ref: 'x', name: 'a.png' }, createdAt: 1, startedAt: 1, completedAt: 1, description: null } } as any;
    const prompt = (meta?: object) => ({ kind: 'user-text', id: 'u', localId: 'l', createdAt: 1_001, text: 'Check', meta }) as any;
    const hosted = (message: any) => (groupMessagesForDisplay([message, file], false) as any[]).find((item) => item.message?.id === 'u')?.attachedFiles;
    it('stay on their own, and still join a typed prompt', () => {
        expect(hosted(prompt({ routineId: 'r1' }))).toBeUndefined();
        expect(hosted(prompt())).toHaveLength(1);
    });
});
