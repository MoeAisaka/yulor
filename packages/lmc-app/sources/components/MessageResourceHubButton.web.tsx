import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { iconActionFrame } from '@/components/interactionGeometry';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useMessageResourceHubPublications, useSessionResourceHubPublications, type ResourceHubPublication } from '@/sync/apiResourceHub';
import { getDateLocale, t } from '@/text';
import {
    copyHubResourceUrl, hubTargetsOf, openHubResourceInNewTab, openResourceHubForMessage, openResourceHubUpdate, toggleHubAutoSync, useResourceHubEnabled,
    forwardHubResource,
} from './lmc/resourceHub/resourceHubController';
import { publicationForTarget } from './lmc/resourceHub/resourceHubModel';

/** Offers a reply's pages and links to the resource hub. Absent when the reply has neither. */
export function MessageResourceHubButton(props: { sessionId: string; messageId: string; text: string }) {
  return useResourceHubEnabled(props.sessionId) ? <HubButton {...props} /> : null;
}

function HubButton({ sessionId, messageId, text }: { sessionId: string; messageId: string; text: string }) {
  const { theme } = useUnistyles();
  const publications = useSessionResourceHubPublications(sessionId, true);
  const targets = React.useMemo(() => hubTargetsOf(sessionId, messageId, text), [sessionId, messageId, text]);
  const published = publications.some((pub) => pub.messageId === messageId) || targets.some((target) => publicationForTarget(target, publications) !== null);
  if (targets.length === 0 && !published) return null;
  const label = published ? t('lmc.resourceHub.actionUpdate') : t('lmc.resourceHub.action');
  return (
    <div title={label} style={{ display: 'inline-flex' }}>
      <Pressable
        testID="message-resource-hub-button"
        interaction="control"
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={10}
        onPress={() => openResourceHubForMessage(sessionId, messageId, text)}
        style={({ pressed }) => ({ ...iconActionFrame, opacity: pressed ? 0.5 : 1 })}
      >
        <Ionicons name={published ? 'cloud-done-outline' : 'cloud-upload-outline'} size={16} color={theme.colors.textSecondary} />
      </Pressable>
    </div>
  );
}

function whenUpdated(at: number): string {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(getDateLocale(), { ...(today ? {} : { month: '2-digit', day: '2-digit' }), hour: '2-digit', minute: '2-digit', hour12: false });
}

/** What of this reply is in the resource hub, one quiet line each. */
export function MessageResourceHubReceipts(props: { sessionId: string; messageId: string }) {
  const enabled = useResourceHubEnabled(props.sessionId);
  const publications = useMessageResourceHubPublications(props.sessionId, props.messageId, enabled);
  if (!enabled || publications.length === 0) return null;
  return (
    <View testID="message-resource-hub-receipts" {...({ dataSet: { lmcCopyIgnore: 'true', imageExportIgnore: 'true' } } as object)} style={{ maxWidth: '100%', marginTop: 2 }}>
      {publications.map((publication) => <Receipt key={publication.id} publication={publication} />)}
    </View>
  );
}

function Receipt({ publication }: { publication: ResourceHubPublication }) {
  const { theme } = useUnistyles();
  const tones = uiTones(theme);
  const canForward = useCurrentLmcAccount().dingtalkForward;
  const [busy, setBusy] = React.useState(false);
  const paused = publication.lastSyncStatus === 'conflict';
  const on = publication.autoSyncEnabled;
  const caption = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
  const action = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 4, minHeight: 28, paddingHorizontal: 6, borderRadius: uiRadius.control };
  const tone = paused ? tones.warning : on ? tones.success : tones.neutral;
  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    await toggleHubAutoSync(publication);
    setBusy(false);
  };
  return (
    <View testID={`resource-hub-receipt-${publication.id}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, maxWidth: '100%' }}>
      <Pressable
        testID="resource-hub-receipt-open"
        interaction="surface"
        accessibilityRole="link"
        accessibilityLabel={t('lmc.resourceHub.openOnline', { name: publication.name })}
        onPress={() => { void openHubResourceInNewTab(publication.resourceUrl); }}
        style={{ ...action, gap: 6, marginLeft: -6, flexShrink: 1, minWidth: 0 }}
      >
        <Ionicons name="cloud-done-outline" size={14} color={theme.colors.textSecondary} />
        <Text numberOfLines={1} style={{ ...caption, flexShrink: 1, maxWidth: 260, color: theme.colors.text }}>{publication.name}</Text>
        <Text style={{ ...caption, flexShrink: 0 }}>{`· ${whenUpdated(publication.lastSyncedAt)}`}</Text>
        <Ionicons name="open-outline" size={12} color={theme.colors.textSecondary} />
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 }}>
        {publication.kind === 'hosted_html' ? (
          <Pressable
            testID="resource-hub-receipt-auto-sync"
            interaction="control"
            accessibilityRole="switch"
            accessibilityLabel={t('lmc.resourceHub.autoSync')}
            accessibilityState={{ checked: on, disabled: busy, busy }}
            disabled={busy}
            onPress={() => { void toggle(); }}
            style={{ ...action, minHeight: 22, marginHorizontal: 4, paddingHorizontal: 8, borderRadius: uiRadius.pill, backgroundColor: tone.bg, opacity: busy ? 0.6 : 1 }}
          >
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: on || paused ? tone.fg : 'transparent', borderWidth: 1, borderColor: tone.fg }} />
            <Text style={{ ...uiFont.micro, color: tone.fg, ...Typography.default() }}>{paused ? t('lmc.resourceHub.autoSyncPaused') : on ? t('lmc.resourceHub.autoSyncPillOn') : t('lmc.resourceHub.autoSyncPillOff')}</Text>
          </Pressable>
        ) : null}
        <Pressable testID="resource-hub-receipt-copy" interaction="control" accessibilityRole="button" accessibilityLabel={t('lmc.resourceHub.copyResourceLink')} onPress={() => { void copyHubResourceUrl(publication.resourceUrl); }} style={action}>
          <Text style={caption}>{t('lmc.resourceHub.copyLinkShort')}</Text>
        </Pressable>
        <Pressable testID="resource-hub-receipt-update" interaction="control" accessibilityRole="button" accessibilityLabel={t('lmc.resourceHub.actionUpdate')} onPress={() => openResourceHubUpdate(publication)} style={action}>
          <Text style={caption}>{t('lmc.resourceHub.update')}</Text>
        </Pressable>
        {canForward ? (
          <Pressable testID="resource-hub-receipt-forward" interaction="control" accessibilityRole="button" accessibilityLabel={t('dingtalk.forward.action')} onPress={() => forwardHubResource(publication)} style={action}>
            <Text style={caption}>{t('dingtalk.forward.action')}</Text>
          </Pressable>
        ) : null}
      </View>
      {paused ? <Text testID="resource-hub-receipt-conflict" style={{ ...caption, width: '100%', paddingBottom: 4, color: tones.warning.fg }}>{t('lmc.resourceHub.conflictPaused')}</Text> : null}
    </View>
  );
}
