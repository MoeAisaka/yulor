import { Typography } from '@/constants/Typography';
import { Text } from '@/components/StyledText';
import { conversationMessagePadding } from '@/constants/PersonalizationStyles';
import { useChatMaxWidth } from './ChatWidthContext';
import * as React from "react";
import { Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Ionicons } from '@expo/vector-icons';
import { MarkdownView } from "./markdown/MarkdownView";
import { t, getDateLocale } from '@/text';
import { Message, UserTextMessage, AgentTextMessage, ToolCallMessage } from "@/sync/typesMessage";
import { Metadata } from "@/sync/storageTypes";
import { ToolView } from "./tools/ToolView";
import { BubbleAttachments } from './tools/views/FileView';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { isAbortedByUserEventMessage } from '@/utils/stoppedByUserNotice';
import { AgentEvent } from "@/sync/typesRaw";
import { sync } from '@/sync/sync';
import { useSession, useSetting } from '@/sync/storage';
import { useMemberHonorBubble } from '@/sync/useMemberHonors';
import { UserMessageBubbleShell } from './lmc/honors/UserMessageBubbleShell';
import { Option } from './markdown/MarkdownView';
import { layout } from "./layout";
import { parseLocalCommandMessage, isUserSlashCommandEcho, isBlankUserText } from './parseLocalCommandMessage';
import { LongPressCopyable } from './LongPressCopyable';
import { MessageCopyButton } from './MessageCopyButton';
import { MessageRichTextCopyButton } from './MessageRichTextCopyButton';
import { MessageImageCopyButton } from './MessageImageCopyButton';
import { useMessageFlavor } from './MessageEngineContext';
import { isHandoffDelivery } from '@/sync/engineHandoff';
import { isEngineSwitchRequest, switchDurationEndingAt } from '@/sync/engineSwitchProgress';
import { EngineSwitchCard } from './lmc/EngineSwitchCard';
import { EnvelopeCard, MailBlock, WorkerPlumbingLine } from './lmc/OrchestrationCards';
import { isMailDelivery } from '@/sync/orchestrationTasks';
import { parseEnvelope, type Envelope } from '@/sync/orchestrationEnvelope';
import { resolveOrchestrationToolCall } from '@/utils/lmc/orchestrationTools';
import { InlineBrowserPreviewCard, useBrowserRun } from './lmc/InlineBrowserPreviewCard';
import { useSessionMessages, storage } from '@/sync/storage';
import { Modal } from '@/modal';
import { spawnFollowupSession } from '@/sync/ops';
import { getSessionName } from '@/utils/sessionUtils';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { buildBranchContextPrompt } from '@/utils/lmc/messageBranch';
import { useWorkspaceBus } from './lmc/workspaceBusStore';
import { parseConcurrencyLimitError } from '@/utils/lmc/sessionConcurrency';
import { openConcurrencyLimitDialog } from './lmc/ConcurrencyLimitDialog';
import { parseTurnErrorNotice } from '@/utils/lmc/parseTurnErrorNotice';
import { TurnErrorCallout } from './lmc/TurnErrorCallout';


/**
 * assign_task / report_task inputs as an envelope. The attempt is known only
 * when the model gave one; 0 means unknown and the card leaves it out. The
 * runner's board, not this card, is the record.
 */
function envelopeFromToolInput(name: string, input: unknown): { envelope: Envelope; counterpartId: string | null } | null {
  if (!input || typeof input !== 'object') return null;
  const i = input as Record<string, unknown>;
  const str = (k: string) => (typeof i[k] === 'string' ? (i[k] as string) : undefined);
  const attempt = typeof i.attempt === 'number' ? i.attempt : 0;
  if (name.endsWith('assign_task') && typeof i.id === 'string') {
    return { envelope: { kind: 'task', id: i.id, attempt, fields: { stage: str('stage'), goal: str('goal'), scope: str('scope'), acceptance: str('acceptance'), constraints: str('constraints'), deliver: str('deliver'), run: str('run') } }, counterpartId: str('sessionId') ?? null };
  }
  if (name.endsWith('report_task') && typeof i.id === 'string') {
    const status = i.status === 'blocked' || i.status === 'failed' ? i.status : 'done';
    return { envelope: { kind: 'report', id: i.id, attempt, status, fields: { summary: str('summary'), changes: str('changes'), verification: str('verification'), questions: str('questions'), blocked: str('blocked') } }, counterpartId: null };
  }
  return null;
}

