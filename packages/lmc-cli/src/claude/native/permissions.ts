import { isBackgroundWorker } from '@/modules/orchestration/roles';
import type { Session } from '../session';
import type { PermissionHandler } from '../utils/permissionHandler';
import type { NativeHook } from './interactiveProcess';
import type { AttentionKind, AttentionWhat } from '@/modules/attention/attentionEvents';

export const DESKTOP_APPROVAL_TOOL_PATTERN = /^mcp__.*computer-use.*__(request_access|request_full_control)$/;

/** Claude's own access prompt is on screen: its Allow line is listed and its footer is the last line. */
export function nativeAccessPromptVisible(lines: readonly string[]): boolean {
    const shown = lines.map(line => line.trim()).filter(Boolean);
    return /^enter to confirm · esc to cancel$/i.test(shown.at(-1) ?? '')
        && shown.slice(-12).some(line => /^[1-9]\. Allow for this session \(\d+ apps?\)$/.test(line));
}

export function nativePreToolUseAttention(
    session: Session,
    hook: NativeHook,
): { key: string; kind: AttentionKind; what: AttentionWhat } | null {
    if (hook.event !== 'PreToolUse' || !hook.toolName) return null;
    if (DESKTOP_APPROVAL_TOOL_PATTERN.test(hook.toolName)) {
        return { key: hook.toolUseId || hook.toolName, kind: 'permission', what: 'desktop_approval' };
    }
    if (hook.toolName === 'AskUserQuestion') {
        const worker = session.client.getMetadata()?.orchestration;
        if (isBackgroundWorker(worker)) return null;
        return { key: hook.toolUseId || hook.toolName, kind: 'question', what: 'owner_question' };
    }
    return null;
}

export async function nativePermissionHook(session: Session, handler: PermissionHandler, hook: NativeHook, signal: AbortSignal): Promise<object | undefined> {
    if (hook.event !== 'PreToolUse' && hook.event !== 'PermissionRequest') return;
    // Mission sessions (static or dynamic in-chat Autopilot) never let Claude's local allowlist bypass the host gate.
    const missionGated = (session.client.getMetadata()?.missionGated === true && Boolean(session.client.getMetadata()?.missionId))
        || handler.isDynamicMissionActive?.() === true;
    const worker = session.client.getMetadata()?.orchestration;
    // Independent sessions keep Claude's own question/plan UI. Workers retain
    // the existing live hub policy instead of opening a second human approval.
    if (!missionGated && hook.event === 'PreToolUse' && (!['AskUserQuestion', 'ExitPlanMode'].includes(hook.toolName ?? '') || !isBackgroundWorker(worker))) return;
    if (!hook.toolName || !hook.requestId) throw new Error('Incomplete native permission request');
    const result = await handler.handleToolCall(hook.toolName, hook.toolInput ?? {}, session.getNativeMode(), {
        signal, toolUseID: hook.toolUseId ?? hook.requestId,
    });
    return { hookSpecificOutput: hook.event === 'PermissionRequest'
        ? { hookEventName: hook.event, decision: result }
        : { hookEventName: hook.event, permissionDecision: result.behavior,
            ...(result.behavior === 'allow' ? { updatedInput: result.updatedInput } : { permissionDecisionReason: result.message }) } };
}
