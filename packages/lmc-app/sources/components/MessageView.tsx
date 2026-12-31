import { generatedImages } from '@/utils/lmc/generatedImage';
import { GalleryPlace, useGalleryImage } from '@/utils/lmc/imageGallery';
import { openImagePreview } from './ImagePreviewModal';
import { GeneratedImageCard } from './GeneratedImageCard';
import { Typography } from '@/constants/Typography';
import { Text } from '@/components/StyledText';
import { conversationMessagePadding } from '@/constants/PersonalizationStyles';
import { CHAT_WIDE_WIDTH, useChatMaxWidth, useChatOuterGutter } from './ChatWidthContext';
import * as React from "react";
import { Image, Platform, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Ionicons } from '@expo/vector-icons';
import { MarkdownView, type OptionPressContext } from "./markdown/MarkdownView";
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
import { useHonorDirectory, useMemberHonorBubble } from '@/sync/useMemberHonors';
import type { IllustratedShopFrameId } from '@/sync/apiHonors';
import { isSeasonalSkin, resolveCalendarSeasonalSkin } from '@/utils/lmc/seasonalSkin';
import { MemberFramedAvatar } from './lmc/honors/MemberFramedAvatar';
import { openMemberMiniProfile } from './lmc/honors/MemberIdentityChip';
import { ILLUSTRATED_BUBBLE_SPECS, ILLUSTRATED_PENDANT_SPECS, illustratedPendantBox } from './lmc/honors/honorIllustratedAssets';
import { useOwnTierAvatar } from './lmc/settings/holidayFrameState';
import { TurnSavedFilesIndexContext } from './markdown/TurnSavedFilesContext';
import type { SavedFileMeta } from '@/utils/lmc/turnSavedFiles';
import { UserMessageBubbleShell } from './lmc/honors/UserMessageBubbleShell';
import { Option } from './markdown/MarkdownView';
import { layout } from "./layout";
import { parseLocalCommandMessage, isUserSlashCommandEcho, isBlankUserText } from './parseLocalCommandMessage';
import { LongPressCopyable } from './LongPressCopyable';
import { MessageCopyButton } from './MessageCopyButton';
import { MessageRichTextCopyButton } from './MessageRichTextCopyButton';
import { MessageDingtalkForwardButton, MessageDingtalkReceipts } from './MessageDingtalkForwardButton';
import { MessageResourceHubButton, MessageResourceHubReceipts } from './MessageResourceHubButton';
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
import { resolvePatrolWakeup, type PatrolWakeup } from '@/utils/lmc/patrolWakeup';
import { quietPillTones } from './lmc/quietPill';
import { parseSpecialistReceipt, parseSpecialistDispatch } from '@/utils/lmc/specialistMessage';
import { InChatSpecialistCard } from './lmc/InChatSpecialistCards';
import { parseLiaisonToolCall, parseLiaisonTranscriptMessage } from '@/utils/lmc/liaisonMessage';
import { InChatLiaisonCallCard, InChatLiaisonDivider } from './lmc/InChatLiaisonCards';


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
  /** Published files this reply links to; each is drawn once, in place. */
  savedFiles?: ReadonlyMap<string, SavedFileMeta>;
  /** Narrow ownership props passed from ChatList so rows skip subscribing to volatile session heartbeats. */
  sessionShared?: boolean;
  sessionOwnerAccountId?: string | null;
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
    && !parseSpecialistReceipt(props.message)
  ) {
    return null;
  }
  const isUserText = props.message.kind === 'user-text' && !parseSpecialistReceipt(props.message);
  return (
    <View
      {...(Platform.OS === 'web' && animateEntry ? { dataSet: { lmcMessage: isUserText ? 'user' : 'true' } } : {})}
      style={styles.messageContainer}
      renderToHardwareTextureAndroid={Platform.OS !== 'web'}
    >
      <View
        style={[
          styles.messageContent,
          { maxWidth: props.withinChatColumn ? '100%' : chatMaxWidth },
          isUserText && !props.withinChatColumn ? styles.messageContentVisibleOverflow : null,
        ]}
      >
        <GalleryPlace message={props.message}>
          <RenderBlock
            message={props.message}
            metadata={props.metadata}
            sessionId={props.sessionId}
            getMessageById={props.getMessageById}
            copyText={props.copyText}
            attachedFiles={props.attachedFiles}
            withinChatColumn={props.withinChatColumn}
            savedFiles={props.savedFiles}
            sessionShared={props.sessionShared}
            sessionOwnerAccountId={props.sessionOwnerAccountId}
          />
        </GalleryPlace>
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
  withinChatColumn?: boolean;
  savedFiles?: ReadonlyMap<string, SavedFileMeta>;
  sessionShared?: boolean;
  sessionOwnerAccountId?: string | null;
}): React.ReactElement {
  switch (props.message.kind) {
    case 'user-text':
      return (
        <UserTextBlock
          message={props.message}
          metadata={props.metadata}
          sessionId={props.sessionId}
          attachedFiles={props.attachedFiles}
          withinChatColumn={props.withinChatColumn}
          sessionShared={props.sessionShared}
          sessionOwnerAccountId={props.sessionOwnerAccountId}
        />
      );

    case 'agent-text':
      return <AgentTextBlock message={props.message} sessionId={props.sessionId} copyText={props.copyText} savedFiles={props.savedFiles} />;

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
  withinChatColumn?: boolean;
  sessionShared?: boolean;
  sessionOwnerAccountId?: string | null;
}) {
  if (props.sessionShared !== undefined) {
    return (
      <UserTextBlockBody
        message={props.message}
        metadata={props.metadata}
        sessionId={props.sessionId}
        attachedFiles={props.attachedFiles}
        withinChatColumn={props.withinChatColumn}
        sessionShared={props.sessionShared}
        sessionOwnerAccountId={props.sessionOwnerAccountId ?? null}
      />
    );
  }
  return <UserTextBlockWithSession {...props} />;
}

