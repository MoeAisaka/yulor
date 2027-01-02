import { createHash } from 'node:crypto';
import type { AgentMessage } from '@/agent/core';
import type { SessionEnvelope } from 'lmc-wire';
import type { Metadata } from '@/api/types';
import { hasUnreviewedChildren } from '@/modules/orchestration/board';

export const RESCUE = '刚才的回合没有可见结论。请仅根据本轮已有结果直接输出完整最终答复，列明已完成、未完成和阻塞原因。不要再次执行任务，不要调用工具，严禁重复任何有副作用的操作。';
export const EMPTY_FAILURE = '本轮没有产出可见结论，自动补答一次后仍为空。请核对已有结果后继续，避免重复执行。';
export const CORRECTION = '相同工具调用已连续失败三次。停止重复调用，换用其他安全方法，或直接汇报已完成的工作和阻塞原因。';
export const PROBE = '已连续四分钟没有可见进展。请说明当前进度或明确报告阻塞，不要重复执行已有操作。';
export const SILENT_FAILURE = '长时间无响应或工具执行超时，已中止本轮。';

// Only fixed provider codes may be copied into worker receipts, never provider diagnostics.
const providerStops = new Set(['max_tokens', 'max_turn_requests', 'max_turns', 'refusal', 'model_context_window_exceeded',
    'error_max_turns', 'error_max_budget_usd', 'error_during_execution', 'error_max_structured_output_retries',
    'failed', 'incomplete', 'print_timeout', 'provider_error']);
export function providerStopFailure(code: string) {
    return '本轮异常停止（' + (providerStops.has(code) ? code : 'provider_error') + '），未产出可见结论。';
}
const knownFailures = new Set([EMPTY_FAILURE, SILENT_FAILURE, ...Array.from(providerStops, providerStopFailure)]);
export function isTurnFailure(detail: string) {
    return knownFailures.has(detail);
}

export function hasCurrentReply(text = ''): boolean {
    return /[^\s\u200b-\u200f\ufeff]/u.test(text);
}

type Hooks = {
    metadata: () => Metadata | null;
    waiting: () => boolean;
    /** The next turn suppresses rescue but cannot keep a silent current turn alive. */
    queued?: () => boolean;
    headless: () => boolean;
    nudge: (text: string) => void;
    timeout: () => void;
    inFlightToolTimeoutMs?: number;
};

function fingerprint(name: string, args: unknown): string {
    // Keep only a digest. Ordering and insignificant whitespace must not defeat loop detection.
    const normalized = JSON.stringify(args ?? {}, (_, value) => {
        if (typeof value === 'string') return value.trim().replace(/\s+/g, ' ');
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    });
    return createHash('sha256').update(name.trim().toLowerCase()).update('\0').update(normalized).digest('hex');
}

function failureClass(raw: unknown): string {
    if (!raw || typeof raw !== 'object') return '';
    const r = raw as Record<string, unknown>;
    if (!r.error && !r.isError && !r.is_error && r.success !== false && r.status !== 'failed'
        && !(typeof r.exitCode === 'number' && r.exitCode !== 0) && !(typeof r.exit_code === 'number' && r.exit_code !== 0)) return '';
    const nested = r.error as { code?: unknown; type?: unknown; message?: unknown } | undefined;
    const content = Array.isArray(r.content) ? r.content[0]?.text : r.content;
    const error = String(r.code ?? nested?.code ?? nested?.type ?? nested?.message ?? r.error
        ?? content ?? r.exitCode ?? r.exit_code ?? r.status ?? 'failed').slice(0, 512);
    return error.match(/timeout|denied|forbidden|not found|quota|429|401|403|404|5\d\d|超时|权限|不存在/i)?.[0].toLowerCase()
        ?? createHash('sha256').update(error.replace(/\d+/g, '#').slice(0, 128)).digest('hex');
}

/** One instance per session. Provider retries share a logical turn and its single recovery budget. */
export class TurnReliability {
    private timer?: ReturnType<typeof setInterval>;
    private lastAliveAt = 0;
    private probedAt?: number;
    private calls = new Map<string, { key: string; startedAt: number }>();
    private pendingInteractions = new Set<string>();
    private previous = '';
    private repeats = 0;
    private corrected = false;
    private rescued = false;
    private active = false;
    private settled = false;
    private denied = false;
    private progressReported = false;
    private stopReason?: string;
    get failureReason() {
        if (this.timedOut) return SILENT_FAILURE;
        return this.stopReason ? providerStopFailure(this.stopReason) : EMPTY_FAILURE;
    }
    timedOut = false;
    toolCount = 0;
    visible = 0;
    constructor(private hooks: Hooks) {}

    begin(prompt: string) {
        this.stop();
        this.calls.clear();
        this.stopReason = undefined;
        this.pendingInteractions.clear();
        this.toolCount = this.visible = this.repeats = 0;
        this.previous = '';
        this.progressReported = this.corrected = this.rescued = this.settled = this.denied = this.timedOut = false;
        this.probedAt = undefined;
        this.active = !/^\s*(?:!|\/[\w-]+(?:\s|$))/.test(prompt);
        this.lastAliveAt = Date.now();
        if (this.active && this.hooks.headless()) {
            this.timer = setInterval(() => this.check(), 5000);
            this.timer.unref?.();
        }
    }

    stop() {
        clearInterval(this.timer);
        this.timer = undefined;
        this.active = false;
    }

