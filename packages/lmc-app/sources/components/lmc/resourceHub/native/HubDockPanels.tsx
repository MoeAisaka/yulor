/** The two panels that rise from the reading dock: handing something over, and receipts with controls. */
import * as React from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { Typography } from '@/constants/Typography';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { fetchHubResource, sendHubFollowUp, useNativeHubStore, type HubResource } from '@/sync/apiNativeHub';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { serif, webData, webStyle } from '../../briefings/loungeTheme';
import { executiveAction, hubActionFailure, toggleDeskPin } from './hubActions';

/** Dark glass over a page of any colour, the same in both themes. */
export const glass = {
    ink: 'rgba(250,250,250,0.96)', sub: 'rgba(250,250,250,0.72)', line: 'rgba(255,255,255,0.14)', soft: 'rgba(255,255,255,0.09)', strong: 'rgba(255,255,255,0.18)',
    plate: { backgroundColor: 'rgba(24,24,27,0.94)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)', ...webStyle({ backdropFilter: 'blur(18px) saturate(140%)', boxShadow: '0 18px 50px -12px rgba(0,0,0,.5), 0 2px 8px rgba(0,0,0,.2)' }) },
};

export function DockPanel({ title, children, testID, width = 360 }: { title: string; children: React.ReactNode; testID: string; width?: number }) {
    return (
        <View testID={testID} role="dialog" aria-label={title} {...webData({ lmcHubPanel: 'true' })} style={[{ width, maxWidth: '100%', borderRadius: 22, padding: 18, gap: 14 }, glass.plate]}>
            <Text accessibilityRole="header" style={{ fontSize: 17, lineHeight: 24, color: glass.ink, ...serif }}>{title}</Text>
            {children}
        </View>
    );
}

export function FollowUpPanel({ resource, onDone }: { resource: HubResource; onDone: () => void }) {
    const me = useCurrentLmcAccount().accountId;
    const members = useNativeHubStore((state) => state.members);
    const [query, setQuery] = React.useState('');
    const [to, setTo] = React.useState<string | null>(null);
    const [note, setNote] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [answer, setAnswer] = React.useState<{ ok: boolean; text: string } | null>(null);
    const people = React.useMemo(() => {
        const words = query.trim().toLocaleLowerCase();
        const rest = members.filter((member) => member.id !== me && (!words || `${member.displayName} ${member.department ?? ''}`.toLocaleLowerCase().includes(words)));
        // Whoever handed it in is the likeliest person to follow it up.
        return rest.sort((a, b) => Number(b.id === resource.createdBy) - Number(a.id === resource.createdBy)).slice(0, 40);
    }, [members, me, query, resource.createdBy]);
    const person = members.find((member) => member.id === to) ?? null;
    const ready = person !== null && note.trim().length > 0 && !busy;
    const send = async () => {
        if (!ready || !to) return;
        setBusy(true);
        setAnswer(null);
        try {
            const sent = await sendHubFollowUp(resource.id, { recipientAccountId: to, note: note.trim() });
            setAnswer({ ok: true, text: t(sent.dingtalkDelivered ? 'lmc.hub.followSentBoth' : 'lmc.hub.followSent', { name: sent.recipientName }) });
            setNote('');
        } catch (error) {
            setAnswer({ ok: false, text: hubActionFailure(error) });
        } finally {
            setBusy(false);
        }
    };
    if (answer?.ok) return (
        <DockPanel testID="hub-follow-up" title={t('lmc.hub.followUp')}>
            <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Ionicons name="checkmark-circle-outline" size={20} color={glass.ink} />
                <Text testID="hub-follow-up-sent" style={{ flex: 1, fontSize: 14, lineHeight: 21, color: glass.ink }}>{answer.text}</Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
                <PanelButton testID="hub-follow-up-done" primary label={t('lmc.hub.done')} onPress={onDone} />
                <PanelButton testID="hub-follow-up-more" label={t('lmc.hub.followAnother')} onPress={() => { setAnswer(null); setTo(null); }} />
            </View>
        </DockPanel>
    );
    return (
        <DockPanel testID="hub-follow-up" title={t('lmc.hub.followUp')}>
            <View style={{ gap: 8 }}>
                <PanelInput testID="hub-follow-up-search" value={query} onChangeText={setQuery} placeholder={t('lmc.hub.findPerson')} />
                <ScrollView style={{ maxHeight: 148 }} contentContainerStyle={{ gap: 2 }} keyboardShouldPersistTaps="handled">
                    {people.map((member) => {
                        const chosen = member.id === to;
                        return (
                            <Pressable key={member.id} testID={`hub-follow-up-to-${member.id}`} accessibilityRole="radio" accessibilityLabel={member.displayName} accessibilityState={{ checked: chosen }} aria-checked={chosen} onPress={() => { setTo(member.id); setAnswer(null); }}
                                style={{ minHeight: 36, borderRadius: 10, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: chosen ? glass.strong : 'transparent' }}>
                                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, color: glass.ink }}>{member.displayName}</Text>
                                <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, lineHeight: 18, color: glass.sub }}>{member.id === resource.createdBy ? t('lmc.hub.publisher') : member.department ?? ''}</Text>
                                {chosen ? <Ionicons name="checkmark" size={16} color={glass.ink} /> : null}
                            </Pressable>
                        );
                    })}
                    {people.length === 0 ? <Text style={{ fontSize: 13, lineHeight: 20, color: glass.sub, padding: 10 }}>{t('lmc.hub.nobody')}</Text> : null}
                </ScrollView>
            </View>
            <PanelInput testID="hub-follow-up-note" value={note} onChangeText={(value) => { setNote(value); setAnswer(null); }} placeholder={t('lmc.hub.followNote')} maxLength={600} onSubmitEditing={() => void send()} />
            {answer ? <Text testID="hub-follow-up-error" accessibilityLiveRegion="polite" style={{ fontSize: 13, lineHeight: 20, color: glass.ink }}>{answer.text}</Text> : null}
            <PanelButton testID="hub-follow-up-send" primary busy={busy} disabled={!ready} label={person ? t('lmc.hub.followSend', { name: person.displayName }) : t('lmc.hub.followPick')} onPress={() => void send()} />
        </DockPanel>
    );
}

