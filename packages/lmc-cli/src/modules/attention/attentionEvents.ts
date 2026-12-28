/**
 * Delayed session attention notifications.
 *
 * Emits a push event when a session remains waiting on a person past a delay
 * (default 5000 ms), suppressing noise when the prompt is answered or cancelled
 * in time.
 *
 * Runner event coverage:
 * - Claude native (`src/claude/native/launcher.ts`):
 *   - `permission` (`tool_permission`): pending Yulor tool approval via `PermissionHandler`.
 *   - `question` (`owner_question`): pending `AskUserQuestion` via `PermissionHandler`
 *     or independent native `PreToolUse`.
 *   - `permission` (`desktop_approval`): `PreToolUse` matching
 *     `/^mcp__.*computer-use.*__(request_access|request_full_control)$/`, settled on
 *     matching `PostToolUse`, next hook event, turn end (`Stop`/`StopFailure`),
 *     interrupt, or launcher exit.
 * - Claude remote (`src/claude/claudeRemoteLauncher.ts`):
 *   - `permission` (`tool_permission`) and `question` (`owner_question`) via
 *     `PermissionHandler`.
 * - Codex (`src/codex/runCodex.ts`):
 *   - `permission` (`tool_permission`): pending exec/patch/MCP approvals via
 *     `CodexPermissionHandler`.
 *   - `question` (`owner_question`): pending MCP elicitation requests that require
 *     owner input (`requiresInput`).
 * - agy (`src/agy/runAgy.ts`):
 *   - `question` (`owner_question`): native `ask_question` tool calls left awaiting
 *     owner reply after a completed turn (cancelled immediately when the owner replies,
 *     aborts, or exits).
 *   - `done`: clean turn completion via `notifySessionTurnDone` (skips workers and group bots).
 * - Claude native (`src/claude/native/launcher.ts`), Claude remote (`src/claude/claudeRemoteLauncher.ts`),
 *   and Codex (`src/codex/runCodex.ts`) also emit `done` on clean idle turn completion via
 *   `notifySessionTurnDone` so server-side Web Push / opt-in DingTalk completion alerts work.
 * - Runners with no pending owner-approval flow (not wired for interactive permission cards):
 *   - Claude local (`src/claude/claudeLocalLauncher.ts`): interactive local terminal;
 *     never creates Yulor permission requests.
 *   - agy ACP `session/request_permission` (`AgyAcpSession.ts`): answered synchronously
 *     by policy (mission red-gate approvals notify separately via mission runtime).
 */

import axios from 'axios';
import { logger } from '@/ui/logger';
import { postSessionPushEvent } from '@/modules/yulor/pushEvent';

export type AttentionWhat = 'tool_permission' | 'owner_question' | 'desktop_approval' | 'plan_review' | 'interactive_handoff';
export type AttentionKind = 'permission' | 'question';
export interface AttentionEvent { kind: AttentionKind; title: string; body: string; requestId?: string }
export interface AttentionNotifierOptions {
  title: () => string | undefined;
  send: (event: AttentionEvent) => Promise<unknown>;
  delayMs?: number;
  /** Two paths can report the same wait: items that name the same `coalesce` group send one notice within this window. */
  coalesceMs?: number;
  now?: () => number;
  language?: 'en' | 'zh';
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}

const labels = {
  en: {
    tool_permission: 'This session is waiting for tool approval',
    owner_question: 'This session has a question for you',
    desktop_approval: 'This session is waiting for desktop control approval',
    plan_review: 'This session submitted a plan for your approval',
    interactive_handoff: 'This session is waiting for your confirmation or handoff',
  },
  zh: {
    tool_permission: '此会话正在等待工具授权',
    owner_question: '此会话有问题需要您回答',
    desktop_approval: '此会话正在等待桌面控制授权',
    plan_review: '此会话提交了方案等待您审批',
    interactive_handoff: '此会话正在等待您的界面确认或接管操作',
  },
} as const;

