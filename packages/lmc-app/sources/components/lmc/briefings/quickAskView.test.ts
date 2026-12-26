import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { quickAskStatus, resolveRunningToolWait } from './quickAskView';

const hints = [
    { serverName: 'bi-engine', name: 'BI Engine', waitLabel: 'BI Engine' },
    { serverName: 'Sales_DB', name: 'Sales', waitLabel: '' },
];
let id = 0;
const call = (name: string, input: unknown = {}, over: object = {}) => ({ kind: 'tool-call', id: `t${++id}`, localId: null, createdAt: 100, children: [], tool: { name, input, state: 'running', createdAt: 100, startedAt: 100, completedAt: null, description: null, ...over } }) as Message;
const user = { kind: 'user-text', id: 'u', localId: null, createdAt: 50, text: 'Why?' } as Message;
const event = (body: object) => ({ kind: 'agent-event', id: `e${++id}`, createdAt: 120, event: body }) as Message;
const label = (...messages: Message[]) => resolveRunningToolWait([...messages, user], hints)?.waitLabel;

describe('what a Quick Ask is waiting for', () => {
    it.each([
        ['mcp__bi-engine__run_query', {}],
        ['mcp__bi_engine__run_query', {}],
        ['mcp__BI-Engine__run_query', {}],
        ['call_mcp_tool', { ServerName: 'bi-engine', ToolName: 'run_query' }],
        ['call_mcp_tool', { ServerName: '"bi_engine"' }],
        ['mcp_call', { serverName: 'BI-ENGINE' }],
        ['bi-engine:run_query', {}],
        ['bi_engine/run_query', {}],
    ])('knows the service behind %s %j', (name, input) => {
        expect(resolveRunningToolWait([call(name, input), user], hints)).toEqual({ startedAt: 100, waitLabel: 'BI Engine', isExternalMcp: true });
    });

    it('takes the name where no label was given, and names nothing it was not told about', () => {
        expect(label(call('mcp__sales-db__read'))).toBe('Sales');
        for (const [name, input] of [['mcp__bi-engine-two__run', {}], ['mcp__memory__search', {}], ['Bash', { command: 'ls' }], ['call_mcp_tool', null], ['call_mcp_tool', { ServerName: 7 }], ['bi-engine', {}]] as const) {
            expect(resolveRunningToolWait([call(name, input), user], hints)).toEqual({ startedAt: 100, waitLabel: null, isExternalMcp: false });
        }
        expect(resolveRunningToolWait([call('mcp__bi-engine__run'), user], undefined)?.waitLabel).toBeNull();
    });

    it('prefers the named service, and of several calls the one that has run longest', () => {
        const wait = resolveRunningToolWait([call('Bash', {}, { startedAt: 10 }), call('mcp__bi-engine__b', {}, { startedAt: 90 }), call('mcp__bi-engine__a', {}, { startedAt: 40 }), user], hints);
        expect(wait).toEqual({ startedAt: 40, waitLabel: 'BI Engine', isExternalMcp: true });
        expect(resolveRunningToolWait([call('Bash', {}, { startedAt: null, createdAt: 77 }), user], hints)?.startedAt).toBe(77);
    });

    it('looks no further than this question, and not past the end of a turn', () => {
        const running = call('mcp__bi-engine__run');
        expect(resolveRunningToolWait([user, running], hints)).toBeNull();
        expect(resolveRunningToolWait([event({ type: 'ready' }), running, user], hints)).toBeNull();
        expect(resolveRunningToolWait([call('mcp__bi-engine__run', {}, { state: 'completed' }), user], hints)).toBeNull();
        expect(label(event({ type: 'message', message: 'Still here' }), running)).toBe('BI Engine');
    });

    it('is not a chat that went quiet, unless a person is needed or nothing was sent', () => {
        const base = { waitingForPerson: false, thinking: false, unsent: false, unanswered: 0, answered: false, now: 600_000 };
        expect(quickAskStatus(base)).toBe('stuck');
        expect(quickAskStatus({ ...base, toolRunning: true })).toBe('thinking');
        expect(quickAskStatus({ ...base, unanswered: null, toolRunning: true })).toBe('thinking');
        expect(quickAskStatus({ ...base, toolRunning: true, waitingForPerson: true })).toBe('attention');
        expect(quickAskStatus({ ...base, toolRunning: true, unsent: true })).toBe('stuck');
    });
});
