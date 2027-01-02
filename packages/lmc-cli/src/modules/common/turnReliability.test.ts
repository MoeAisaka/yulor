import { afterEach, describe, expect, it, vi } from 'vitest';
import { releaseForegroundTasks, trackBackgroundTask, type BackgroundTasks } from '@/claude/utils/backgroundTasks';
import { NativeBackgroundTasks } from '@/claude/native/backgroundTasks';
import { mapCodexMcpMessageToSessionEnvelopes } from '@/codex/utils/sessionProtocolMapper';
import { hasCurrentReply, TurnReliability, PROBE, CORRECTION, RESCUE } from './turnReliability';

function fixture(headless = false, inFlightToolTimeoutMs?: number, queued = () => false) {
    const hooks = { metadata: vi.fn<() => any>(() => null), waiting: vi.fn(() => false),
        headless: () => headless, nudge: vi.fn(), timeout: vi.fn() };
    const turn = new TurnReliability({ ...hooks, inFlightToolTimeoutMs, queued });
    turn.begin('investigate');
    return { turn, hooks };
}

describe('one logical turn across continuations', () => {
    afterEach(() => vi.useRealTimers());
    it.each(['agy', 'claude', 'codex'])('%s counts only visible text after the final tool and rescues once', engine => {
        const { turn } = fixture();
        turn.text('working');
        if (engine === 'agy') {
            turn.agyMessage({ type: 'tool-call', callId: 'c', toolName: 'write', args: {} });
            turn.agyMessage({ type: 'tool-result', callId: 'c', toolName: 'write', result: 'ok' });
            turn.agyMessage({ type: 'event', name: 'thinking', payload: { text: 'done' } });
            turn.agyMessage({ type: 'model-output', textDelta: '\n' });
        } else if (engine === 'claude') {
            turn.claudeMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c', name: 'write' }] } });
            turn.claudeMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c', content: 'ok' }] } });
            turn.claudeMessage({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'done' }, { type: 'text', text: '\n' }] } });
            turn.claudeMessage({ type: 'assistant', parent_tool_use_id: 'other', message: { content: [{ type: 'text', text: 'child' }] } });
        } else {
            for (const msg of [{ type: 'exec_command_begin', call_id: 'c', command: 'test' },
                { type: 'exec_command_end', call_id: 'c', output: 'ok' }, { type: 'agent_reasoning', text: 'done' },
                { type: 'agent_message', message: '\n' }]) {
                for (const env of mapCodexMcpMessageToSessionEnvelopes(msg, { currentTurnId: 't' }).envelopes) turn.codexMessage(env, msg);
            }
        }
        expect(turn.toolCount).toBe(1);
        expect(turn.visible).toBe(0);
        expect(turn.end(true)).toBe('retry');
        expect(RESCUE).toContain('不要调用工具');
        turn.text('\u200b \t');
        expect(turn.end(true)).toBe('failed');
        expect(turn.end(true)).toBe('finish');
        turn.begin('next');
        expect(turn.end(true)).toBe('retry');
        turn.text('final answer');
        expect(turn.end(true)).toBe('finish');
    });
    it.each(['normal', 'approval', 'reported', 'cancel', 'failed', 'waiting', 'denied', 'progress', 'command'])('skips %s', kind => {
        const { turn, hooks } = fixture();
        if (kind === 'normal') turn.text('conclusion');
        if (kind === 'approval') hooks.waiting.mockReturnValue(true);
        if (kind === 'reported') turn.report();
        if (kind === 'cancel') turn.stop();
        if (kind === 'waiting') hooks.metadata.mockReturnValue({ specialist: {}, orchestration: { role: 'hub', workers: [], board: [{ counterpart: 'w', state: 'dispatched' }] } });
        if (kind === 'denied') turn.deny();
        if (kind === 'progress') turn.checkpoint();
        if (kind === 'command') turn.begin('/compact');
        expect(turn.end(kind !== 'failed')).toBe('finish');
    });
    it.each(['AskUserQuestion', 'mcp__lmc__request_user_input_async', 'request_approval', 'await_report'])(
        'suspends rescue and timeout while waiting for %s', name => {
            vi.useFakeTimers();
            const { turn, hooks } = fixture(true);
            turn.call('a', name, {});
            vi.advanceTimersByTime(46 * 60_000);
            expect(hooks.nudge).not.toHaveBeenCalled();
            expect(hooks.timeout).not.toHaveBeenCalled();
            turn.result('a', { success: true });
            expect(turn.end(true)).toBe('retry');
            expect(turn.end(false)).toBe('finish');
            turn.begin('another question');
            turn.call('b', name, {});
            expect(turn.end(true)).toBe('finish');
        });
    it('probes at 45 minutes and times out a silent stuck tool only after the grace period', () => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        turn.call('stuck', 'bash', {});
        vi.advanceTimersByTime(30 * 60_000);
        turn.call('short', 'read', {});
        turn.result('short', {});
        turn.alive();
        vi.advanceTimersByTime(15 * 60_000 - 1);
        expect(hooks.nudge).not.toHaveBeenCalled();
        expect(hooks.timeout).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(hooks.nudge).toHaveBeenCalledOnce();
        vi.advanceTimersByTime(119_999);
        expect(hooks.timeout).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(hooks.timeout).toHaveBeenCalledOnce();
        expect(turn.end(false)).toBe('failed');
        expect(turn.failureReason).toContain('工具执行超时');
        vi.advanceTimersByTime(60_000);
        expect(hooks.timeout).toHaveBeenCalledOnce();
    });
    it.each(['text', 'tool'])('defers the long-tool deadline during recent %s progress', kind => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        turn.call('old', 'bash', {});
        vi.advanceTimersByTime(44 * 60_000);
        if (kind === 'text') turn.text('step completed');
        else {
            turn.call('other', 'read', {});
            turn.result('other', {});
        }
        vi.advanceTimersByTime(239_999);
        expect(hooks.timeout).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(hooks.nudge).toHaveBeenCalledOnce();
        turn.agyMessage({ type: 'event', name: 'thinking', payload: {} });
        vi.advanceTimersByTime(239_999);
        expect(hooks.timeout).not.toHaveBeenCalled();
        expect(hooks.nudge).toHaveBeenCalledOnce();
        vi.advanceTimersByTime(1);
        expect(hooks.nudge).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(120_000);
        expect(hooks.timeout).toHaveBeenCalledOnce();
    });
    it('protects a ten-minute foreground test after 50 minutes alongside a resident command', () => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        turn.call('background', 'bash', {});
        for (let i = 0; i < 50; i++) {
            vi.advanceTimersByTime(60_000);
            turn.alive();
        }
        turn.call('foreground', 'bash', { command: 'npm test' });
        for (const minutes of [4, 6]) {
            vi.advanceTimersByTime(minutes * 60_000);
            expect(hooks.timeout).not.toHaveBeenCalled();
            expect(hooks.nudge).not.toHaveBeenCalled();
        }
        turn.result('foreground', {});
        vi.advanceTimersByTime(240_000);
        expect(hooks.nudge).toHaveBeenCalledOnce();
        vi.advanceTimersByTime(120_000);
        expect(hooks.timeout).toHaveBeenCalledOnce();
    });
    it('respects waits and the individual deadline of each remaining tool', () => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true, 300_000);
        turn.call('first', 'bash', {});
        hooks.waiting.mockReturnValue(true);
        vi.advanceTimersByTime(60_000);
        hooks.waiting.mockReturnValue(false);
        vi.advanceTimersByTime(10_000);
        turn.call('second', 'read', {});
        turn.result('first', {});
        vi.advanceTimersByTime(299_999);
        expect(hooks.nudge).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(hooks.nudge).toHaveBeenCalledOnce();
        expect(hooks.timeout).not.toHaveBeenCalled();
        vi.advanceTimersByTime(120_000);
        expect(hooks.timeout).toHaveBeenCalledOnce();
    });
    it('exempts a ten-minute build, then restarts the full silence window', () => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        turn.call('build', 'bash', {});
        vi.advanceTimersByTime(600_000);
        expect(hooks.nudge).not.toHaveBeenCalled();
        expect(hooks.timeout).not.toHaveBeenCalled();
        turn.result('build', {});
        vi.advanceTimersByTime(240_000);
        expect(hooks.nudge).toHaveBeenCalledOnce();
        turn.stop();
    });
    it.each(['agy', 'claude', 'codex', 'tool-progress'])('keeps six minutes of %s deltas alive without counting them as answers', engine => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        for (let i = 0; i < 7; i++) {
            vi.advanceTimersByTime(60_000);
            if (engine === 'claude') turn.claudeMessage({ type: 'stream_event' });
            else if (engine === 'codex') turn.codexMessage({ role: 'agent', ev: { t: 'text', thinking: true, text: '...' } } as any, { type: 'agent_reasoning' });
            else turn.agyMessage({ type: 'event', name: engine === 'agy' ? 'thinking' : engine, payload: {} });
        }
        expect(hooks.nudge).not.toHaveBeenCalled();
        expect(hooks.timeout).not.toHaveBeenCalled();
        expect(turn.visible).toBe(0);
        expect(turn.end(true)).toBe('retry');
        turn.stop();
    });
    it('reports the wakeup reply independently of the previous turn', () => {
        const { turn } = fixture();
        turn.checkpoint();
        expect(turn.end(true)).toBe('finish');
        expect(hasCurrentReply('task finished')).toBe(true);
        turn.begin('next');
        turn.text('previous');
        turn.end(true);
        expect(hasCurrentReply(' \n\u200b')).toBe(false);
    });
    it('fails an empty provider stop but preserves genuine waits', () => {
        const { turn, hooks } = fixture();
        turn.claudeMessage({ type: 'assistant', message: { stop_reason: 'max_tokens', content: [] } });
        expect(turn.emptyProviderStop).toBe(true);
        expect(turn.end(true)).toBe('failed');
        expect(turn.failureReason).toContain('max_tokens');
        expect(turn.emptyProviderStop).toBe(false);
        turn.begin('next');
        turn.checkpoint();
        turn.claudeMessage({ type: 'result', subtype: 'error_max_turns' });
        expect(turn.end(false, 'provider_error')).toBe('failed');
        expect(turn.failureReason).toContain('error_max_turns');
        turn.begin('next');
        expect(turn.end(false, 'refusal')).toBe('failed');
        turn.begin('next');
        hooks.waiting.mockReturnValue(true);
        expect(turn.end(false, 'refusal')).toBe('finish');
    });
    it('rechecks the wait state between provider completion and the next turn', () => {
        const { turn, hooks } = fixture();
        expect(turn.canContinue).toBe(false);
        expect(turn.end(true)).toBe('retry');
        expect(turn.canContinue).toBe(true);
        hooks.waiting.mockReturnValue(true);
        expect(turn.canContinue).toBe(false);
        turn.stop();
        hooks.waiting.mockReturnValue(false);
        expect(turn.canContinue).toBe(false);
    });
    it('distinguishes SDK error classes even for identical argument failures', () => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        for (const content of ['timeout', 'timeout', 'denied', 'timeout']) {
            turn.call('a', 'read', {});
            turn.result('a', { is_error: true, content: [{ type: 'text', text: content }] });
        }
        expect(hooks.nudge).not.toHaveBeenCalled();
        turn.stop();
    });
    it('matches normalized signatures and error classes, resets on progress, corrects once', () => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        const call = (id: string, error = 'timeout', n = 1) => {
            turn.call(id, ' Read ', { file: '  a  b ', n });
            turn.result(id, { error });
        };
        call('a'); call('b'); call('c', 'denied'); call('d', 'denied', 2);
        call('e'); call('f'); turn.text('progress'); call('g'); call('h');
        expect(hooks.nudge).not.toHaveBeenCalled();
        turn.call('i', 'read', { n: 1, file: 'a b' });
        turn.result('i', { error: 'timeout 502' });
        call('j'); call('k'); call('l');
        expect(hooks.nudge).toHaveBeenCalledExactlyOnceWith(CORRECTION);
        turn.stop();
    });
    it('waits through approvals and child reviews, then probes before a single timeout', () => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        hooks.waiting.mockReturnValue(true);
        vi.advanceTimersByTime(600_000);
        hooks.waiting.mockReturnValue(false);
        hooks.metadata.mockReturnValue({ orchestration: { role: 'hub', workers: [{ sessionId: 'w' }], board: [{ counterpart: 'w', state: 'done' }] } });
        vi.advanceTimersByTime(600_000);
        hooks.metadata.mockReturnValue(null);
        vi.advanceTimersByTime(239_999);
        expect(hooks.nudge).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(hooks.nudge).toHaveBeenCalledExactlyOnceWith(PROBE);
        vi.advanceTimersByTime(119_999);
        expect(hooks.timeout).not.toHaveBeenCalled();
        vi.advanceTimersByTime(500_000);
        expect(hooks.timeout).toHaveBeenCalledOnce();
        expect(turn.end(false)).toBe('failed');
    });
    it('stops on resumed progress, terminal receipt or user abort and never probes interactive users', () => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        const human = fixture();
        vi.advanceTimersByTime(240_000);
        turn.text('answer');
        vi.advanceTimersByTime(120_000);
        turn.report();
        vi.advanceTimersByTime(500_000);
        turn.begin('next');
        turn.stop();
        vi.advanceTimersByTime(500_000);
        expect(hooks.timeout).not.toHaveBeenCalled();
        expect(hooks.nudge).toHaveBeenCalledOnce();
        expect(human.hooks.nudge).not.toHaveBeenCalled();
    });
});