export class AttentionNotifier {
  private readonly pendingItems = new Map<string, ReturnType<typeof setTimeout>>();
  private stopped = false;
  private readonly lastSent = new Map<string, number>();
  private readonly delay: number;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  constructor(private readonly options: AttentionNotifierOptions) {
    this.delay = Math.max(0, options.delayMs ?? 5000);
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
  }
  /** `confirm` is asked when the delay is over: a caller that can see whether the wait is still real
   * (a prompt still on screen) answers there, instead of guessing from unrelated events. */
  pending(key: string, item: { kind: AttentionKind; what: AttentionWhat; name?: string; requestId?: string; confirm?: () => boolean; coalesce?: string }): void {
    if (this.stopped || this.pendingItems.has(key)) return;
    const timer = this.setTimer(() => {
      if (!this.pendingItems.has(key) || this.stopped) return;
      let real = true;
      try { real = item.confirm ? item.confirm() === true : true; } catch { real = false; }
      if (!real) { this.pendingItems.delete(key); return; }
      if (item.coalesce) {
        const now = (this.options.now ?? Date.now)();
        const last = this.lastSent.get(item.coalesce);
        if (last !== undefined && now - last < (this.options.coalesceMs ?? 10_000)) return;
        this.lastSent.set(item.coalesce, now);
      }
      const safeName = typeof item.name === 'string' && item.name.length <= 60 && /^[A-Za-z0-9 ._-]+$/.test(item.name) ? item.name.trim() : '';
      const safeRequestId = typeof item.requestId === 'string' && item.requestId.trim().length > 0 && item.requestId.trim().length <= 191
        ? item.requestId.trim()
        : undefined;
      const language = this.options.language ?? 'zh';
      const body = `${labels[language][item.what]}${safeName ? `: ${safeName}` : ''}`;
      try { void Promise.resolve(this.options.send({ kind: item.kind, title: this.options.title()?.trim() || 'Session', body, ...(safeRequestId ? { requestId: safeRequestId } : {}) })).catch(() => undefined); } catch {}
    }, this.delay);
    (timer as { unref?: () => void })?.unref?.();
    this.pendingItems.set(key, timer);
  }
  settled(key: string): void {
    const timer = this.pendingItems.get(key);
    if (timer !== undefined) this.clearTimer(timer);
    this.pendingItems.delete(key);
  }
  settleAll(): void {
    for (const timer of this.pendingItems.values()) this.clearTimer(timer);
    this.pendingItems.clear();
  }
  stop(): void {
    this.stopped = true;
    this.settleAll();
  }
}

export interface AttentionSessionSource {
  sessionId: string;
  getAuthToken?: () => string;
  getMetadata?: () => {
    name?: string | null;
    summary?: { text?: string | null } | null;
    orchestration?: { role?: string } | null;
    dingtalkBot?: { mode?: string } | null;
  } | null | undefined;
}

export function resolveAttentionSessionTitle(client: AttentionSessionSource | null | undefined): string {
  const meta = client?.getMetadata?.();
  const raw = meta?.summary?.text?.trim() || meta?.name?.trim() || 'Session';
  return raw.length > 200 ? raw.slice(0, 200) : raw;
}

export function createSessionAttentionNotifier(
  getClient: () => AttentionSessionSource | null | undefined,
  options?: Omit<AttentionNotifierOptions, 'title' | 'send'> & {
    serverUrl?: string;
    timeoutMs?: number;
  },
): AttentionNotifier {
  return new AttentionNotifier({
    ...options,
    title: () => {
      const meta = getClient()?.getMetadata?.();
      const raw = meta?.summary?.text?.trim() || meta?.name?.trim() || undefined;
      return raw && raw.length > 200 ? raw.slice(0, 200) : raw;
    },
    send: async (event) => {
      const client = getClient();
      const meta = client?.getMetadata?.();
      if (meta?.dingtalkBot?.mode === 'group') return;
      const token = client?.getAuthToken?.();
      if (!client?.sessionId || !token) return;
      try {
        await postSessionPushEvent({
          token,
          sessionId: client.sessionId,
          payload: {
            kind: event.kind,
            title: event.title,
            body: event.body,
            ...(event.requestId ? { data: { requestId: event.requestId } } : {}),
          },
          serverUrl: options?.serverUrl,
          timeoutMs: options?.timeoutMs ?? 10_000,
        });
      } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        const code = axios.isAxiosError(error) ? error.code : undefined;
        logger.debug(
          `[attention] Failed to send ${event.kind} push event` +
            `${status ? ` (HTTP ${status})` : code ? ` (${code})` : ''}`,
        );
      }
    },
  });
}

export const MAX_ACTIVE_DISPATCHED_WORKER_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Returns true when a Hub session still has at least one recent bound Worker executing a dispatched task.
 * Entries without a fresh timestamp (older than 24h) are treated as stale so a crashed/unreported worker
 * never mutes `done` notifications indefinitely.
 */
