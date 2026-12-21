import { describe, expect, it, vi } from 'vitest';
import { nativePermissionHook, nativePreToolUseAttention } from './permissions';
const hook = { event: 'PreToolUse', sessionId: 'provider', toolName: 'AskUserQuestion', toolInput: { question: 'choice' }, requestId: 'request' };
describe('native worker permission transport', () => {
    it('keeps independent questions native and delegates autonomous worker questions through the existing policy', async () => {
        let orchestration: any;
        const session = { client: { getMetadata: () => ({ orchestration }) }, getNativeMode: () => ({}) } as any;
        const handler = { handleToolCall: vi.fn(async () => ({ behavior: 'deny', message: 'sent to hub' })) } as any;
        const signal = new AbortController().signal;
        expect(await nativePermissionHook(session, handler, hook, signal)).toBeUndefined();
        expect(handler.handleToolCall).not.toHaveBeenCalled();
        orchestration = { role: 'worker', hub: { autonomy: true } };
        expect(await nativePermissionHook(session, handler, hook, signal)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'sent to hub' } });
        expect(handler.handleToolCall).toHaveBeenCalledWith('AskUserQuestion', hook.toolInput, {}, { signal, toolUseID: 'request' });
    });
    it('returns official PermissionRequest output including approved input', async () => {
        const session = { client: { getMetadata: () => ({}) }, getNativeMode: () => ({}) } as any;
        const result = { behavior: 'allow', updatedInput: { command: 'pwd' } };
        const handler = { handleToolCall: vi.fn(async () => result) } as any;
        const signal = new AbortController().signal;
        expect(await nativePermissionHook(session, handler, { ...hook, event: 'PermissionRequest', toolName: 'Bash', toolUseId: 'tool' }, signal)).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: result } });
        expect(handler.handleToolCall).toHaveBeenCalledWith('Bash', hook.toolInput, {}, { signal, toolUseID: 'tool' });
    });
    it('classifies desktop-control and independent AskUserQuestion PreToolUse hooks for attention', () => {
        const independent = { client: { getMetadata: () => ({}) } } as any;
        const worker = { client: { getMetadata: () => ({ orchestration: { role: 'worker', hub: { autonomy: true } } }) } } as any;
        expect(nativePreToolUseAttention(independent, { event: 'PreToolUse', sessionId: 'p', toolName: 'mcp__computer-use__request_access', toolUseId: 'cu-1' }))
            .toEqual({ key: 'cu-1', kind: 'permission', what: 'desktop_approval' });
        expect(nativePreToolUseAttention(independent, { event: 'PreToolUse', sessionId: 'p', toolName: 'mcp__host_computer-use_v2__request_full_control' }))
            .toEqual({ key: 'mcp__host_computer-use_v2__request_full_control', kind: 'permission', what: 'desktop_approval' });
        expect(nativePreToolUseAttention(independent, { event: 'PreToolUse', sessionId: 'p', toolName: 'AskUserQuestion', toolUseId: 'q-1' }))
            .toEqual({ key: 'q-1', kind: 'question', what: 'owner_question' });
        expect(nativePreToolUseAttention(worker, { event: 'PreToolUse', sessionId: 'p', toolName: 'AskUserQuestion', toolUseId: 'q-2' })).toBeNull();
        expect(nativePreToolUseAttention(independent, { event: 'PreToolUse', sessionId: 'p', toolName: 'Bash', toolUseId: 'b-1' })).toBeNull();
    });
    it('routes PreToolUse through PermissionHandler during dynamic in-chat Autopilot turns (closes P0)', async () => {
        const session = { client: { getMetadata: () => ({}) }, getNativeMode: () => ({ permissionMode: 'default' }) } as any;
        let dynamicActive = false;
        const handler = {
            isDynamicMissionActive: () => dynamicActive,
            handleToolCall: vi.fn(async () => ({ behavior: 'deny', message: 'Action parked for Web Red-Gate approval' })),
        } as any;
        const signal = new AbortController().signal;
        const bashHook = { event: 'PreToolUse', sessionId: 'p', toolName: 'Bash', toolInput: { command: 'git push origin main' }, requestId: 'req-1', toolUseId: 'tu-1' };

        // Inactive dynamic mission: ordinary PreToolUse passes through untouched
        expect(await nativePermissionHook(session, handler, bashHook, signal)).toBeUndefined();
        expect(handler.handleToolCall).not.toHaveBeenCalled();

        // Active dynamic in-chat mission turn: PreToolUse is deterministically gated before execution
        dynamicActive = true;
        expect(await nativePermissionHook(session, handler, bashHook, signal)).toEqual({
            hookSpecificOutput: {
                hookEventName: 'PreToolUse',
                permissionDecision: 'deny',
                permissionDecisionReason: 'Action parked for Web Red-Gate approval',
            },
        });
        expect(handler.handleToolCall).toHaveBeenCalledWith('Bash', { command: 'git push origin main' }, { permissionMode: 'default' }, { signal, toolUseID: 'tu-1' });
    });
});