function UserTextBlockWithSession(props: {
  message: UserTextMessage;
  metadata: Metadata | null;
  sessionId: string;
  attachedFiles?: ToolCallMessage[];
  withinChatColumn?: boolean;
}) {
  const session = useSession(props.sessionId);
  return (
    <UserTextBlockBody
      {...props}
      sessionShared={Boolean(session?.shared)}
      sessionOwnerAccountId={session?.ownerAccountId ?? null}
    />
  );
}

function UserTextBlockBody(props: {
  message: UserTextMessage;
  metadata: Metadata | null;
  sessionId: string;
  attachedFiles?: ToolCallMessage[];
  withinChatColumn?: boolean;
  sessionShared: boolean;
  sessionOwnerAccountId: string | null;
}) {
  const optionSendLocksRef = React.useRef<Map<string, { inFlight: boolean; lastKey: string; lastAt: number }>>(new Map());
  React.useEffect(() => {
    optionSendLocksRef.current.clear();
  }, [props.sessionId, props.message.id]);
  const handleOptionPress = React.useCallback(async (option: Option, context?: OptionPressContext): Promise<boolean> => {
    const text = option.title;
    const blockId = context?.blockId ?? 'default';
    let lock = optionSendLocksRef.current.get(blockId);
    if (!lock) {
      lock = { inFlight: false, lastKey: '', lastAt: 0 };
      optionSendLocksRef.current.set(blockId, lock);
    }
    const now = Date.now();
    if (lock.inFlight || (lock.lastKey === text && now - lock.lastAt < 2500)) {
      return false;
    }
    lock.inFlight = true;
    let rejected = false;
    try {
      await sync.sendMessage(props.sessionId, text, {
        source: 'option',
        onRejected: () => {
          rejected = true;
          lock.lastKey = '';
          lock.lastAt = 0;
          context?.onRejected?.();
          return false;
        },
      });
      if (rejected) return false;
      lock.lastKey = text;
      lock.lastAt = Date.now();
      return true;
    } catch {
      return false;
    } finally {
      lock.inFlight = false;
    }
  }, [props.sessionId]);

  const userMessageBubbleColor = useSetting('userMessageBubbleColor');
  const { theme } = useUnistyles();
  const personalization = useSetting('personalization');
  // In a shared session each bubble wears its sender's look, not the viewer's.
  const actorId = props.message.meta?.actor?.id ?? null;
  const senderAccountId = actorId ?? (props.sessionShared ? props.sessionOwnerAccountId : null);
  const isSelfHint = !props.sessionShared && !actorId;
  const { bubble: communityBubble, isSelfSender, honorsEnabled } = useMemberHonorBubble(senderAccountId, isSelfHint);
  const bubbleLook = {
    // An equipped community bubble wins; your own messages otherwise take your free base theme,
    // and a teammate without one stays neutral so your color never passes for theirs.
    bubble: honorsEnabled ? communityBubble : null,
    baseTheme: isSelfSender ? userMessageBubbleColor : 'gray',
    accent: personalization?.accent,
  };
  const frame = {
    senderAccountId,
    isSelfSender,
    shared: props.sessionShared,
    actorName: props.message.meta?.actor?.name ?? null,
    illustratedBubble: honorsEnabled && Boolean(communityBubble && communityBubble.bubbleId in ILLUSTRATED_BUBBLE_SPECS),
    withinChatColumn: Boolean(props.withinChatColumn),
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
  const receipt = parseSpecialistReceipt(props.message);
  if (receipt) return <InChatSpecialistCard item={receipt} />;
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
  // A colleague's question or answer, handed in by the runner with framing only the engine needs.
  const liaison = parseLiaisonTranscriptMessage(props.message);
  if (liaison) {
    return <InChatLiaisonDivider item={liaison} createdAt={props.message.createdAt} />;
  }
  // Sent by a routine or a mission: a line across the transcript, not something the user said.
  const patrol = props.attachedFiles?.length ? null : resolvePatrolWakeup(props.message);
  if (patrol) {
    return <PatrolWakeupDivider patrol={patrol} createdAt={props.message.createdAt} />;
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
      <UserMessageFrame {...frame}>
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
        <View {...ACTION_REVEAL} style={styles.userCopyAction}><MessageCopyButton text={parsed.goal} /></View>
      </UserMessageFrame>
    );
  }
  if (parsed.kind === 'command-run') {
    const commandText = parsed.args ? `/${parsed.commandName} ${parsed.args}` : `/${parsed.commandName}`;
    return (
      <UserMessageFrame {...frame}>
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
        <View {...ACTION_REVEAL} style={styles.userCopyAction}><MessageCopyButton text={commandText} /></View>
      </UserMessageFrame>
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
    <UserMessageFrame {...frame}>
      {/* Native long-press remains available; the visible button also works in
          phone browsers, where the OS can swallow long-press gestures. */}
      {hasText
        ? <LongPressCopyable style={styles.userCopyTarget} text={parsed.text}>{bubble}</LongPressCopyable>
        : <View style={styles.userCopyTarget}>{bubble}</View>}
      {hasText ? <View {...ACTION_REVEAL} style={styles.userCopyAction}><MessageCopyButton text={parsed.text} /></View> : null}
    </UserMessageFrame>
  );
}

/**
 * Outer right-margin avatar layout: hangs outside the centred transcript column
 * so user bubbles align flush with assistant cards and auto-hides cleanly when
 * the viewport lacks outer gutter room (phones, split panes, narrow windows).
 * Because user bubbles sit 16px inside `messageContent`, `gap: 12` places the
 * 32px circle 12px right of the bubble (+28px past `messageContent`), so
 * `minGutter: 36` leaves 52px+ clear from bubble edge to nav rail/scrollbar
 * and cleanly supports both 1920px wide mode (90%) and 1366px+ standard mode.
 */
export const USER_MESSAGE_OUTER_AVATAR = { size: 32, gap: 12, minGutter: 36 } as const;

/** How far a frame reaches above and to the right of an avatar of `size`. */
export function avatarFrameReach(frameId: string | null | undefined, size: number): { top: number; right: number } {
  if (!frameId) return { top: 0, right: 0 };
  if (frameId in ILLUSTRATED_PENDANT_SPECS) {
    const box = illustratedPendantBox(frameId as IllustratedShopFrameId, size);
    return { top: Math.max(0, Math.ceil(-box.top)), right: Math.max(0, Math.ceil(-box.left)) };
  }
  // Vector and uploaded frames stay within about a third of the avatar.
  const reach = Math.ceil(size * 0.3);
  return { top: reach, right: reach };
}

/**
 * A user message bubble aligned flush to the transcript column's right edge,
 * with the sender's avatar hanging in the outer right margin whenever there is
 * sufficient unobstructed gutter room. Narrow viewports hide the outer avatar
 * automatically with zero layout shift to the bubble or shared sender label.
 */
/** Mounted only for self-authored outer avatars so viewing teammates' sessions never subscribes to `useOwnTierAvatar`. */
const SelfOuterMessageAvatar = React.memo(function SelfOuterMessageAvatar(props: {
  fallbackName: string;
  memberAvatarUrl: string | null | undefined;
  level: number;
  size: number;
  frameId: string | null;
  holidayFramesEnabled: boolean;
}) {
  const own = useOwnTierAvatar();
  return (
    <MemberFramedAvatar
      testID="user-message-avatar"
      name={props.fallbackName || own.fallbackInitial || ''}
      avatarUrl={own.avatarUrl ?? props.memberAvatarUrl}
      level={props.level}
      size={props.size}
      frameId={props.frameId}
      holidayFramesEnabled={props.holidayFramesEnabled}
    />
  );
});

/** Secondary message actions: see `[data-yulor-action-reveal]` in interaction.css. */
const ACTION_REVEAL = Platform.OS === 'web' ? ({ dataSet: { yulorActionReveal: 'true' } } as object) : {};
const ACTION_HOST = Platform.OS === 'web' ? ({ dataSet: { yulorActionHost: 'true' } } as object) : {};

const UserMessageFrame = React.memo(function UserMessageFrame(props: {
  senderAccountId: string | null;
  isSelfSender: boolean;
  shared: boolean;
  actorName: string | null;
  illustratedBubble: boolean;
  withinChatColumn: boolean;
  children: React.ReactNode;
}) {
  const { theme } = useUnistyles();
  const chatMaxWidth = useChatMaxWidth();
  const measuredOuterGutter = useChatOuterGutter();
  const { width: windowWidth } = useWindowDimensions();
  const effectiveOuterGutter = props.withinChatColumn
    ? 0
    : measuredOuterGutter ?? (
      chatMaxWidth === CHAT_WIDE_WIDTH
        ? Math.floor(windowWidth * 0.05)
        : Math.max(0, Math.floor((windowWidth - chatMaxWidth) / 2))
    );
  const showAvatar = useSetting('showUserMessageAvatar') !== false
    && effectiveOuterGutter >= USER_MESSAGE_OUTER_AVATAR.minGutter;
  const honor = useHonorDirectory();
  const size = USER_MESSAGE_OUTER_AVATAR.size;
  const honorsEnabled = honor.communityConfig.honorsEnabled;
  const viewerId = honor.myHonors?.accountId ?? honor.directory?.viewer.accountId ?? null;
  const accountId = props.senderAccountId ?? (props.isSelfSender ? viewerId : null);
  const member = accountId && honorsEnabled ? honor.directory?.members[accountId] ?? null : null;
  const name = props.actorName ?? (props.shared ? member?.displayName ?? null : null);
  const fallbackName = name ?? member?.displayName ?? '';
  const frameId = honorsEnabled ? (props.isSelfSender ? honor.ownCustomFrameId ?? member?.equippedFrameId : member?.equippedFrameId) ?? null : null;
  // The bubble's first line sits about 20px below its top edge; the avatar is centred on it.
  const avatarTop = Math.max(0, 20 - size / 2);
  const frameVisible = Boolean(frameId && frameId !== 'off') && (
    frameId === 'auto'
      ? Boolean(honor.communityConfig.holidayFramesEnabled && resolveCalendarSeasonalSkin() !== null)
      : frameId?.startsWith('seasonal:')
        ? Boolean(honor.communityConfig.holidayFramesEnabled && isSeasonalSkin(frameId.slice('seasonal:'.length)))
        : honorsEnabled
  );
  const reach = showAvatar && frameVisible ? avatarFrameReach(frameId, size) : { top: 0, right: 0 };
  // Only vertical headroom is reserved for tall toppers; horizontal padding stays
  // untouched at 16px so bubbles always align flush with assistant cards.
  const nameOffset = name ? 22 : 0;
  const safe = {
    paddingTop: Math.max(0, reach.top - (avatarTop + nameOffset), props.illustratedBubble ? 4 : 0),
    paddingBottom: props.illustratedBubble ? 4 : 0,
  };
  const canOpenProfile = props.shared && Boolean(member);
  const avatar = showAvatar ? (
    props.isSelfSender ? (
      <SelfOuterMessageAvatar
        fallbackName={fallbackName}
        memberAvatarUrl={member?.avatarUrl}
        level={member?.highestTierLevel ?? 1}
        size={size}
        frameId={frameId}
        holidayFramesEnabled={honor.communityConfig.holidayFramesEnabled}
      />
    ) : (
      <MemberFramedAvatar
        testID="user-message-avatar"
        name={fallbackName}
        avatarUrl={member?.avatarUrl}
        level={member?.highestTierLevel ?? 1}
        size={size}
        frameId={frameId}
        holidayFramesEnabled={honor.communityConfig.holidayFramesEnabled}
      />
    )
  ) : null;
  return (
    <View {...ACTION_HOST} style={[styles.userMessageContainer, safe]}>
      {name ? (
        canOpenProfile ? (
          <Pressable
            testID="user-message-sender-name"
            accessibilityRole="button"
            accessibilityLabel={t('message.openSenderProfile', { name })}
            onPress={() => openMemberMiniProfile(accountId!)}
            style={({ pressed }) => ({ marginBottom: 6, borderRadius: 6, opacity: pressed ? 0.65 : 1 })}
          >
            <Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 12, lineHeight: 16 }}>{name}</Text>
          </Pressable>
        ) : (
          <Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 12, lineHeight: 16, marginBottom: 6 }}>{name}</Text>
        )
      ) : null}
      <View style={styles.userMessageRow}>
        <View style={styles.userMessageColumn}>{props.children}</View>
        {avatar ? (
          <View
            testID="user-message-avatar-gutter"
            pointerEvents={canOpenProfile ? 'box-none' : 'none'}
            style={[styles.userMessageOuterAvatar, { top: avatarTop }]}
          >
            {canOpenProfile ? (
              <Pressable
                testID="user-message-avatar-open"
                accessibilityRole="button"
                accessibilityLabel={t('message.openSenderProfile', { name: name ?? '' })}
                onPress={() => openMemberMiniProfile(accountId!)}
                style={{ borderRadius: 999 }}
              >
                {avatar}
              </Pressable>
            ) : avatar}
          </View>
        ) : null}
      </View>
    </View>
  );
});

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
  savedFiles?: ReadonlyMap<string, SavedFileMeta>;
}) {
  // A reply drawn outside the main list (a turn timeline, a tool group) finds its files here.
  const turnSavedFiles = React.useContext(TurnSavedFilesIndexContext);
  const savedFiles = props.savedFiles ?? turnSavedFiles?.get(props.message.id);
  const optionSendLocksRef = React.useRef<Map<string, { inFlight: boolean; lastKey: string; lastAt: number }>>(new Map());
  React.useEffect(() => {
    optionSendLocksRef.current.clear();
  }, [props.sessionId, props.message.id]);
  const handleOptionPress = React.useCallback(async (option: Option, context?: OptionPressContext): Promise<boolean> => {
    const text = option.prompt ?? option.title;
    const blockId = context?.blockId ?? 'default';
    let lock = optionSendLocksRef.current.get(blockId);
    if (!lock) {
      lock = { inFlight: false, lastKey: '', lastAt: 0 };
      optionSendLocksRef.current.set(blockId, lock);
    }
    const now = Date.now();
    if (lock.inFlight || (lock.lastKey === text && now - lock.lastAt < 2500)) {
      return false;
    }
    lock.inFlight = true;
    let rejected = false;
    try {
      await sync.sendMessage(props.sessionId, text, {
        source: 'option',
        onRejected: () => {
          rejected = true;
          lock.lastKey = '';
          lock.lastAt = 0;
          context?.onRejected?.();
          return false;
        },
      });
      if (rejected) return false;
      lock.lastKey = text;
      lock.lastAt = Date.now();
      return true;
    } catch {
      return false;
    } finally {
      lock.inFlight = false;
    }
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

  if (props.message.isThinking) {
    return <ThinkingCard text={props.message.text} />;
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
              yulorActionHost: 'true',
              lmcSessionId: props.sessionId,
              lmcMessageId: props.message.id,
              ...(isStreaming ? { lmcAgentStream: 'true' } : {}),
            },
          }
        : {})}
      style={styles.agentMessageContainer}
    >
      <MarkdownView markdown={props.message.text} streaming={isStreaming} inferOptions allowRecommendations onOptionPress={handleOptionPress} sessionId={props.sessionId} messageId={props.message.id} savedFiles={savedFiles} />
      {props.copyText ? <View
        testID="message-response-actions"
        {...(Platform.OS === 'web' ? { dataSet: { lmcCopyIgnore: 'true', imageExportIgnore: 'true' } } : {})}
        style={styles.agentMessageActions}
      >
        <MessageCopyButton text={props.copyText} />
        {timestampNode}
        {/* Quiet until the reply is hovered or focused on a desktop; the space is always reserved. */}
        <View {...ACTION_REVEAL} style={styles.agentMessageMoreActions}>
          <MessageRichTextCopyButton text={props.copyText} />
          <MessageImageCopyButton text={props.copyText} sessionId={props.sessionId} />
          <MessageDingtalkForwardButton sessionId={props.sessionId} messageId={props.message.id} text={props.copyText} />
          <MessageResourceHubButton sessionId={props.sessionId} messageId={props.message.id} text={props.copyText} />
          <MessageBranchButton sessionId={props.sessionId} messageId={props.message.id} />
        </View>
      </View> : null}
      <MessageResourceHubReceipts sessionId={props.sessionId} messageId={props.message.id} />
      {/* Also under a reply in the middle of a turn: an excerpt can be sent from any of them. */}
      <MessageDingtalkReceipts sessionId={props.sessionId} messageId={props.message.id} />
    </View>
  );
}