export function hasActiveDispatchedWorker(metadata: unknown, nowMs = Date.now()): boolean {
  if (!metadata || typeof metadata !== 'object') return false;
  const orch = (metadata as { orchestration?: { role?: unknown; board?: unknown } | null }).orchestration;
  if (!orch || orch.role !== 'hub' || !Array.isArray(orch.board)) return false;
  return orch.board.some((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const rec = entry as { state?: unknown; updatedAt?: unknown; firstAt?: unknown };
    if (rec.state !== 'dispatched') return false;
    const ts = typeof rec.updatedAt === 'number'
      ? rec.updatedAt
      : typeof rec.firstAt === 'number'
        ? rec.firstAt
        : null;
    if (ts === null || !Number.isFinite(ts)) return false;
    return nowMs - ts < MAX_ACTIVE_DISPATCHED_WORKER_AGE_MS;
  });
}

export const DEFAULT_DONE_DEBOUNCE_MS = 5_000;

export interface DebouncedDoneNotifier {
  schedule: (notifyOptions?: Parameters<typeof notifySessionTurnDone>[1]) => void;
  cancel: () => void;
  stop: () => void;
}

/**
 * Delays `done` notifications by a short quiet window (default 5s) and re-checks suppression
 * guards both when armed and when the window expires. Cancels silently if a background command
 * callback, autonomous wakeup, worker report, queued prompt, or abort resumes the session.
 */
export function createDebouncedDoneNotifier(options: {
  getClient: () => AttentionSessionSource | null | undefined;
  shouldSuppress?: () => boolean;
  delayMs?: number;
  notifyDone?: typeof notifySessionTurnDone;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}): DebouncedDoneNotifier {
  const delay = Math.max(0, options.delayMs ?? DEFAULT_DONE_DEBOUNCE_MS);
  const sendDone = options.notifyDone ?? notifySessionTurnDone;
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const cancel = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const isSuppressedNow = (): boolean => {
    if (stopped) return true;
    const client = options.getClient();
    if (!client?.sessionId) return true;
    const meta = client.getMetadata?.();
    if (meta?.orchestration?.role === 'worker') return true;
    if (meta?.dingtalkBot?.mode === 'group') return true;
    if (hasActiveDispatchedWorker(meta)) return true;
    if (options.shouldSuppress?.() === true) return true;
    return false;
  };

  return {
    schedule(notifyOptions) {
      cancel();
      if (isSuppressedNow()) return;
      if (delay === 0) {
        void sendDone(options.getClient(), notifyOptions);
        return;
      }
      timer = setTimer(() => {
        timer = null;
        if (isSuppressedNow()) return;
        void sendDone(options.getClient(), notifyOptions);
      }, delay);
      (timer as { unref?: () => void })?.unref?.();
    },
    cancel,
    stop() {
      stopped = true;
      cancel();
    },
  };
}

/**
 * Notify the server that an interactive session cleanly completed a turn (`kind: 'done'`).
 * Server-side presence suppression hides Web Push while the user is actively viewing a client,
 * and DingTalk completion DM remains opt-in per member (`dingtalkSessionDone`).
 * Always skips worker sessions, group-bot sandboxes, and Hubs with actively dispatched workers.
 */
export async function notifySessionTurnDone(
  client: AttentionSessionSource | null | undefined,
  options?: {
    isGroupBot?: boolean;
    language?: 'en' | 'zh';
    data?: Record<string, unknown>;
    serverUrl?: string;
    timeoutMs?: number;
  },
): Promise<boolean> {
  if (!client?.sessionId || options?.isGroupBot === true) return false;
  const meta = client.getMetadata?.();
  if (meta?.orchestration?.role === 'worker') return false;
  if (meta?.dingtalkBot?.mode === 'group') return false;
  if (hasActiveDispatchedWorker(meta)) return false;
  const token = client.getAuthToken?.();
  if (!token) return false;
  const language = options?.language ?? 'zh';
  const title = resolveAttentionSessionTitle(client);
  const body = language === 'en' ? 'This session finished its reply' : '此会话已完成本轮回复';
  try {
    await postSessionPushEvent({
      token,
      sessionId: client.sessionId,
      payload: {
        kind: 'done',
        title,
        body,
        ...(options?.data ? { data: options.data } : {}),
      },
      serverUrl: options?.serverUrl,
      timeoutMs: options?.timeoutMs ?? 10_000,
    });
    return true;
  } catch (error) {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    const code = axios.isAxiosError(error) ? error.code : undefined;
    logger.debug(
      `[attention] Failed to send done push event` +
        `${status ? ` (HTTP ${status})` : code ? ` (${code})` : ''}`,
    );
    return false;
  }
}