export const MessageView = React.memo((props: {
  message: Message;
  metadata: Metadata | null;
  sessionId: string;
  getMessageById?: (id: string) => Message | null;
  copyText?: string;
  /** Files sent with this user prompt, drawn inside its bubble. */
  attachedFiles?: ToolCallMessage[];
  /** Already inside a transcript column, such as a turn timeline. */
  withinChatColumn?: boolean;
}) => {
  const chatMaxWidth = useChatMaxWidth();
  const animateEntry = React.useRef(Date.now() - props.message.createdAt < 10_000).current;
  // Attachment-only sends emit an empty trailing user-text trigger so the agent
  // receives the turn; skip rendering the outer container so no blank bubble or
  // stray vertical padding appears, unless the files are drawn on it.
  if (
    props.message.kind === 'user-text'
    && !props.attachedFiles?.length
    && !isEngineSwitchRequest(props.message.text)
    && !isMailDelivery(props.message.text)
    && isBlankUserText(props.message.text, props.message.displayText)
  ) {
    return null;
  }
  return (
    <View
      {...(Platform.OS === 'web' && animateEntry ? { dataSet: { lmcMessage: props.message.kind === 'user-text' ? 'user' : 'true' } } : {})}
      style={styles.messageContainer}
      renderToHardwareTextureAndroid={Platform.OS !== 'web'}
    >
      <View style={[styles.messageContent, { maxWidth: props.withinChatColumn ? '100%' : chatMaxWidth }]}>
        <RenderBlock
          message={props.message}
          metadata={props.metadata}
          sessionId={props.sessionId}
          getMessageById={props.getMessageById}
          copyText={props.copyText}
          attachedFiles={props.attachedFiles}
        />
      </View>
    </View>
  );
});

// RenderBlock function that dispatches to the correct component based on message kind
function RenderBlock(props: {
  message: Message;
  metadata: Metadata | null;
  sessionId: string;
  getMessageById?: (id: string) => Message | null;
  copyText?: string;
  attachedFiles?: ToolCallMessage[];
}): React.ReactElement {
  switch (props.message.kind) {
    case 'user-text':
      return (
        <UserTextBlock
          message={props.message}
          metadata={props.metadata}
          sessionId={props.sessionId}
          attachedFiles={props.attachedFiles}
        />
      );

    case 'agent-text':
      return <AgentTextBlock message={props.message} sessionId={props.sessionId} copyText={props.copyText} />;

    case 'tool-call':
      return <ToolCallBlock
        message={props.message}
        metadata={props.metadata}
        sessionId={props.sessionId}
        getMessageById={props.getMessageById}
      />;

    case 'agent-event':
      return <AgentEventBlock event={props.message.event} metadata={props.metadata} sessionId={props.sessionId} createdAt={props.message.createdAt} />;


    default:
      // Exhaustive check - TypeScript will error if we miss a case
      const _exhaustive: never = props.message;
      throw new Error(`Unknown message kind: ${_exhaustive}`);
  }
}

