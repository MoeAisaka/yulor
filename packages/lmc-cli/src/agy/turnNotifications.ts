import {
  DEFAULT_DONE_DEBOUNCE_MS,
  createDebouncedDoneNotifier,
  createSessionAttentionNotifier,
  hasActiveDispatchedWorker,
  notifySessionTurnDone,
  type AttentionNotifier,
  type AttentionSessionSource,
} from '@/modules/attention/attentionEvents';

export type AgyTurnEndStatus = 'completed' | 'cancelled' | 'failed';

export function isAgyInteractiveQuestionTool(toolName: string): boolean {
  return toolName === 'ask_question' || toolName === 'AskUserQuestion' || toolName === 'request_user_input';
}

function shortToolName(raw: string): string {
  const trimmed = raw.trim();
  const colonIdx = trimmed.lastIndexOf(':');
  const slashIdx = trimmed.lastIndexOf('/');
  const mcpIdx = trimmed.lastIndexOf('__');
  const cut = Math.max(colonIdx, slashIdx, mcpIdx >= 0 ? mcpIdx + 1 : -1);
  return (cut >= 0 ? trimmed.slice(cut + 1) : trimmed).toLowerCase();
}

function stringifyToolResult(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result == null) return '';
  try {
    return JSON.stringify(result);
  } catch {
    return '';
  }
}

const ASYNC_LAUNCH_TOOLS = new Set([
  'run_command',
  'invoke_subagent',
  'run_workflow',
]);

const ASYNC_CONTROL_TOOLS = new Set([
  'manage_task',
  'manage_subagents',
  'task_status',
]);

function unwrapQuotedString(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed.trim();
    } catch { /* keep trimmed */ }
  }
  return trimmed;
}

function readArgField(args: unknown, keys: string[]): unknown {
  if (!args || typeof args !== 'object') return undefined;
  const rec = args as Record<string, unknown>;
  for (const key of keys) {
    if (key in rec && rec[key] !== undefined) return rec[key];
  }
  return undefined;
}

function extractLaunchedAsyncWorkId(toolName: string, callId: string, result: unknown): string | null {
  const short = shortToolName(toolName);
  if (!ASYNC_LAUNCH_TOOLS.has(short)) return null;
  let launched = false;
  let explicitId = '';

  if (result && typeof result === 'object') {
    const rec = result as Record<string, unknown>;
    if (rec.background === true || rec.isBackground === true || rec.status === 'running') {
      launched = true;
    }
    for (const key of ['taskId', 'task_id', 'conversationId', 'conversation_id', 'workflowId', 'runId']) {
      const val = unwrapQuotedString(rec[key]);
      if (val) {
        explicitId = val;
        break;
      }
    }
  }

  const text = stringifyToolResult(result);
  if (short === 'run_command') {
    if (/running as a background task with task id|command is running in the background|background task(?:\s+with)?\s+task id/i.test(text)) {
      launched = true;
    }
    if (!explicitId) {
      const match = /(?:task\s+id|taskId)["'\s:=]+([A-Za-z0-9._:/-]+)/i.exec(text);
      if (match?.[1]) explicitId = match[1].replace(/[.,;)'"]+$/, '');
    }
  } else if (short === 'invoke_subagent' || short === 'run_workflow') {
    if (!/\b(?:error|failed|invalid)\b/i.test(text)
      && /running in the background|launched (?:subagent|workflow)|will notify you when|notified when/i.test(text)) {
      launched = true;
    }
    if (!explicitId) {
      const match = /(?:conversationId|conversation_id|conversation\s+id|workflow(?:\s+run)?\s+id|runId|task\s+id)["'\s:=]+([A-Za-z0-9._:/-]+)/i.exec(text);
      if (match?.[1]) explicitId = match[1].replace(/[.,;)'"]+$/, '');
    }
  }

  if (!launched) return null;
  return explicitId || callId;
}

const MAX_ACTIVE_ASYNC_WORK_AGE_MS = 24 * 60 * 60 * 1000;

export interface AsyncWorkSettledEvent {
  ids?: string[];
  clearAll?: boolean;
}

/**
 * Extracts completed/cancelled background task IDs or subagent conversation IDs from an
 * Antigravity `SYSTEM_MESSAGE` transcript entry.
 * Intentionally ignores still-running heartbeat notices (`Background command is still running after ...`).
 */
export function extractAsyncWorkSettledFromSystemMessage(content: string): AsyncWorkSettledEvent {
  if (!content) return { ids: [], clearAll: false };
  if (/All your subagents and background tasks have been stopped/i.test(content)) {
    return { ids: [], clearAll: true };
  }
  const ids = new Set<string>();
  const taskRe = /Task id "([^"]+)" (?:finished|was canceled) with result/gi;
  let m: RegExpExecArray | null;
  while ((m = taskRe.exec(content)) !== null) {
    if (m[1]?.trim()) ids.add(m[1].trim());
  }
  // Subagent replies arrive as `[Message] timestamp=... sender=<uuid> priority=... content=...`
  // (never matching `sender=system`, `sender=.../task-...`, or still-running command alerts).
  const msgRe = /\[Message\]\s+timestamp=\S+\s+sender=([^\s]+)\s+[^\n]*?content=([^\n]*)/gi;
  while ((m = msgRe.exec(content)) !== null) {
    const sender = m[1]?.trim() ?? '';
    const bodyLine = m[2] ?? '';
    if (!sender || sender.toLowerCase() === 'system' || sender.includes('/task-')) continue;
    if (/Background command is still running after/i.test(bodyLine)) continue;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sender)) {
      ids.add(sender);
    }
  }
  return { ids: [...ids], clearAll: false };
}