describe('queued input and provider end boundaries', () => {
    afterEach(() => vi.useRealTimers());
    it.each([false, true])('does not refresh silence or a tool budget for queued input (tool=%s)', tool => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true, 300_000, () => true);
        if (tool) turn.call('tool', 'build', {});
        vi.advanceTimersByTime(420_000);
        expect(hooks.nudge).toHaveBeenCalledWith(PROBE);
        expect(hooks.timeout).toHaveBeenCalledOnce();
        expect(fixture(false, undefined, () => true).turn.end(true)).toBe('finish');
    });
    it.each(['commentary', 'final_answer', undefined])('classifies Codex phase %s at the turn boundary', phase => {
        vi.useFakeTimers();
        const { turn, hooks } = fixture(true);
        vi.advanceTimersByTime(230_000);
        const msg = { type: 'agent_message', message: 'text', phase };
        const { envelopes } = mapCodexMcpMessageToSessionEnvelopes(msg, { currentTurnId: 't' });
        expect(envelopes).toHaveLength(1);
        for (const env of envelopes) turn.codexMessage(env, msg);
        vi.advanceTimersByTime(20_000);
        expect(hooks.nudge).not.toHaveBeenCalled();
        expect(turn.visible).toBe(phase === 'commentary' ? 0 : 4);
        expect(turn.end(true)).toBe(phase === 'commentary' ? 'retry' : 'finish');
    });
    it.each([true, false])('releases a missing Claude foreground terminal event on both launchers (background=%s)', background => {
        const event = { type: 'system', subtype: 'task_started', task_type: 'local_bash', task_id: 'test', is_backgrounded: background };
        const remote: BackgroundTasks = new Map();
        const native = new NativeBackgroundTasks();
        trackBackgroundTask(remote, event);
        native.observe(event);
        expect(native.active && remote.size === 1).toBe(true);
        releaseForegroundTasks(remote);
        native.endTurn();
        for (const active of [remote.size > 0, native.active]) {
            const { turn, hooks } = fixture();
            hooks.waiting.mockReturnValue(active);
            expect(turn.end(true)).toBe(background ? 'finish' : 'retry');
            if (!background) expect(turn.end(true)).toBe('failed');
        }
    });
});