function UserTextBlock(props: {
  message: UserTextMessage;
  metadata: Metadata | null;
  sessionId: string;
  attachedFiles?: ToolCallMessage[];
}) {
  const handleOptionPress = React.useCallback((option: Option) => {
    sync.sendMessage(props.sessionId, option.title, { source: 'option' });
  }, [props.sessionId]);

  const userMessageBubbleColor = useSetting('userMessageBubbleColor');
  const { theme } = useUnistyles();
  const personalization = useSetting('personalization');
  // In a shared session each bubble wears its sender's look, not the viewer's.
  const session = useSession(props.sessionId);
  const actorId = props.message.meta?.actor?.id ?? null;
  const senderAccountId = actorId ?? (session?.shared ? (session.ownerAccountId ?? null) : null);
  const isSelfHint = !session?.shared && !actorId;
  const { bubble: communityBubble, isSelfSender, honorsEnabled } = useMemberHonorBubble(senderAccountId, isSelfHint);
  const bubbleLook = {
    // An equipped community bubble wins; your own messages otherwise take your free base theme,
    // and a teammate without one stays neutral so your color never passes for theirs.
    bubble: honorsEnabled ? communityBubble : null,
    baseTheme: isSelfSender ? userMessageBubbleColor : 'gray',
    accent: personalization?.accent,
  };
  // Claude Agent SDK emits synthetic user messages wrapped in tags like
  // <local-command-caveat>…</local-command-caveat> and
  // <command-message>…</command-message><command-name>/foo</command-name>
  // whenever a slash command runs. The plain MarkdownView renders these as
  // literal text, which looks broken. Collapse them into chips or hide
  // them entirely depending on what kind of wrapper this is.
  // The user's own slash-command input is shown optimistically (carries a
  // localId); the SDK then injects the canonical wrapper chip. Hide the raw
  // echo so we don't render the command twice. Gated to Claude flavor only:
  // Codex/Gemini don't reliably emit the <command-*> wrapper, so hiding the
  // echo there would drop the command with nothing to replace it. (Absent
  // flavor == Claude, matching the convention used elsewhere.)
  // After an engine switch the session flavor describes the engine running
  // now, not the one that wrote the messages above the handoff — ask for this
  // message's own.
  const flavor = useMessageFlavor(props.message.id, props.metadata?.flavor);
  const isClaudeFlavor = !flavor || flavor === 'claude';
  if (isClaudeFlavor && isUserSlashCommandEcho(props.message.text, props.message.localId != null)) {
    return null;
  }

  // The engine reads the briefing as a user message because that is the only
  // way in; the transcript shows it as the handoff boundary above instead.
  if (isHandoffDelivery(props.message.text, props.message.localId != null, props.message.displayText)) {
    return null;
  }
  // The request that starts an engine switch is shown as the switch itself:
  // one card that follows it from here to the handoff rule below.
  if (isEngineSwitchRequest(props.message.text)) {
    return <EngineSwitchCard sessionId={props.sessionId} message={props.message} />;
  }
  // Mail from another session arrives as a user message with the runner's
  // framing; drawn as a card that names the sender, not as the user's bubble.
  if (isMailDelivery(props.message.text)) {
    return <MailBlock text={props.message.text} sessionId={props.sessionId} />;
  }

  const parsed = parseLocalCommandMessage(props.message.displayText || props.message.text);
  if (parsed.kind === 'caveat') {
    return null;
  }
  if (parsed.kind === 'goal-confirmation') {
    return null;
  }
  const hasFiles = Boolean(props.attachedFiles?.length);
  const attachments = hasFiles
    ? <BubbleAttachments sessionId={props.sessionId} files={props.attachedFiles!} />
    : null;
  if (parsed.kind === 'goal-run') {
    return (
      <View style={styles.userMessageContainer}>
        <LongPressCopyable style={styles.userCopyTarget} text={parsed.goal}>
          <UserMessageBubbleShell {...bubbleLook} testID="user-bubble" dataSet={{lmcSurface: 'panel', lmcPromptBubble: 'true'}} style={[styles.userMessageBubble, styles.userMessageBubbleSolid, styles.goalMessageBubble]}>
            {attachments ? <View style={styles.bubbleAttachmentsAboveText}>{attachments}</View> : null}
            <MarkdownView presentation="plain" externalCopyHandler markdown={parsed.goal} onOptionPress={handleOptionPress} sessionId={props.sessionId} />
          </UserMessageBubbleShell>
          <View style={styles.goalSentRow}>
            <Ionicons name="locate-outline" size={16} color={styles.goalSentText.color} />
            <Text style={styles.goalSentText}>{t('message.sentAsGoal')}</Text>
          </View>
        </LongPressCopyable>
        <MessageCopyButton text={parsed.goal} style={styles.userCopyAction} />
      </View>
    );
  }
  if (parsed.kind === 'command-run') {
    const commandText = parsed.args ? `/${parsed.commandName} ${parsed.args}` : `/${parsed.commandName}`;
    return (
      <View style={styles.userMessageContainer}>
        <LongPressCopyable style={styles.userCopyTarget} text={commandText}>
          {parsed.args || attachments ? (
            <UserMessageBubbleShell {...bubbleLook} testID="user-bubble" dataSet={{lmcSurface: 'panel', lmcPromptBubble: 'true'}} style={[styles.userMessageBubble, styles.userMessageBubbleSolid, styles.commandMessageBubble]}>
              {attachments ? <View style={parsed.args ? styles.bubbleAttachmentsAboveText : undefined}>{attachments}</View> : null}
              {parsed.args ? <MarkdownView presentation="plain" externalCopyHandler markdown={parsed.args} onOptionPress={handleOptionPress} sessionId={props.sessionId} /> : null}
            </UserMessageBubbleShell>
          ) : null}
          <UserMessageBubbleShell {...bubbleLook} testID="user-bubble-chip" dataSet={{lmcPromptBubble: 'true'}} style={[styles.commandChip, styles.userMessageBubbleSolid]}>
            <Text style={styles.commandChipText}>/{parsed.commandName}</Text>
          </UserMessageBubbleShell>
        </LongPressCopyable>
        <MessageCopyButton text={commandText} style={styles.userCopyAction} />
      </View>
    );
  }

  const hasText = parsed.text.trim().length > 0;
  if (!hasText && !hasFiles) {
    return null;
  }
  const bubble = (
    <UserMessageBubbleShell {...bubbleLook} testID="user-bubble" dataSet={{lmcSurface: 'panel', lmcPromptBubble: 'true', lmcSelectableMessage: 'true', lmcSessionId: props.sessionId}} style={[styles.userMessageBubble, styles.userMessageBubbleSolid, hasFiles && styles.userMessageBubbleWithFiles]}>
      {attachments ? <View style={hasText ? styles.bubbleAttachmentsAboveText : undefined}>{attachments}</View> : null}
      {hasText ? <View style={hasFiles ? styles.bubbleTextUnderFiles : undefined}>
        <MarkdownView presentation="plain" externalCopyHandler markdown={parsed.text} onOptionPress={handleOptionPress} sessionId={props.sessionId} />
      </View> : null}
    </UserMessageBubbleShell>
  );

  return (
    <View style={styles.userMessageContainer}>
      {props.message.meta?.actor && <Text style={{ color: theme.colors.textSecondary, fontSize: 12, marginBottom: 6 }}>{props.message.meta.actor.name}</Text>}
      {/* Native long-press remains available; the visible button also works in
          phone browsers, where the OS can swallow long-press gestures. */}
      {hasText
        ? <LongPressCopyable style={styles.userCopyTarget} text={parsed.text}>{bubble}</LongPressCopyable>
        : <View style={styles.userCopyTarget}>{bubble}</View>}
      {hasText ? <MessageCopyButton text={parsed.text} style={styles.userCopyAction} /> : null}
    </View>
  );
}

