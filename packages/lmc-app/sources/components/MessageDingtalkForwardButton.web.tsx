import { iconActionFrame } from '@/components/interactionGeometry';
import * as React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useMessageDingtalkReceipts } from '@/sync/apiDingtalkForward';
import { getDateLocale, t } from '@/text';
import { extractMessageSelection } from '@/utils/lmc/selectionExtract';
import { openDingtalkForwardForMessage, openDingtalkReceipts } from './lmc/dingtalk/dingtalkForwardController';
import { latestDeliveries } from './lmc/dingtalk/dingtalkForwardModel';

/** The Markdown of what is selected right now, if all of it sits in this one message. */
function selectedMarkdownIn(messageId: string): string {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return '';
  const hostOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('[data-lmc-message-id]');
  const host = hostOf(selection.anchorNode);
  if (!host || host.dataset.lmcMessageId !== messageId || hostOf(selection.focusNode) !== host) return '';
  return extractMessageSelection(selection.getRangeAt(0), host)?.markdown.trim() ?? '';
}

export function MessageDingtalkForwardButton(props: { sessionId: string; messageId: string; text: string }) {
  const { theme } = useUnistyles();
  const enabled = useCurrentLmcAccount().dingtalkForward;
  // Read on the way down: by the time a press lands, some browsers have dropped the selection.
  const captured = React.useRef('');
  if (!enabled) return null;
  const label = t('dingtalk.forward.action');
  return (
    <div
      title={label}
      style={{ display: 'inline-flex' }}
      onPointerDownCapture={() => { captured.current = selectedMarkdownIn(props.messageId); }}
      onMouseDown={(event) => { event.preventDefault(); }}
    >
      <Pressable
        testID="message-dingtalk-forward-button"
        interaction="control"
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={10}
        onPress={() => {
          const excerpt = captured.current || selectedMarkdownIn(props.messageId);
          captured.current = '';
          // The selection has done its job; left alone, its toolbar would float over the dialog.
          window.getSelection()?.removeAllRanges();
          openDingtalkForwardForMessage(props.sessionId, props.messageId, { fullText: props.text, ...(excerpt ? { excerpt } : {}) });
        }}
        style={({ pressed }) => ({ ...iconActionFrame, opacity: pressed ? 0.5 : 1 })}
      >
        <Ionicons name="paper-plane-outline" size={16} color={theme.colors.textSecondary} />
      </Pressable>
    </div>
  );
}

const SHOWN_NAMES = 3;

function whenSent(at: number): string {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(getDateLocale(), { ...(today ? {} : { month: '2-digit', day: '2-digit' }), hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Who has this reply in DingTalk already, on one line under it. Nothing at all until it was sent once. */
export function MessageDingtalkReceipts(props: { sessionId: string; messageId: string }) {
  const { theme } = useUnistyles();
  const enabled = useCurrentLmcAccount().dingtalkForward;
  const receipts = useMessageDingtalkReceipts(props.sessionId, props.messageId, enabled);
  const deliveries = React.useMemo(() => latestDeliveries(receipts), [receipts]);
  if (!enabled || deliveries.length === 0) return null;
  const sent = deliveries.filter((r) => r.status === 'sent');
  const failed = deliveries.length - sent.length;
  const names = sent.slice(0, SHOWN_NAMES).map((r) => r.label).join(t('dingtalk.forward.separator'));
  const text = sent.length === 0 ? '' : t('dingtalk.forward.receiptSent', {
    name: sent.length > SHOWN_NAMES ? t('dingtalk.forward.receiptMore', { name: names, count: sent.length - SHOWN_NAMES }) : names,
  });
  const danger = uiTones(theme).danger.fg;
  const caption = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
  return (
    <View testID="message-dingtalk-receipts" {...({ dataSet: { lmcCopyIgnore: 'true', imageExportIgnore: 'true' } } as object)} style={{ flexDirection: 'row', maxWidth: '100%', marginTop: 2 }}>
      <Pressable
        testID="message-dingtalk-receipts-open"
        interaction="surface"
        accessibilityRole="button"
        accessibilityLabel={t('dingtalk.forward.receiptTitle')}
        onPress={() => openDingtalkReceipts(props.sessionId, props.messageId)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minWidth: 0, minHeight: 28, marginLeft: -6, paddingHorizontal: 6, borderRadius: uiRadius.control }}
      >
        <Ionicons name={failed > 0 ? 'alert-circle-outline' : 'checkmark-done'} size={14} color={failed > 0 ? danger : theme.colors.textSecondary} />
        {text ? <Text numberOfLines={1} style={{ ...caption, flexShrink: 1 }}>{text}</Text> : null}
        {failed > 0 ? <Text style={{ ...caption, flexShrink: 0, color: danger }}>{t('dingtalk.forward.receiptFailed', { count: failed })}</Text> : null}
        <Text style={{ ...caption, flexShrink: 0 }}>{`· ${whenSent(receipts[0].sentAt)}`}</Text>
      </Pressable>
    </View>
  );
}