function applyAsyncControlResult(
  toolName: string,
  args: unknown,
  result: unknown,
  activeIds: Map<string, { kind: 'command' | 'subagent' | 'workflow'; startedAt: number }>,
): void {
  const short = shortToolName(toolName);
  if (!ASYNC_CONTROL_TOOLS.has(short) || activeIds.size === 0) return;
  const text = stringifyToolResult(result);
  const action = unwrapQuotedString(readArgField(args, ['Action', 'action'])).toLowerCase();

  if (short === 'manage_task' || short === 'task_status') {
    const taskId = unwrapQuotedString(readArgField(args, ['TaskId', 'taskId', 'task_id', 'id']));
    const hasError = /^\s*(?:error|failed)\b/i.test(text);
    if (action === 'kill' && !hasError) {
      if (taskId) activeIds.delete(taskId);
      return;
    }
    if ((short === 'task_status' || action === 'status') && !hasError) {
      // Read explicit `Status:` field first so header metadata (`Completed At: ...`) or log text
      // (`completed`) never misclassifies a still-RUNNING task as finished.
      const statusMatch = /^\s*(?:-\s*)?Status:\s*([A-Za-z_]+)/im.exec(text);
      const finished = statusMatch
        ? !['RUNNING', 'PENDING', 'WAITING', 'QUEUED', 'IN_PROGRESS'].includes(statusMatch[1].toUpperCase())
        : /\b(?:done|completed|finished|exited|stopped|terminated|killed|failed|not running|no longer running)\b|exit(?:ed)?\s+(?:with\s+)?code\s+\d+/i.test(text);
      if (finished && taskId) {
        activeIds.delete(taskId);
      }
      return;
    }
    if (action === 'list' && !hasError) {
      if (/no\s+(?:running|active)\s+tasks|0\s+running\s+tasks|^\s*\[\s*\]\s*$/i.test(text)) {
        for (const [id, entry] of activeIds) {
          if (entry.kind === 'command' || entry.kind === 'workflow') activeIds.delete(id);
        }
      }
    }
    return;
  }

  if (short === 'manage_subagents') {
    const hasError = /^\s*(?:error|failed)\b/i.test(text);
    if (hasError) return;
    if (action === 'kill_all') {
      for (const [id, entry] of activeIds) {
        if (entry.kind === 'subagent') activeIds.delete(id);
      }
      return;
    }
    if (action === 'kill') {
      const rawIds = readArgField(args, ['ConversationIds', 'conversationIds', 'ids']);
      if (Array.isArray(rawIds)) {
        for (const id of rawIds) {
          const normalized = unwrapQuotedString(id);
          if (normalized) activeIds.delete(normalized);
        }
      }
      return;
    }
    if (action === 'list') {
      if (/no\s+(?:active|running)\s+subagents|^\s*\[\s*\]\s*$/i.test(text)) {
        for (const [id, entry] of activeIds) {
          if (entry.kind === 'subagent') activeIds.delete(id);
        }
      } else {
        for (const [id, entry] of activeIds) {
          if (entry.kind !== 'subagent') continue;
          const idx = text.indexOf(id);
          if (idx >= 0) {
            const snippet = text.slice(idx, idx + 240);
            if (/"running"\s*:\s*false|\b(?:completed|finished|stopped|killed|idle|done)\b/i.test(snippet)) {
              activeIds.delete(id);
            }
          }
        }
      }
    }
  }
}