function MessageBranchButton(props: { sessionId: string; messageId: string }) {
  const { theme } = useUnistyles();
  const navigateToSession = useNavigateToSession();
  const [branching, setBranching] = React.useState(false);

  const handlePress = React.useCallback(() => {
    if (branching) return;
    void (async () => {
      const confirmed = await Modal.confirm(
        t('lmc.workspace.branchConfirmTitle'),
        t('lmc.workspace.branchConfirmBody'),
        { cancelText: t('common.cancel'), confirmText: t('lmc.workspace.branchCreate') },
      );
      if (!confirmed) return;
      const state = storage.getState();
      const session = state.sessions[props.sessionId];
      const machineId = session?.metadata?.machineId ?? '';
      const machine = machineId ? state.machines[machineId] : null;
      const sharedMachine = !machine && machineId
        ? state.sharedMachines.find((m) => m.id === machineId)
        : undefined;
      if (!session || session.shared) {
        Modal.alert(t('lmc.workspace.branchFromHere'), t('lmc.workspace.branchUnavailable'));
        return;
      }
      setBranching(true);
      try {
        const messages = state.sessionMessages[props.sessionId]?.messages ?? [];
        const sessionTitle = getSessionName(session);
        const { prompt } = buildBranchContextPrompt(sessionTitle, messages, props.messageId);
        const result = await spawnFollowupSession({
          sourceSessionId: props.sessionId,
          title: `${sessionTitle} · Branch`,
          forkedFromMessageId: props.messageId,
        });
        if (result.type === 'unavailable') {
          Modal.alert(t('lmc.workspace.branchFromHere'), t('lmc.workspace.branchUnavailable'));
        } else if (result.type === 'success') {
          try { await sync.refreshSessions(); } catch {}
          useWorkspaceBus.getState().insertIntoComposer(result.sessionId, prompt);
          navigateToSession(result.sessionId);
        } else if (result.type === 'error') {
          const limitHit = parseConcurrencyLimitError(result.errorMessage, result.errorCode, result.rawErrorMessage);
          if (limitHit) {
            openConcurrencyLimitDialog({
              machineId,
              machineName: machine?.metadata?.displayName || machine?.metadata?.host || sharedMachine?.displayName || sharedMachine?.name || undefined,
              isSharedMachine: Boolean(session.metadata?.sharedDevice),
              limitError: limitHit,
              actionKind: 'create',
            });
          } else {
            Modal.alert(t('common.error'), result.errorMessage);
          }
        }
      } finally {
        setBranching(false);
      }
    })();
  }, [branching, props.sessionId, props.messageId, navigateToSession]);

  return (
    <Pressable
      testID="message-branch-button"
      accessibilityRole="button"
      accessibilityLabel={t('lmc.workspace.branchFromHere')}
      disabled={branching}
      onPress={handlePress}
      hitSlop={6}
      style={({ pressed }) => ({
        width: 26,
        height: 26,
        borderRadius: 6,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: branching ? 0.45 : pressed ? 0.6 : 0.72,
      })}
    >
      <Ionicons name="git-branch-outline" size={14} color={theme.colors.textSecondary} />
    </Pressable>
  );
}

