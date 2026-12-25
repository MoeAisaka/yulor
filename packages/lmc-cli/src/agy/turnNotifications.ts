import {
  createSessionAttentionNotifier,
  notifySessionTurnDone,
  type AttentionNotifier,
  type AttentionSessionSource,
} from '@/modules/attention/attentionEvents';

export type AgyTurnEndStatus = 'completed' | 'cancelled' | 'failed';

export function isAgyInteractiveQuestionTool(toolName: string): boolean {
  return toolName === 'ask_question' || toolName === 'AskUserQuestion' || toolName === 'request_user_input';
}

export interface AgyTurnNotificationCoordinator {
  observeToolCall(toolName: string, callId?: string): void;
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
  attention?: AttentionNotifier;
  notifyDone?: typeof notifySessionTurnDone;
  delayMs?: number;
}

/**
 * Coordinates delayed waiting-for-owner (`question`) alerts and clean turn-completion (`done`)
 * notifications for Antigravity (`agy`) sessions:
 * - When a completed turn ends with an unanswered `ask_question` tool call and no follow-up
 *   user message queued, arms the 5s delayed `owner_question` attention alert (triggers Web Push
 *   and proactive DingTalk DM if the owner does not reply in time).
 * - Cancels the pending alert immediately on user reply, abort, new turn start, or exit.
 * - For ordinary completed turns with an idle queue, emits a fire-and-forget `done` event
 *   (workers and group bots are strictly suppressed).
 */
export function createAgyTurnNotificationCoordinator(
  options: AgyTurnNotificationOptions,
): AgyTurnNotificationCoordinator {
  const attention = options.attention ?? createSessionAttentionNotifier(options.getSession, {
    ...(options.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
  });
  const sendDone = options.notifyDone ?? notifySessionTurnDone;
  let pendingQuestionCallId: string | null = null;
  let stopped = false;

  const isSuppressedSession = (session: AttentionSessionSource | null | undefined): boolean => {
    if (!session || options.isGroupBot()) return true;
    const meta = session.getMetadata?.() as {
      orchestration?: { role?: string } | null;
      dingtalkBot?: { mode?: string } | null;
    } | null | undefined;
    if (meta?.orchestration?.role === 'worker') return true;
    if (meta?.dingtalkBot?.mode === 'group') return true;
    return false;
  };

  return {
    observeToolCall(toolName: string, callId?: string): void {
      if (stopped) return;
      if (isAgyInteractiveQuestionTool(toolName)) {
        pendingQuestionCallId = (typeof callId === 'string' && callId.trim()) ? callId.trim() : toolName;
      } else {
        // A later non-question tool call means the turn continued past an earlier question.
        pendingQuestionCallId = null;
      }
    },

    onTurnStarted(): void {
      pendingQuestionCallId = null;
      attention.settleAll();
    },

    onUserMessage(): void {
      pendingQuestionCallId = null;
      attention.settleAll();
    },

    onAbort(): void {
      pendingQuestionCallId = null;
      attention.settleAll();
    },

    onTurnSettled(endStatus: AgyTurnEndStatus): void {
      const askCallId = pendingQuestionCallId;
      pendingQuestionCallId = null;
      if (stopped || endStatus !== 'completed') {
        attention.settleAll();
        return;
      }
      const session = options.getSession();
      if (isSuppressedSession(session) || options.hasQueuedMessages()) {
        attention.settleAll();
        return;
      }
      if (askCallId) {
        attention.pending(askCallId, {
          kind: 'question',
          what: 'owner_question',
          coalesce: 'question',
        });
        return;
      }
      void sendDone(session, {
        isGroupBot: false,
        data: { provider: 'agy', type: 'ready' },
      });
    },

    stop(): void {
      stopped = true;
      pendingQuestionCallId = null;
      attention.stop();
    },
  };
}
