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
 * - Runners with no pending owner-approval flow (not wired):
 *   - Claude local (`src/claude/claudeLocalLauncher.ts`): interactive local terminal;
 *     never creates Yulor permission requests.
 *   - agy (`src/agy/runAgy.ts`, `AgyBackend.ts`, `AgyAcpSession.ts`): answers ACP
 *     `session/request_permission` synchronously by policy and runs stream-json
 *     non-interactively; never enters a pending owner-approval state.
 */

import axios from 'axios';
import { logger } from '@/ui/logger';
import { postSessionPushEvent } from '@/modules/yulor/pushEvent';

export type AttentionWhat = 'tool_permission' | 'owner_question' | 'desktop_approval' | 'plan_review' | 'interactive_handoff';
export type AttentionKind = 'permission' | 'question';
export interface AttentionEvent { kind: AttentionKind; title: string; body: string }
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
  pending(key: string, item: { kind: AttentionKind; what: AttentionWhat; name?: string; confirm?: () => boolean; coalesce?: string }): void {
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
      const language = this.options.language ?? 'zh';
      const body = `${labels[language][item.what]}${safeName ? `: ${safeName}` : ''}`;
      try { void Promise.resolve(this.options.send({ kind: item.kind, title: this.options.title()?.trim() || 'Session', body })).catch(() => undefined); } catch {}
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
  getMetadata?: () => { name?: string | null; summary?: { text?: string | null } | null } | null | undefined;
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
      return meta?.summary?.text?.trim() || meta?.name?.trim() || undefined;
    },
    send: async (event) => {
      const client = getClient();
      const token = client?.getAuthToken?.();
      if (!client?.sessionId || !token) return;
      try {
        await postSessionPushEvent({
          token,
          sessionId: client.sessionId,
          payload: { kind: event.kind, title: event.title, body: event.body },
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