export interface AgyTurnNotificationCoordinator {
  observeToolCall(toolName: string, callId?: string, args?: unknown): void;
  observeToolResult(callId: string | undefined, result: unknown): void;
  onAsyncWorkSettled(event: AsyncWorkSettledEvent): void;
  hasActiveAsyncWork(): boolean;
  onTurnStarted(): void;
  onUserMessage(): void;
  onAbort(): void;
  onTurnSettled(endStatus: AgyTurnEndStatus): void;
  stop(): void;
}

export interface AgyTurnNotificationOptions {
  getSession: () => AttentionSessionSource | null | undefined;
  isGroupBot: () => boolean;
  hasQueuedMessages: () => boolean;
  hasActiveScheduledTask?: () => boolean;
  onAsyncWorkDrained?: () => void;
  isMissionRunning?: () => boolean;
  isRoutineTurn?: () => boolean;
  attention?: AttentionNotifier;
  notifyDone?: typeof notifySessionTurnDone;
  delayMs?: number;
  doneDelayMs?: number;
  now?: () => number;
}

/**
 * Coordinates delayed waiting-for-owner (`question`) alerts and debounced clean turn-completion
 * (`done`) notifications for Antigravity (`agy`) sessions:
 * - When a completed turn ends with an unanswered `ask_question` tool call and no follow-up
 *   user message queued, arms the 5s delayed `owner_question` attention alert.
 * - Cancels pending question and done timers immediately on user reply, abort, new turn start, or exit.
 * - For ordinary completed turns, suppresses `done` whenever the session is still genuinely in
 *   progress (dispatched Hub workers, still-running background commands/subagents, active
 *   timers/crons, running Autopilot Missions, or silent scheduled routines), and otherwise debounces
 *   `done` by 5s so brief inter-turn wakeups never trigger premature alerts.
 */
