import { describe, expect, it } from 'vitest';
import type { ToolCallMessage } from '@/sync/typesMessage';
import {
    isStandaloneOrchestrationToolCall,
    resolveOrchestrationToolCall,
    unwrapMcpToolCall,
} from './orchestrationTools';

function makeToolMsg(name: string, input: unknown): ToolCallMessage {
    return {
        kind: 'tool-call',
        id: 'm1',
        localId: null,
        createdAt: 1000,
        children: [],
        tool: {
            name,
            state: 'completed',
            input,
            createdAt: 1000,
            startedAt: 1000,
            completedAt: 1200,
            description: null,
        },
    };
}

describe('orchestrationTools', () => {
    it('unwraps Antigravity call_mcp_tool object and JSON-string arguments', () => {
        const objWrapped = unwrapMcpToolCall('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'assign_task',
            Arguments: { id: 't1', sessionId: 'w1', goal: 'Build UI' },
        });
        expect(objWrapped).toEqual({
            name: 'assign_task',
            serverName: 'lmc',
            input: { id: 't1', sessionId: 'w1', goal: 'Build UI' },
            wrapped: true,
        });

        const strWrapped = unwrapMcpToolCall('call_mcp_tool', {
            ServerName: '"lmc"',
            ToolName: '"spawn_worker"',
            Arguments: '{"duty":"前端","model":"gemini-4-neon"}',
        });
        expect(strWrapped).toEqual({
            name: 'spawn_worker',
            serverName: 'lmc',
            input: { duty: '前端', model: 'gemini-4-neon' },
            wrapped: true,
        });
    });

    it('resolves orchestration tools across Claude, Codex, and Antigravity', () => {
        expect(resolveOrchestrationToolCall('mcp__lmc__spawn_worker', { duty: '前端' })?.kind).toBe('spawn_worker');
        expect(resolveOrchestrationToolCall('assign_task', { id: 't1', sessionId: 'w1' })?.kind).toBe('assign_task');
        expect(resolveOrchestrationToolCall('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'assign_task',
            Arguments: { id: 't2', sessionId: 'w2', goal: 'Fix card' },
        })?.kind).toBe('assign_task');
        expect(resolveOrchestrationToolCall('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'await_report',
            Arguments: { id: 't2' },
        })?.kind).toBe('await_report');
        expect(resolveOrchestrationToolCall('call_mcp_tool', {
            ServerName: 'nowledge-mem',
            ToolName: 'memory_search',
            Arguments: { query: 'assign_task' },
        })).toBeNull();
    });

    it('flags Living Desk & report/mail envelopes as standalone while keeping spawn_worker, await_report, review_report and normal MCP tools grouped', () => {
        expect(isStandaloneOrchestrationToolCall(makeToolMsg('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'assign_task',
            Arguments: { id: 't1', sessionId: 'w1', goal: 'Visual polish' },
        }))).toBe(true);
        expect(isStandaloneOrchestrationToolCall(makeToolMsg('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'report_task',
            Arguments: { id: 't1', status: 'done', summary: 'Shipped' },
        }))).toBe(true);
        expect(isStandaloneOrchestrationToolCall(makeToolMsg('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'spawn_worker',
            Arguments: { duty: '视觉' },
        }))).toBe(false);
        expect(isStandaloneOrchestrationToolCall(makeToolMsg('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'await_report',
            Arguments: { id: 't1' },
        }))).toBe(false);
        expect(isStandaloneOrchestrationToolCall(makeToolMsg('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'review_report',
            Arguments: { id: 't1', verdict: 'accepted' },
        }))).toBe(false);
        expect(isStandaloneOrchestrationToolCall(makeToolMsg('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'list_sessions',
            Arguments: {},
        }))).toBe(false);
    });
});