function AgentTextBlock(props: {
  message: AgentTextMessage;
  sessionId: string;
  copyText?: string;
}) {
  const handleOptionPress = React.useCallback((option: Option) => {
    sync.sendMessage(props.sessionId, option.prompt ?? option.title, { source: 'option' });
  }, [props.sessionId]);

  const dateLocale = getDateLocale();
  // Keep the recorded reply time stable when historical turns are reopened.
  const timestamp = React.useMemo(() => {
    const date = new Date(props.message.createdAt);
    if (!Number.isFinite(date.getTime())) return null;
    return {
      label: date.toLocaleString(dateLocale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }),
      full: date.toLocaleString(dateLocale),
    };
  }, [props.message.createdAt, dateLocale]);

  const timestampText = timestamp ? <Text testID="message-response-time" style={styles.agentMessageTime} numberOfLines={1}
    accessibilityLabel={timestamp.full}>{timestamp.label}</Text> : null;
  const timestampNode = timestamp && Platform.OS === 'web'
    ? <div title={timestamp.full} style={{ display: 'flex', minWidth: 0, flexShrink: 1 }}>{timestampText}</div>
    : timestampText;

  const turnError = React.useMemo(() => parseTurnErrorNotice(props.message.text), [props.message.text]);

  // Hide thinking messages
  if (props.message.isThinking) {
    return null;
  }

  // The runner reports a failed turn as agent text. It is a status, not an
  // answer, so the rich-copy, image and fork actions have nothing to act on.
  if (turnError) {
    return (
      <View
        {...(Platform.OS === 'web'
          ? { dataSet: { lmcAgentMessage: 'true', lmcSelectableMessage: 'true', lmcSessionId: props.sessionId } }
          : {})}
        style={styles.agentMessageContainer}
      >
        <TurnErrorCallout notice={turnError} timestamp={timestampNode} />
      </View>
    );
  }

  const isStreaming = !props.copyText && Date.now() - props.message.createdAt < 120_000;

  return (
    <View
      {...(Platform.OS === 'web'
        ? {
            dataSet: {
              lmcAgentMessage: 'true',
              lmcSelectableMessage: 'true',
              lmcSessionId: props.sessionId,
              ...(isStreaming ? { lmcAgentStream: 'true' } : {}),
            },
          }
        : {})}
      style={styles.agentMessageContainer}
    >
      <MarkdownView markdown={props.message.text} inferOptions onOptionPress={handleOptionPress} sessionId={props.sessionId} />
      {props.copyText ? <View
        testID="message-response-actions"
        {...(Platform.OS === 'web' ? { dataSet: { lmcCopyIgnore: 'true', imageExportIgnore: 'true' } } : {})}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
      >
        <MessageCopyButton text={props.copyText} />
        <MessageRichTextCopyButton text={props.copyText} />
        <MessageImageCopyButton text={props.copyText} sessionId={props.sessionId} />
        <MessageBranchButton sessionId={props.sessionId} messageId={props.message.id} />
        {timestampNode}
      </View> : null}
    </View>
  );
}