/** Where the chat woke by itself. It opens to show the prompt it was woken with. */
const PatrolWakeupDivider = React.memo(function PatrolWakeupDivider({ patrol, createdAt }: { patrol: PatrolWakeup; createdAt: number }) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const tones = quietPillTones(theme);
  const date = new Date(createdAt);
  const time = Number.isFinite(date.getTime()) ? date.toLocaleTimeString(getDateLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null;
  const kind = t(patrol.kind === 'autopilot' ? 'lmc.sleep.autopilotWakeup' : 'lmc.sleep.patrolWakeup');
  const ink = { fontSize: 12, lineHeight: 18, color: tones.mute, ...Typography.default() };
  return (
    <View testID="patrol-wakeup" style={styles.handoffContainer}>
      <View style={styles.patrolRow}>
        <View style={[styles.patrolRule, { backgroundColor: tones.line }]} />
        <Pressable
          testID="patrol-wakeup-toggle"
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
          accessibilityLabel={[kind, patrol.title, time].filter(Boolean).join(' · ')}
          disabled={!patrol.prompt}
          hitSlop={{ top: 8, bottom: 8 }}
          onPress={() => setOpen((current) => !current)}
          style={({ pressed }) => [styles.patrolPill, { borderColor: tones.line, backgroundColor: tones.fill, opacity: pressed ? 0.75 : 1 }]}
        >
          <Ionicons name="infinite-outline" size={15} color={tones.mute} />
          <Text numberOfLines={1} style={[ink, { flexShrink: 0 }]}>{kind}</Text>
          {patrol.title ? <Text testID="patrol-wakeup-title" numberOfLines={1} style={[ink, { flexShrink: 1, minWidth: 0, color: tones.ink }]}>{`· ${patrol.title}`}</Text> : null}
          {time ? <Text numberOfLines={1} style={[ink, { flexShrink: 0, fontVariant: ['tabular-nums'] }]}>{`· ${time}`}</Text> : null}
          {patrol.prompt ? <SmoothChevron expanded={open} mode="down-up" size={12} color={tones.mute} /> : null}
        </Pressable>
        <View style={[styles.patrolRule, { backgroundColor: tones.line }]} />
      </View>
      <SmoothCollapsible expanded={open} unmountWhenCollapsed>
        <View testID="patrol-wakeup-body" style={[styles.patrolBody, { borderColor: tones.line, backgroundColor: tones.fill }]}>
          <Text selectable style={[styles.patrolText, { color: tones.ink }]}>{patrol.prompt}</Text>
          <MessageCopyButton compact text={patrol.prompt} style={{ alignSelf: 'flex-start' }} />
        </View>
      </SmoothCollapsible>
    </View>
  );
});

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

