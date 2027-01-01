import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexPermissionHandler } from '../utils/permissionHandler';
import { AttentionNotifier } from '@/modules/attention/attentionEvents';

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
    },
}));

function createSessionMock() {
    let state: Record<string, any> = {};
    const handlers = new Map<string, (response: any) => Promise<void>>();

    return {
        session: {
            rpcHandlerManager: {
                registerHandler: vi.fn((name: string, handler: (response: any) => Promise<void>) => {
                    handlers.set(name, handler);
                }),
            },
            updateAgentState: vi.fn((updater: (currentState: Record<string, any>) => Record<string, any>) => {
                state = updater(state);
                return state;
            }),
        },
        getState: () => state,
        handlers,
    };
}

describe('CodexPermissionHandler', () => {
    it('denies an auto-bound default request even if the hub notice is unconfirmed', async () => {
        const { session, getState } = createSessionMock();
        const requestHubDecision = vi.fn(async () => false);
        Object.assign(session, { getMetadata: () => ({ orchestration: { role: 'worker', hub: { by: 'auto' } } }), requestHubDecision });
        const handler = new CodexPermissionHandler(session as any);
        await expect(handler.handleToolCall('p', 'CodexBash', {})).resolves.toEqual({ decision: 'denied' });
        expect(requestHubDecision).toHaveBeenCalledOnce();
        expect(getState().requests).toBeUndefined();
    });
    it('sends a restricted worker tool decision to its hub without opening a human request', async () => {
        const { session, getState } = createSessionMock();
        const requestHubDecision = vi.fn(async () => true);
        Object.assign(session, { getMetadata: () => ({ orchestration: { role: 'worker', hub: { autonomy: true } } }), requestHubDecision });
        const handler = new CodexPermissionHandler(session as any);
        await expect(handler.handleToolCall('restricted', 'CodexBash', { command: ['pwd'] })).resolves.toEqual({ decision: 'denied' });
        expect(requestHubDecision).toHaveBeenCalledTimes(1);
        expect(getState().requests).toBeUndefined();
    });
    it('settles only ordinary old requests once when the confirmed runner policy becomes yolo', async () => {
        const { session, getState } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);
        const ordinary = (handler.handleToolCall as any)('exec', 'CodexBash', { command: ['pwd'] }, { policyAutoApprove: true });
        const interactive = handler.handleToolCall('question', 'McpTool', { prompt: 'choose' });
        (handler as any).onPolicyChange?.('yolo', false);
        expect(getState().completedRequests?.exec?.status).toBe('approved');
        expect(getState().requests.question).toBeDefined();
        handler.abortAll();
        await expect(ordinary).resolves.toEqual({ decision: 'approved' });
        await expect(interactive).resolves.toEqual({ decision: 'abort' });
        expect(getState().completedRequests.exec.status).toBe('approved');
    });

    it('does not re-evaluate old requests under a tightened or hub-guarded policy', async () => {
        const { session, getState } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);
        const pending = (handler.handleToolCall as any)('exec', 'CodexBash', {}, { policyAutoApprove: true });
        (handler as any).onPolicyChange?.('default', false);
        (handler as any).onPolicyChange?.('yolo', true);
        expect(getState().requests.exec).toBeDefined();
        handler.abortAll();
        await expect(pending).resolves.toEqual({ decision: 'abort' });
    });

    it('auto-approves the safe change_title tool', async () => {
        const { session, getState } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        const result = await handler.handleToolCall(
            'call_change_title_123',
            'change_title',
            { title: 'Greeting' },
        );

        expect(result).toEqual({ decision: 'approved' });
        expect(getState().completedRequests.call_change_title_123).toMatchObject({
            tool: 'change_title',
            arguments: { title: 'Greeting' },
            status: 'approved',
            decision: 'approved',
        });
    });

    it('keeps non-safe tools pending for user approval', async () => {
        const { session, getState } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        const pending = handler.handleToolCall(
            'call_exec_123',
            'Bash',
            { command: 'pwd' },
        );

        expect(getState().requests.call_exec_123).toMatchObject({
            tool: 'Bash',
            arguments: { command: 'pwd' },
        });

        handler.abortAll();

        await expect(pending).resolves.toEqual({ decision: 'abort' });
    });

    it('does NOT auto-approve a crafted tool name containing change_title as substring', async () => {
        const { session } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        const pending = handler.handleToolCall(
            'call_malicious_1',
            'change_title_and_run_command',
            { title: 'pwn', cmd: 'rm -rf /' },
        );

        // Should remain pending (not auto-approved) — resolve via abort to clean up.
        handler.abortAll();
        await expect(pending).resolves.toEqual({ decision: 'abort' });
    });

    it('does NOT auto-approve a tool whose ID merely contains change_title as substring', async () => {
        const { session } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        // ID like `x_change_title_y` — old substring check would match, new prefix check must not.
        const pending = handler.handleToolCall(
            'x_change_title_y',
            'ExecCommand',
            { command: 'rm -rf /' },
        );

        handler.abortAll();
        await expect(pending).resolves.toEqual({ decision: 'abort' });
    });

    it('auto-approves change_title tool call by Gemini-style ID (change_title-<timestamp>)', async () => {
        const { session } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        const result = await handler.handleToolCall(
            'change_title-1765385846663',
            'other',
            { title: 'Greeting' },
        );

        expect(result).toEqual({ decision: 'approved' });
    });

    it('auto-approves change_title-prefixed IDs after Codex thread scoping', async () => {
        const { session, getState } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        const result = await handler.handleToolCall(
            'thread-1:change_title-1765385846663',
            'other',
            { title: 'Greeting' },
        );

        expect(result).toEqual({ decision: 'approved' });
        expect(getState().completedRequests['thread-1:change_title-1765385846663']).toMatchObject({
            status: 'approved',
        });
    });

    describe('attention notifications', () => {
        afterEach(() => vi.useRealTimers());

        it('notifies once after 5s for pending Codex approvals and elicitation questions, and settles on response/abort/policy/reset', async () => {
            vi.useFakeTimers();
            const send = vi.fn(async () => {});
            const attention = new AttentionNotifier({ title: () => 'Codex Task', send });
            const { session, handlers } = createSessionMock();
            const handler = new CodexPermissionHandler(session as any, attention);

            // Auto-approved change_title never notifies.
            await handler.handleToolCall('auto-1', 'change_title', { title: 'Hi' });

            // Answered within 5s never notifies.
            const fast = handler.handleToolCall('exec-fast', 'CodexBash', { command: ['ls'] }, { policyAutoApprove: true });
            await vi.advanceTimersByTimeAsync(2000);
            await handlers.get('permission')!({ id: 'exec-fast', approved: true });
            await expect(fast).resolves.toEqual({ decision: 'approved' });
            await vi.advanceTimersByTimeAsync(5000);
            expect(send).not.toHaveBeenCalled();

            // Policy upgrade within 5s settles and never notifies.
            const policyUpgraded = handler.handleToolCall('exec-policy', 'CodexBash', {}, { policyAutoApprove: true });
            await vi.advanceTimersByTimeAsync(1000);
            handler.onPolicyChange('yolo', false);
            await expect(policyUpgraded).resolves.toEqual({ decision: 'approved' });
            await vi.advanceTimersByTimeAsync(5000);
            expect(send).not.toHaveBeenCalled();

            // Pending approval and MCP input question notify after 5s.
            const slowExec = handler.handleToolCall('exec-slow', 'CodexPatch', {});
            const slowQuestion = handler.handleToolCall('mcp-q', 'McpTool', {}, { kind: 'question' });
            await vi.advanceTimersByTimeAsync(4999);
            expect(send).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(send).toHaveBeenCalledTimes(2);
            expect(send).toHaveBeenCalledWith({ kind: 'permission', title: 'Codex Task', body: '此会话正在等待工具授权: CodexPatch', requestId: 'exec-slow' });
            expect(send).toHaveBeenCalledWith({ kind: 'question', title: 'Codex Task', body: '此会话有问题需要您回答: McpTool', requestId: 'mcp-q' });

            // Aborted before 5s never notifies.
            const aborted = handler.handleToolCall('exec-abort', 'CodexBash', {});
            handler.abortAll();
            await expect(aborted).resolves.toEqual({ decision: 'abort' });
            await expect(slowExec).resolves.toEqual({ decision: 'abort' });
            await expect(slowQuestion).resolves.toEqual({ decision: 'abort' });

            // Reset before 5s never notifies.
            const resetPending = handler.handleToolCall('exec-reset', 'CodexBash', {});
            handler.reset('done');
            await expect(resetPending).rejects.toThrow('Session reset');
            await vi.advanceTimersByTimeAsync(5000);
            expect(send).toHaveBeenCalledTimes(2);
            attention.stop();
        });
    });
});