/**
 * Where one engine handed the session to another.
 *
 * Drawn as a rule across the transcript rather than another centred line,
 * because it is the one event that divides the conversation: everything above
 * it was written by a different engine, which cannot see anything below. It
 * opens to show exactly what crossed — the whole point of a lossy handover is
 * that the reader can check what the next engine was actually told, and fill in
 * what it was not.
 */
function EngineHandoffBlock(props: { from: string; source: 'engine' | 'compiled'; briefing: string; sessionId: string; createdAt: number }) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  // The progress card folds into this rule when the switch completes, so the
  // time the switch took lives here — measured from the request that began it.
  const { messages } = useSessionMessages(props.sessionId);
  const took = React.useMemo(() => switchDurationEndingAt(messages, props.createdAt), [messages, props.createdAt]);
  return (
    <View style={styles.handoffContainer}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((current) => !current)}
        style={[{ borderRadius: 8 }, styles.handoffHeader]}
      >
        <View style={[styles.handoffRule, { backgroundColor: theme.colors.divider }]} />
        <Ionicons name="swap-horizontal-outline" size={14} color={theme.colors.agentEventText} />
        <Text style={styles.handoffLabel}>
          {props.source === 'engine'
            ? t('message.handoffFrom', { engine: props.from })
            : t('message.handoffCompiled', { engine: props.from })}
          {took != null ? ` · ${t('lmc.engineSwitch.took', { seconds: Math.max(1, Math.round(took / 1000)) })}` : ''}
        </Text>
        <SmoothChevron expanded={open} mode="down-up" size={13} color={theme.colors.agentEventText} />
        <View style={[styles.handoffRule, { backgroundColor: theme.colors.divider }]} />
      </Pressable>
      <SmoothCollapsible expanded={open} unmountWhenCollapsed>
        <View style={[styles.handoffBody, { borderColor: theme.colors.divider }]}>
          <Text selectable style={styles.handoffText}>{props.briefing}</Text>
        </View>
      </SmoothCollapsible>
    </View>
  );
}