function ThinkingCard({ text }: { text: string }) {
  const [expanded, setExpanded] = React.useState(false);
  const { theme } = useUnistyles();
  const body = text.replace(/^\*([\s\S]+)\*$/, '$1').trim();
  if (!body) return null;
  return <View testID="thinking-card" style={{ flex: 1, minWidth: 0, borderWidth: 1, borderColor: theme.colors.divider, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 4 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}
      style={{ flexDirection: 'row', gap: 8, alignItems: 'center', paddingVertical: 7, borderRadius: 8 }}>
      <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} color={theme.colors.textSecondary} size={14} />
      <Text style={{ color: theme.colors.textSecondary, fontSize: 13 }}>{t('lmc.specialists.thoughtStream')}</Text>
      {!expanded && <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.textSecondary, fontSize: 12 }}>{body.slice(-120).replace(/\s+/g, ' ')}</Text>}
    </Pressable>
    {expanded && <Text selectable style={{ color: theme.colors.textSecondary, lineHeight: 20, fontSize: 13 }}>{body}</Text>}
  </View>;
}

function GeneratedPicture({ uri, ratio, label, sessionId }: { uri: string | null; ratio: number; label: string; sessionId: string }) {
  const gallery = useGalleryImage(sessionId, uri, label);
  return <GeneratedImageCard uri={uri} ratio={ratio}>
    {uri && <Pressable accessibilityRole="button" accessibilityLabel={label}
      style={{ width: '100%', height: '100%', borderRadius: 12 }} onPress={() => openImagePreview(uri, label, ...gallery())}>
      <Image source={{ uri }} resizeMode="contain" style={{ width: '100%', height: '100%' }} />
    </Pressable>}
  </GeneratedImageCard>;
}