/** Real names of who opened it, and what an executive may do about it. */
export function ReceiptsPanel({ resource, onLeave }: { resource: HubResource; onLeave: () => void }) {
    const [failed, setFailed] = React.useState(false);
    const [running, setRunning] = React.useState<string | null>(null);
    React.useEffect(() => { fetchHubResource(resource.id).catch(() => setFailed(true)); }, [resource.id]);
    const readers = resource.readers;
    const now = Date.now();
    const run = async (key: string, call: () => Promise<boolean>) => {
        if (running) return;
        setRunning(key);
        const done = await call();
        setRunning(null);
        if (done && key === 'archive') onLeave();
    };
    return (
        <DockPanel testID="hub-receipts" title={readers ? t('lmc.hub.readBy', { count: readers.length }) : t('lmc.hub.receipts')}>
            {readers?.length ? (
                <ScrollView style={{ maxHeight: 180 }} contentContainerStyle={{ gap: 8 }}>
                    {readers.map((reader) => (
                        <View key={reader.id} style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, lineHeight: 20, color: glass.ink }}>{reader.displayName}</Text>
                            <Text style={{ fontSize: 12, lineHeight: 18, color: glass.sub, fontVariant: ['tabular-nums'] }}>{formatRelativeShort(reader.lastReadAt, now)}</Text>
                        </View>
                    ))}
                </ScrollView>
            ) : <Text style={{ fontSize: 13, lineHeight: 20, color: glass.sub }}>{readers ? t('lmc.hub.nobodyYet') : failed ? t('lmc.hub.loadFailed') : t('common.loading')}</Text>}
            {resource.canExecutiveControl ? (
                <View style={{ gap: 2, borderTopWidth: 1, borderTopColor: glass.line, paddingTop: 10 }}>
                    <PanelRow testID="hub-pin-desk" icon={resource.executivePinned ? 'bookmark' : 'bookmark-outline'} label={resource.executivePinned ? t('lmc.hub.unpinDesk') : t('lmc.hub.pinDesk')} busy={running === 'desk'} onPress={() => void run('desk', () => toggleDeskPin(resource))} />
                    <PanelRow testID="hub-pin-all" icon={resource.pinnedGlobally ? 'pin' : 'pin-outline'} label={resource.pinnedGlobally ? t('lmc.hub.unpinAll') : t('lmc.hub.pinAll')} busy={running === 'all'} onPress={() => void run('all', () => executiveAction(resource, resource.pinnedGlobally ? 'unpin_global' : 'pin_global'))} />
                    <PanelRow testID="hub-archive" icon="archive-outline" label={resource.archived ? t('lmc.hub.restore') : t('lmc.hub.archive')} busy={running === 'archive' || running === 'restore'} onPress={() => void run(resource.archived ? 'restore' : 'archive', () => executiveAction(resource, resource.archived ? 'unarchive' : 'archive'))} />
                </View>
            ) : null}
        </DockPanel>
    );
}

export function PanelRow({ icon, label, onPress, busy = false, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; busy?: boolean; testID: string }) {
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} disabled={busy} onPress={onPress} style={{ minHeight: 40, marginHorizontal: -8, borderRadius: 11, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 11 }}>
            <Ionicons name={icon} size={17} color={glass.sub} />
            <BusySlot busy={busy} color={glass.ink}><Text style={{ fontSize: 14, lineHeight: 20, color: glass.ink }}>{label}</Text></BusySlot>
        </Pressable>
    );
}

function PanelInput(props: React.ComponentProps<typeof TextInput> & { placeholder: string }) {
    const [focused, setFocused] = React.useState(false);
    return <TextInput accessibilityLabel={props.placeholder} placeholderTextColor={glass.sub} {...props} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        style={[{ height: 40, borderRadius: 12, paddingHorizontal: 12, fontSize: 14, color: glass.ink, backgroundColor: glass.soft, borderWidth: 1, borderColor: focused ? glass.sub : 'transparent', ...Typography.default() }, webStyle({ outlineStyle: 'none' })]} />;
}

function PanelButton({ label, onPress, primary = false, busy = false, disabled = false, testID }: { label: string; onPress: () => void; primary?: boolean; busy?: boolean; disabled?: boolean; testID: string }) {
    const ink = primary ? 'rgba(24,24,27,1)' : glass.ink;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: disabled || busy, busy }} disabled={disabled || busy} onPress={onPress}
            style={{ flexGrow: 1, minHeight: 40, borderRadius: 20, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: primary ? glass.ink : glass.soft, opacity: disabled ? 0.42 : 1 }}>
            <BusySlot busy={busy} color={ink}><Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: ink, ...Typography.default('semiBold') }}>{label}</Text></BusySlot>
        </Pressable>
    );
}