function AgentEventBlock(props: {
  event: AgentEvent;
  metadata: Metadata | null;
  sessionId: string;
  createdAt: number;
}) {
  if (props.event.type === 'engine-switch-cancelled') {
    // The card standing where the request was says so; a second line would say it twice.
    return null;
  }
  if (props.event.type === 'engine-handoff') {
    return <EngineHandoffBlock from={props.event.from} source={props.event.source} briefing={props.event.briefing} sessionId={props.sessionId} createdAt={props.createdAt} />;
  }
  if (props.event.type === 'switch') {
    return (
      <View style={styles.agentEventContainer}>
        <Text style={styles.agentEventText}>{t('message.switchedToMode', { mode: props.event.mode })}</Text>
      </View>
    );
  }
  if (props.event.type === 'message') {
    const text = isAbortedByUserEventMessage(props.event.message)
      ? t('message.stoppedByUser')
      : props.event.message;
    return (
      <View style={styles.agentEventContainer}>
        <Text style={styles.agentEventText}>{text}</Text>
      </View>
    );
  }
  if (props.event.type === 'limit-reached') {
    const formatTime = (timestamp: number): string => {
      try {
        const date = new Date(timestamp * 1000); // Convert from Unix timestamp
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      } catch {
        return t('message.unknownTime');
      }
    };

    return (
      <View style={styles.agentEventContainer}>
        <Text style={styles.agentEventText}>
          {t('message.usageLimitUntil', { time: formatTime(props.event.endsAt) })}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.agentEventContainer}>
      <Text style={styles.agentEventText}>{t('message.unknownEvent')}</Text>
    </View>
  );
}