/** What a call produced, in its own order: pictures in a row stand side by side where there is room, words keep their place between them. */
function ImageResult({ image, sessionId }: { image: NonNullable<ReturnType<typeof generatedImages>>; sessionId: string }) {
  const { theme } = useUnistyles();
  const label = t('lmc.specialists.generatedPicture');
  const total = image.parts.filter((part) => part.type === 'image').length;
  const rows: ({ text: string } | { from: number; uris: (string | null)[] })[] = [];
  let count = 0;
  for (const part of image.parts.length > 0 ? image.parts : [{ type: 'image' as const, uri: null }]) {
    if (part.type === 'text') { rows.push({ text: part.text }); continue; }
    const last = rows[rows.length - 1];
    if (last && 'uris' in last) last.uris.push(part.uri);
    else rows.push({ from: count, uris: [part.uri] });
    count++;
  }
  return <View testID="generated-images" style={{ width: '100%', maxWidth: 520, alignSelf: 'flex-start', gap: 8 }}>
    {rows.map((row, key) => ('text' in row
      ? <Text key={key} testID="generated-images-text" selectable style={{ color: theme.colors.text, fontSize: 14, lineHeight: 21 }}>{row.text}</Text>
      : <View key={key} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {row.uris.map((uri, offset) => <View key={offset} style={{ flexGrow: 1, flexBasis: row.uris.length > 1 ? 200 : '100%', minWidth: 0, maxWidth: '100%' }}>
          <GalleryPlace at={row.from + offset}>
            <GeneratedPicture uri={uri} ratio={image.ratio} label={total > 1 ? `${label} ${row.from + offset + 1}/${total}` : label} sessionId={sessionId} />
          </GalleryPlace>
        </View>)}
      </View>))}
  </View>;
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
  const image = generatedImages(props.message.tool);
  if (image) return <ImageResult image={image} sessionId={props.sessionId} />;
  if (props.message.tool.name === 'CodexReasoning') {
    const { input, result } = props.message.tool;
    return <ThinkingCard text={typeof result?.content === 'string' ? result.content
      : typeof input?.title === 'string' ? input.title : t('lmc.specialists.thoughtStream')} />;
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
  const dispatch = parseSpecialistDispatch(props.message.tool);
  if (dispatch) return <InChatSpecialistCard item={dispatch} />;
  const liaison = parseLiaisonToolCall(props.message.tool);
  if (liaison) {
    return (
      <View style={styles.toolContainer}>
        <InChatLiaisonCallCard call={liaison} running={props.message.tool.state === 'running'} sessionId={props.sessionId} />
      </View>
    );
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
  messageContentVisibleOverflow: {
    overflow: 'visible',
  },
  userMessageContainer: {
    width: '100%',
    maxWidth: '100%',
    flexDirection: 'column',
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    paddingHorizontal: 16,
  },
  userMessageRow: {
    position: 'relative',
    width: '100%',
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'flex-end',
  },
  userMessageColumn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'column',
    alignItems: 'flex-end',
  },
  userMessageOuterAvatar: {
    position: 'absolute',
    left: '100%',
    marginLeft: USER_MESSAGE_OUTER_AVATAR.gap,
    zIndex: 1,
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
  // Pulled left by the icon's own inset, so the first glyph sits on the text edge.
  agentMessageActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginTop: 2,
    marginLeft: -6,
  },
  agentMessageMoreActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    flexShrink: 1,
    minWidth: 0,
  },
  agentMessageTime: {
    color: theme.colors.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
    marginLeft: 2,
    marginRight: 4,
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
  patrolRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  patrolRule: { flex: 1, minWidth: 12, height: StyleSheet.hairlineWidth },
  // Grows with its words and gives way before the rules do.
  patrolPill: { flexShrink: 1, minWidth: 0, maxWidth: '86%', minHeight: 28, paddingHorizontal: 11, borderRadius: 14, borderWidth: Platform.select({ web: 1, default: StyleSheet.hairlineWidth }), flexDirection: 'row', alignItems: 'center', gap: 5 },
  patrolBody: { borderWidth: Platform.select({ web: 1, default: StyleSheet.hairlineWidth }), borderRadius: 12, paddingVertical: 10, paddingLeft: 14, paddingRight: 8, flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  patrolText: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 21, ...Typography.default(), ...Platform.select({ web: { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } as any }) },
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