export function createAgyTurnNotificationCoordinator(
  options: AgyTurnNotificationOptions,
): AgyTurnNotificationCoordinator {
  const attention = options.attention ?? createSessionAttentionNotifier(options.getSession, {
    ...(options.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
  });
  const sendDone = options.notifyDone ?? notifySessionTurnDone;
  const now = options.now ?? Date.now;
  let pendingQuestionCallId: string | null = null;
  const activeAsyncWorkIds = new Map<string, { kind: 'command' | 'subagent' | 'workflow'; startedAt: number }>();
  const toolCallByCallId = new Map<string, { name: string; args?: unknown }>();
  let stopped = false;

  const pruneStaleAsyncWork = () => {
    const current = now();
    for (const [id, entry] of activeAsyncWorkIds) {
      if (current - entry.startedAt >= MAX_ACTIVE_ASYNC_WORK_AGE_MS) {
        activeAsyncWorkIds.delete(id);
      }
    }
  };

  const isSuppressedSession = (session: AttentionSessionSource | null | undefined): boolean => {
    if (!session || options.isGroupBot()) return true;
    const meta = session.getMetadata?.() as {
      orchestration?: { role?: string; board?: unknown } | null;
      dingtalkBot?: { mode?: string } | null;
    } | null | undefined;
    if (meta?.orchestration?.role === 'worker') return true;
    if (meta?.dingtalkBot?.mode === 'group') return true;
    return false;
  };

  const hasActiveAsyncWork = () => {
    pruneStaleAsyncWork();
    return activeAsyncWorkIds.size > 0;
  };
  const isStillWorking = (session: AttentionSessionSource | null | undefined): boolean => {
    return (
      options.hasQueuedMessages()
      || hasActiveAsyncWork()
      || options.hasActiveScheduledTask?.() === true
      || options.isMissionRunning?.() === true
      || options.isRoutineTurn?.() === true
      || hasActiveDispatchedWorker(session?.getMetadata?.(), now())
    );
  };

  const doneNotifier = createDebouncedDoneNotifier({
    getClient: options.getSession,
    notifyDone: sendDone,
    delayMs: options.doneDelayMs ?? DEFAULT_DONE_DEBOUNCE_MS,
    shouldSuppress: () => {
      const session = options.getSession();
      return isSuppressedSession(session) || isStillWorking(session);
    },
  });

  return {
    observeToolCall(toolName: string, callId?: string, args?: unknown): void {
      if (stopped) return;
      doneNotifier.cancel();
      if (typeof callId === 'string' && callId.trim()) {
        if (toolCallByCallId.size >= 256) {
          const oldest = toolCallByCallId.keys().next().value;
          if (oldest !== undefined) toolCallByCallId.delete(oldest);
        }
        toolCallByCallId.set(callId.trim(), { name: toolName, args });
      }
      if (isAgyInteractiveQuestionTool(toolName)) {
        pendingQuestionCallId = (typeof callId === 'string' && callId.trim()) ? callId.trim() : toolName;
      } else {
        // A later non-question tool call means the turn continued past an earlier question.
        pendingQuestionCallId = null;
      }
    },

    observeToolResult(callId: string | undefined, result: unknown): void {
      if (stopped || typeof callId !== 'string') return;
      const key = callId.trim();
      if (!key) return;
      const call = toolCallByCallId.get(key);
      toolCallByCallId.delete(key);
      if (!call) return;
      const short = shortToolName(call.name);
      if (ASYNC_LAUNCH_TOOLS.has(short)) {
        const launchedId = extractLaunchedAsyncWorkId(call.name, key, result);
        if (launchedId) {
          const kind = short === 'invoke_subagent'
            ? 'subagent'
            : short === 'run_workflow'
              ? 'workflow'
              : 'command';
          activeAsyncWorkIds.set(launchedId, { kind, startedAt: now() });
        }
        return;
      }
      if (ASYNC_CONTROL_TOOLS.has(short)) {
        const hadWork = activeAsyncWorkIds.size > 0;
        applyAsyncControlResult(call.name, call.args, result, activeAsyncWorkIds);
        if (hadWork && !activeAsyncWorkIds.size) options.onAsyncWorkDrained?.();
      }
    },

    hasActiveAsyncWork,
    onAsyncWorkSettled(event: AsyncWorkSettledEvent): void {
      if (stopped || !event || !activeAsyncWorkIds.size) return;
      if (event.clearAll) {
        activeAsyncWorkIds.clear();
      } else if (Array.isArray(event.ids)) {
        for (const id of event.ids) {
          const normalized = typeof id === 'string' ? id.trim() : '';
          if (normalized) activeAsyncWorkIds.delete(normalized);
        }
      }
      if (!activeAsyncWorkIds.size) options.onAsyncWorkDrained?.();
    },

    onTurnStarted(): void {
      pendingQuestionCallId = null;
      toolCallByCallId.clear();
      attention.settleAll();
      doneNotifier.cancel();
    },

    onUserMessage(): void {
      pendingQuestionCallId = null;
      attention.settleAll();
      doneNotifier.cancel();
    },

    onAbort(): void {
      pendingQuestionCallId = null;
      activeAsyncWorkIds.clear();
      attention.settleAll();
      doneNotifier.cancel();
    },

    onTurnSettled(endStatus: AgyTurnEndStatus): void {
      const askCallId = pendingQuestionCallId;
      pendingQuestionCallId = null;
      if (stopped || endStatus !== 'completed') {
        attention.settleAll();
        doneNotifier.cancel();
        return;
      }
      const session = options.getSession();
      if (isSuppressedSession(session) || options.hasQueuedMessages()) {
        attention.settleAll();
        doneNotifier.cancel();
        return;
      }
      if (askCallId) {
        doneNotifier.cancel();
        attention.pending(askCallId, {
          kind: 'question',
          what: 'owner_question',
          requestId: askCallId,
          coalesce: 'question',
        });
        return;
      }
      if (isStillWorking(session)) {
        doneNotifier.cancel();
        return;
      }
      doneNotifier.schedule({
        isGroupBot: false,
        data: { provider: 'agy', type: 'ready' },
      });
    },

    stop(): void {
      stopped = true;
      pendingQuestionCallId = null;
      activeAsyncWorkIds.clear();
      toolCallByCallId.clear();
      attention.stop();
      doneNotifier.stop();
    },
  };
}