    report() { this.settled = true; this.stop(); }
    checkpoint() { this.progressReported = true; this.alive(); }
    deny() { this.denied = true; }
    get emptyProviderStop() {
        return this.active && !this.visible && !!this.stopReason;
    }
    get monitoring() { return this.hooks.headless(); }
    get canContinue() {
        return this.active && this.rescued && !this.visible && !this.progressReported && !this.denied && !this.waiting() && !this.hooks.queued?.();
    }
    private waiting() {
        const meta = this.hooks.metadata();
        return this.pendingInteractions.size > 0 || this.hooks.waiting() || hasUnreviewedChildren(meta, !!meta?.specialist);
    }
    alive() {
        this.lastAliveAt = Date.now();
        this.probedAt = undefined;
    }

    text(delta: string) {
        const chars = delta.replace(/[\s\u200b-\u200f\ufeff]/gu, '').length;
        if (!this.active || !chars) return;
        this.alive();
        this.previous = '';
        this.repeats = 0;
        this.visible += chars;
    }

    call(id: string, name: string, args: unknown) {
        if (!this.active || this.calls.has(id)) return;
        this.alive();
        this.toolCount++;
        this.visible = 0;
        // A provider can start waiting before the permission/attention state arrives.
        const tool = name.toLowerCase().split(/__|[./:]/).pop()?.replace(/[-_]/g, '');
        if (tool && /^(?:askuserquestion|requestuserinput(?:async)?|requestapproval|requestbrowserhandoff|awaitreport)$/.test(tool)) {
            this.pendingInteractions.add(id);
        }
        let key = '';
        if (this.hooks.headless()) {
            try { key = fingerprint(name, args); } catch { /* non-JSON input is not comparable */ }
        }
        this.calls.set(id, { key, startedAt: Date.now() });
    }

    result(id: string, raw: unknown) {
        if (!this.active) return;
        this.alive();
        this.visible = 0;
        const key = this.calls.get(id)?.key;
        this.calls.delete(id);
        this.pendingInteractions.delete(id);
        const error = failureClass(raw);
        const signature = key && error ? key + error : '';
        this.repeats = signature && this.previous === signature ? this.repeats + 1 : 1;
        this.previous = signature;
        if (!this.corrected && signature && this.repeats >= 3 && !this.calls.size && !this.waiting()) {
            this.corrected = true;
            this.hooks.nudge(CORRECTION);
        }
    }

    agyMessage(msg: AgentMessage) {
        if (msg.type === 'event' && ['thinking', 'thought', 'tool-progress'].includes(msg.name)) this.alive();
        if (msg.type === 'tool-call') this.call(msg.callId, msg.toolName, msg.args);
        if (msg.type === 'tool-result') this.result(msg.callId, msg.result);
        if (msg.type === 'model-output') this.text(msg.textDelta ?? msg.fullText ?? '');
    }

    codexMessage(envelope: SessionEnvelope, msg: { type: string; phase?: unknown }) {
        const ev = envelope.ev;
        if (envelope.role !== 'agent') return;
        if (ev.t === 'text') {
            if (ev.thinking || msg.phase === 'commentary') this.alive();
            else if (msg.type === 'agent_message') this.text(ev.text);
        }
        if (ev.t === 'tool-call-start') this.call(ev.call, ev.name, ev.args);
        if (ev.t === 'tool-call-end') this.result(ev.call, msg);
    }

    claudeMessage(message: { type: string; parent_tool_use_id?: unknown; subtype?: unknown; stop_reason?: unknown; message?: string | { content?: unknown; stop_reason?: unknown } }) {
        if (message.parent_tool_use_id || !this.active) return;
        if (['progress', 'tool_progress', 'stream_event', 'assistant'].includes(message.type) || message.subtype === 'task_progress') this.alive();
        if (typeof message.message === 'string') return;
        const stop = message.message?.stop_reason ?? message.stop_reason ?? message.subtype;
        if (typeof stop === 'string' && providerStops.has(stop)) this.stopReason = stop;
        if (!Array.isArray(message.message?.content)) return;
        for (const block of message.message.content) {
            if (message.type === 'assistant' && block?.type === 'text' && typeof block.text === 'string') this.text(block.text);
            if (message.type === 'assistant' && block?.type === 'tool_use') this.call(block.id, block.name, block.input);
            if (message.type === 'user' && block?.type === 'tool_result') this.result(block.tool_use_id, block);
        }
    }

    end(normal: boolean, abnormalReason?: string): 'finish' | 'retry' | 'failed' {
        if (this.timedOut) return 'failed';
        if (!this.active || this.visible || this.settled || this.waiting() || this.hooks.queued?.()) {
            this.stop();
            return 'finish';
        }
        if (abnormalReason || this.stopReason) {
            if (abnormalReason && !this.stopReason) this.stopReason = abnormalReason;
            this.stop();
            return 'failed';
        }
        if (!normal || this.progressReported || this.denied) { this.stop(); return 'finish'; }
        if (this.rescued) { this.stop(); return 'failed'; }
        this.rescued = true;
        this.calls.clear();
        this.alive();
        return 'retry';
    }

    private check() {
        if (!this.active || !this.hooks.headless() || this.settled) return;
        const now = Date.now();
        if (this.waiting()) {
            // Approval and child waits must not exhaust the executing tool's budget.
            for (const call of this.calls.values()) call.startedAt = now;
            this.alive();
            return;
        }
        // A stale background call cannot shorten another tool's execution window.
        const budget = this.hooks.inFlightToolTimeoutMs ?? 45 * 60_000;
        for (const call of this.calls.values()) if (now - call.startedAt < budget) return;
        // Even when every tool is overdue, honor live streams and probe before aborting.
        if (this.probedAt === undefined) {
            if (now - this.lastAliveAt >= 240_000) {
                this.probedAt = now;
                this.hooks.nudge(PROBE);
            }
            return;
        } else if (now - this.probedAt < 120_000) return;
        this.timedOut = true;
        this.stop();
        this.hooks.timeout();
    }
}
