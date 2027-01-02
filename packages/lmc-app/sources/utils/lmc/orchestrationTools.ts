import type { Message } from '@/sync/typesMessage';
import { parseEnvelope } from '@/sync/orchestrationEnvelope';

export interface UnwrappedMcpToolCall {
    /** Effective tool name (e.g. `assign_task`, `mcp__lmc__assign_task`, or unwrapped `ToolName`). */
    name: string;
    /** Optional MCP server name when unwrapped from `call_mcp_tool` or `mcp__<server>__<tool>`. */
    serverName: string | null;
    /** Effective tool arguments object, if available. */
    input: Record<string, unknown> | null;
    /** True when the tool call was wrapped inside Antigravity's `call_mcp_tool`. */
    wrapped: boolean;
}

export type OrchestrationToolKind =
    | 'spawn_worker'
    | 'await_report'
    | 'assign_task'
    | 'report_task'
    | 'review_report'
    | 'send_to_session';

const ORCHESTRATION_MCP_SERVERS = new Set(['lmc', 'happy', 'yulor']);

function asRecord(value: unknown): Record<string, unknown> | null {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    return parsed as Record<string, unknown>;
                }
            } catch {
                // Ignore non-JSON strings.
            }
        }
    }
    return null;
}

function cleanStringField(value: unknown): string {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}

/**
 * Normalizes MCP tool calls across Claude/Codex (`mcp__<server>__<tool>` or direct names)
 * and Antigravity (`call_mcp_tool` with `{ ServerName, ToolName, Arguments }`).
 */
export function unwrapMcpToolCall(name: string, input: unknown): UnwrappedMcpToolCall {
    const rawName = typeof name === 'string' ? name.trim() : '';
    const rawInput = asRecord(input);

    if (rawName === 'call_mcp_tool' && rawInput) {
        const serverName = cleanStringField(rawInput.ServerName ?? rawInput.serverName) || null;
        const toolName = cleanStringField(rawInput.ToolName ?? rawInput.toolName);
        const args = asRecord(rawInput.Arguments ?? rawInput.arguments);
        if (toolName) {
            return {
                name: toolName,
                serverName,
                input: args,
                wrapped: true,
            };
        }
    }

    if (rawName.startsWith('mcp__')) {
        const parts = rawName.split('__');
        if (parts.length >= 3) {
            return {
                name: rawName,
                serverName: parts[1] || null,
                input: rawInput,
                wrapped: false,
            };
        }
    }

    return {
        name: rawName,
        serverName: null,
        input: rawInput,
        wrapped: false,
    };
}

export function shortToolBaseName(name: string): string {
    const idx = name.lastIndexOf('__');
    return idx >= 0 ? name.slice(idx + 2) : name;
}

/**
 * Classifies a Hub/Worker orchestration MCP call across Claude, Codex, and Antigravity.
 */
export function resolveOrchestrationToolCall(name: string, input: unknown, state?: string): {
    kind: OrchestrationToolKind;
    unwrapped: UnwrappedMcpToolCall;
} | null {
    const unwrapped = unwrapMcpToolCall(name, input);
    if (unwrapped.serverName && !ORCHESTRATION_MCP_SERVERS.has(unwrapped.serverName.toLowerCase())) {
        return null;
    }

    const base = shortToolBaseName(unwrapped.name);
    if (base === 'spawn_worker' || base === 'await_report' || base === 'review_report') {
        return { kind: base, unwrapped };
    }
    // A rejected envelope never started a worker. Keep it in the normal tool timeline.
    if (state === 'error') return null;
    if ((base === 'assign_task' || base === 'report_task') && typeof unwrapped.input?.id === 'string') {
        return { kind: base, unwrapped };
    }
    if (base === 'send_to_session' && typeof unwrapped.input?.text === 'string' && parseEnvelope(unwrapped.input.text)) {
        return { kind: 'send_to_session', unwrapped };
    }
    return null;
}

/**
 * Returns true for Hub/Worker visual blocks (Living Desk worker run cards
 * and task/report envelopes) that must render directly in the main conversation
 * stream rather than being buried inside collapsed grey tool groups or timeline
 * rows. Plumbing calls (`spawn_worker`, `await_report`, `review_report`) stay
 * quiet inside the normal process timeline.
 */
export function isStandaloneOrchestrationToolCall(msg: Message): boolean {
    if (msg.kind !== 'tool-call' || !msg.tool) return false;
    const resolved = resolveOrchestrationToolCall(msg.tool.name, msg.tool.input, msg.tool.state);
    if (resolved) {
        return (
            resolved.kind === 'assign_task'
            || resolved.kind === 'report_task'
            || resolved.kind === 'send_to_session'
        );
    }
    const unwrapped = unwrapMcpToolCall(msg.tool.name, msg.tool.input);
    if (
        shortToolBaseName(unwrapped.name) === 'team_liaison'
        && (!unwrapped.serverName || ORCHESTRATION_MCP_SERVERS.has(unwrapped.serverName.toLowerCase()))
    ) {
        const action = typeof unwrapped.input?.action === 'string'
            ? unwrapped.input.action.trim().replace(/^"|"$/g, '').toLowerCase()
            : '';
        return action === 'ask' || action === 'coordinate';
    }
    return false;
}