function ToolCallBlock(props: {
  message: ToolCallMessage;
  metadata: Metadata | null;
  sessionId: string;
  getMessageById?: (id: string) => Message | null;
}) {
  const browser = useBrowserRun(props.message.id);
  if (!props.message.tool) {
    return null;
  }
  if (browser) {
    return (
      <View style={styles.toolContainer}>
        <InlineBrowserPreviewCard run={browser.run} live={browser.live} sessionId={props.sessionId} />
      </View>
    );
  }
  const orchestration = resolveOrchestrationToolCall(props.message.tool.name, props.message.tool.input);
  // Compact 1-line plumbing rows for spawn_worker and await_report inside a Hub stream.
  if (orchestration?.kind === 'spawn_worker' || orchestration?.kind === 'await_report') {
    return (
      <WorkerPlumbingLine
        kind={orchestration.kind}
        input={orchestration.unwrapped.input}
        state={props.message.tool.state}
        result={props.message.tool.result}
      />
    );
  }
  // A task or report this session sent through agent mail: the envelope is
  // the message, so it is drawn as one rather than as a tool call.
  if (orchestration?.kind === 'send_to_session' && typeof orchestration.unwrapped.input?.text === 'string') {
    const envelope = parseEnvelope(orchestration.unwrapped.input.text);
    if (envelope) {
      return <EnvelopeCard sessionId={props.sessionId} dispatchMessageId={props.message.id} envelope={envelope} direction="out" counterpartId={typeof orchestration.unwrapped.input.sessionId === 'string' ? orchestration.unwrapped.input.sessionId : null} createdAt={props.message.createdAt} />;
    }
  }
  // The structured tools carry the envelope as fields; drawn as the same card
  // (works identically for direct names, `mcp__lmc__*`, and Antigravity `call_mcp_tool`).
  const structured = orchestration && (orchestration.kind === 'assign_task' || orchestration.kind === 'report_task')
    ? envelopeFromToolInput(orchestration.unwrapped.name, orchestration.unwrapped.input)
    : envelopeFromToolInput(props.message.tool.name, props.message.tool.input);
  if (structured) {
    return <EnvelopeCard sessionId={props.sessionId} dispatchMessageId={props.message.id} envelope={structured.envelope} direction="out" counterpartId={structured.counterpartId} createdAt={props.message.createdAt} />;
  }
  return (
    <View style={styles.toolContainer}>
      <ToolView
        tool={props.message.tool}
        metadata={props.metadata}
        messages={props.message.children}
        sessionId={props.sessionId}
        messageId={props.message.id}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  messageContainer: {
    paddingVertical: conversationMessagePadding(),
    flexDirection: 'row',
    justifyContent: 'center',
  },
  messageContent: {
    flexDirection: 'column',
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    maxWidth: layout.maxWidth,
    overflow: Platform.select({ web: 'clip' as any, default: 'hidden' }),
  },
  userMessageContainer: {
    maxWidth: '100%',
    flexDirection: 'column',
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    paddingHorizontal: 16,
  },
  userMessageBubble: {
    backgroundColor: theme.colors.userMessageBackground,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 16,
    marginBottom: 4,
    maxWidth: '100%',
  },
  userMessageBubbleWithFiles: {
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  bubbleAttachmentsAboveText: {
    marginBottom: 8,
    alignItems: 'flex-end',
  },
  bubbleTextUnderFiles: {
    paddingHorizontal: 8,
    paddingBottom: 3,
  },
  userMessageBubbleSolid: {
    borderWidth: Platform.select({ web: 1, default: StyleSheet.hairlineWidth }),
    overflow: 'hidden',
  },
  goalMessageBubble: {
    marginBottom: 6,
  },
  commandMessageBubble: {
    marginBottom: 6,
  },
  goalSentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
    maxWidth: '100%',
    opacity: 0.72,
  },
  goalSentText: {
    color: theme.colors.agentEventText,
    fontSize: 14,
  },
  commandChip: {
    backgroundColor: theme.colors.userMessageBackground,
    borderColor: theme.colors.divider,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 2,
    borderRadius: 10,
    marginBottom: 4,
    maxWidth: '100%',
    opacity: 0.65,
  },
  commandChipText: {
    color: theme.colors.input.text,
    fontSize: 13,
    ...Typography.mono(),
  },
  agentMessageContainer: {
    // Symmetric, so a tool row reads the same distance from the text whether
    // it lands above or below it. Total rhythm matches the old 4 + 16.
    marginHorizontal: 16,
    marginVertical: 10,
    // Same radius as the composer card, so every block in the column shares
    // one corner.
    borderRadius: 20,
    maxWidth: '100%',
  },
  agentMessageTime: {
    color: theme.colors.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
    marginLeft: 2,
    flexShrink: 1,
  },
  userCopyAction: {
    alignSelf: 'flex-end',
  },
  userCopyTarget: {
    alignItems: 'flex-end',
    maxWidth: '88%',
  },
  agentEventContainer: {
    marginHorizontal: 16,
    alignItems: 'stretch',
    minWidth: 0,
    paddingVertical: 8,
  },
  agentEventText: {
    color: theme.colors.agentEventText,
    fontSize: 14,
    lineHeight: 21,
    maxWidth: '100%',
    minWidth: 0,
    flexShrink: 1,
    ...Platform.select({ web: { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } as any }),
  },
  handoffContainer: { marginHorizontal: 16, paddingVertical: 10, gap: 8 },
  handoffHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingVertical: 4, marginHorizontal: -8 },
  handoffRule: { flex: 1, minWidth: 16, height: StyleSheet.hairlineWidth },
  handoffLabel: { color: theme.colors.agentEventText, fontSize: 12, flexShrink: 1, textAlign: 'center' },
  handoffBody: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12 },
  handoffText: { color: theme.colors.agentEventText, fontSize: 12, lineHeight: 18 },
  toolContainer: {
    marginHorizontal: 16,
    maxWidth: '100%',
    overflow: Platform.select({ web: 'clip' as any, default: 'hidden' }),
  },
  debugText: {
    color: theme.colors.agentEventText,
    fontSize: 12,
  },
}));
