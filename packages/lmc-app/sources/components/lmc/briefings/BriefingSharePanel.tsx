/** Hands a published issue on: its link, or a private DingTalk message to one colleague at a time. */
import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { BRIEFING_LIMITS, fetchBriefingDmTargets, sendBriefingDm, type BriefingDmResponse, type BriefingDmResult, type BriefingDmTarget, type BriefingIssue } from '@/sync/apiBriefings';
import { getServerUrl } from '@/sync/serverConfig';
import { t } from '@/text';
import { briefingAddress } from '@/utils/lmc/briefingsViewModel';
import { showToast } from '../Toast';
import { DmLinkHintField } from './DmLinkHintField';
import { LoungeButton } from './loungeControls';
import { useLoungePalette } from './loungeTheme';
import { Input, Label } from './publisherFields';

const LISTED = 60;
const MAX = BRIEFING_LIMITS.dmRecipients;

function dmFailure(result: BriefingDmResult): string {
    switch (result.errorCode) {
        case 'recipient_not_executive': return t('lmc.lounge.dmExecutivesOnly');
        case 'recipient_unavailable':
        case 'dingtalk_invalid_staff': return t('dingtalk.forward.errUnavailable');
        case 'dingtalk_flow_controlled': return t('dingtalk.forward.errRate');
        case 'dingtalk_network_error':
        case 'dingtalk_token_failed': return t('dingtalk.forward.errNetwork');
        case 'dingtalk_delivery_failed': return t('dingtalk.forward.errDelivery');
        default: return t('dingtalk.forward.errGeneric');
    }
}

async function copyLink(issue: BriefingIssue): Promise<void> {
    const origin = typeof window !== 'undefined' && window.location?.origin?.startsWith('http') ? window.location.origin : getServerUrl();
    try {
        await Clipboard.setStringAsync(briefingAddress(origin, issue.id));
        showToast(t('common.copied'), 'success');
    } catch {
        showToast(t('lmc.crystals.copyFailed'), 'error');
    }
}

export function BriefingSharePanel({ issue, dirty }: { issue: BriefingIssue; /** What is on screen is not what would be sent. */ dirty: boolean }) {
    const c = useLoungePalette();
    const [open, setOpen] = React.useState(false);
    const published = issue.status === 'published';
    return (
        <View testID="publisher-share" style={{ gap: 10 }}>
            <Label text={t('lmc.lounge.share')} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <LoungeButton testID="publisher-copy-link" kind="outline" size={38} icon="link-outline" label={t('lmc.hub.copyLink')} onPress={() => void copyLink(issue)} />
                <LoungeButton testID="publisher-dm" kind="outline" size={38} icon="paper-plane-outline" label={t('lmc.lounge.dm')} disabled={!published || dirty} onPress={() => setOpen((value) => !value)} />
                {!published || dirty ? <Text testID="publisher-dm-wait" style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute }}>{published ? t('lmc.lounge.dmSaveFirst') : t('lmc.lounge.dmPublishFirst')}</Text> : null}
            </View>
            {/* Stays while something is edited: who was chosen, and who already has it, is not lost. */}
            {open && published ? <DmPanel issue={issue} locked={dirty} /> : null}
        </View>
    );
}

function DmPanel({ issue, locked }: { issue: BriefingIssue; locked: boolean }) {
    const c = useLoungePalette();
    const danger = uiTones(c.theme).danger.fg;
    const [targets, setTargets] = React.useState<{ available: boolean; colleagues: BriefingDmTarget[] } | 'failed' | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const [query, setQuery] = React.useState('');
    const [chosen, setChosen] = React.useState<readonly string[]>([]);
    const [note, setNote] = React.useState('');
    const [cover, setCover] = React.useState(true);
    const [sending, setSending] = React.useState<'self' | 'chosen' | null>(null);
    const [error, setError] = React.useState('');
    const [answer, setAnswer] = React.useState<(BriefingDmResponse & { wanted: boolean }) | null>(null);
    React.useEffect(() => {
        let live = true;
        setTargets(null);
        fetchBriefingDmTargets().then((next) => { if (live) setTargets(next); }, () => { if (live) setTargets('failed'); });
        return () => { live = false; };
    }, [attempt]);

    if (targets === null) return <Frame><ActivityIndicator size="small" color={c.sub} /></Frame>;
    if (targets === 'failed') return (
        <Frame>
            <Text testID="publisher-dm-failed" style={{ fontSize: 13, lineHeight: 20, color: c.sub }}>{t('dingtalk.forward.loadFailed')}</Text>
            <LoungeButton testID="publisher-dm-retry" kind="outline" size={34} label={t('common.retry')} onPress={() => setAttempt((count) => count + 1)} style={{ alignSelf: 'flex-start' }} />
        </Frame>
    );
    if (!targets.available) return <Frame><Text testID="publisher-dm-off" style={{ fontSize: 13, lineHeight: 20, color: c.sub }}>{t('lmc.lounge.dmOff')}</Text></Frame>;

    const closed = issue.audience === 'executives';
    const self = targets.colleagues.find((person) => person.isSelf) ?? null;
    const others = targets.colleagues.filter((person) => !person.isSelf);
    const words = query.trim().toLocaleLowerCase();
    const shown = others.filter((person) => !words || `${person.displayName} ${person.department ?? ''}`.toLocaleLowerCase().includes(words));
    const full = chosen.length >= MAX;
    const busy = sending !== null;
    // The audience may have been narrowed after someone was chosen.
    const ready = chosen.filter((id) => others.some((person) => person.accountId === id && (!closed || person.isExecutive)));
    const toggle = (id: string) => setChosen((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : ids.length < MAX ? [...ids, id] : ids));
    const send = async (kind: 'self' | 'chosen', recipientAccountIds: string[]) => {
        if (busy || locked || recipientAccountIds.length === 0) return;
        setSending(kind);
        setError('');
        setAnswer(null);
        try {
            const text = note.trim();
            const response = await sendBriefingDm(issue.id, { recipientAccountIds, ...(text ? { note: text } : {}), includeCover: cover });
            setAnswer({ ...response, wanted: cover && Boolean(issue.coverImageUrl ?? issue.fullImageUrl) });
            // Whoever has it is let go, so sending again reaches only those it did not.
            const sent = new Set(response.results.filter((item) => item.status === 'sent').map((item) => item.accountId));
            setChosen((ids) => ids.filter((id) => !sent.has(id)));
        } catch (failure) {
            // Without an answer nobody knows who has it already.
            setError((failure as { status?: number } | null)?.status === undefined ? t('dingtalk.forward.errUnknown') : failure instanceof Error ? failure.message : t('dingtalk.forward.errGeneric'));
        } finally {
            setSending(null);
        }
    };

    return (
        <Frame>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, fontSize: 13, lineHeight: 20, color: c.sub }}>{t('lmc.lounge.dmHint')}</Text>
                {self ? <LoungeButton testID="publisher-dm-self" kind="outline" size={36} icon="eye-outline" label={t('lmc.lounge.dmSelf')} busy={sending === 'self'} disabled={locked || sending === 'chosen'} onPress={() => void send('self', [self.accountId])} /> : null}
            </View>
            <Input testID="publisher-dm-search" label={t('lmc.lounge.dmSearch')} placeholder={t('lmc.lounge.dmSearch')} value={query} onChange={setQuery} max={60} />
            <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 220, borderRadius: 10, borderWidth: 1, borderColor: c.line, backgroundColor: c.paper }} contentContainerStyle={{ padding: 4 }}>
                {shown.slice(0, LISTED).map((person) => {
                    const refused = closed && !person.isExecutive;
                    const on = !refused && chosen.includes(person.accountId);
                    const off = busy || refused || (full && !on);
                    return (
                        <Pressable key={person.accountId} testID={`publisher-dm-to-${person.accountId}`} accessibilityRole="checkbox" accessibilityLabel={person.displayName} accessibilityState={{ checked: on, disabled: off }} aria-checked={on} disabled={off} onPress={() => toggle(person.accountId)}
                            style={{ minHeight: 40, borderRadius: 8, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 10, opacity: off ? 0.5 : 1 }}>
                            <Ionicons name={on ? 'checkbox' : 'square-outline'} size={18} color={on ? c.ink : c.mute} />
                            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, color: c.ink }}>{person.displayName}</Text>
                            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 18, color: c.mute }}>{refused ? t('lmc.lounge.dmExecutivesOnly') : person.department ?? ''}</Text>
                        </Pressable>
                    );
                })}
                {shown.length === 0 ? <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub, padding: 12 }}>{t('dingtalk.forward.noMatch')}</Text> : null}
                {shown.length > LISTED ? <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute, padding: 10 }}>{t('dingtalk.forward.moreResults', { count: shown.length - LISTED })}</Text> : null}
            </ScrollView>
            <Input testID="publisher-dm-note" label={t('lmc.lounge.dmNote')} placeholder={t('lmc.lounge.dmNote')} value={note} onChange={setNote} max={BRIEFING_LIMITS.dmNote} lines={2} />
            <DmLinkHintField />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                <Pressable testID="publisher-dm-cover" accessibilityRole="checkbox" accessibilityLabel={t('lmc.lounge.dmCover')} accessibilityState={{ checked: cover, disabled: busy }} aria-checked={cover} disabled={busy} onPress={() => setCover((value) => !value)} style={{ minHeight: 38, borderRadius: 8, flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 9 }}>
                    <Ionicons name={cover ? 'checkbox' : 'square-outline'} size={18} color={cover ? c.ink : c.mute} />
                    <Text style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, color: c.ink }}>{t('lmc.lounge.dmCover')}</Text>
                </Pressable>
                {full ? <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{t('dingtalk.forward.maxReached', { max: MAX })}</Text> : null}
                <LoungeButton testID="publisher-dm-send" kind="primary" size={38} label={ready.length > 0 ? t('lmc.lounge.dmSend', { count: ready.length }) : t('lmc.lounge.dmPick')} busy={sending === 'chosen'} disabled={locked || ready.length === 0 || sending === 'self'} onPress={() => void send('chosen', ready)} />
            </View>
            {error ? <Text testID="publisher-dm-error" accessibilityLiveRegion="polite" style={{ fontSize: 13, lineHeight: 20, color: danger }}>{error}</Text> : null}
            {answer ? (
                <View testID="publisher-dm-results" accessibilityLiveRegion="polite" style={{ gap: 6, borderTopWidth: 1, borderTopColor: c.line, paddingTop: 12 }}>
                    <Text style={{ fontSize: 13, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>{answer.failedCount === 0 ? t('dingtalk.forward.resultAll', { count: answer.sentCount }) : answer.sentCount === 0 ? t('dingtalk.forward.resultNone') : t('dingtalk.forward.resultPartial', { count: answer.sentCount, total: answer.results.length })}</Text>
                    {answer.sentCount > 0 && answer.wanted && !answer.coverEmbedded ? <Text testID="publisher-dm-no-cover" style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{t('lmc.lounge.dmNoCover')}</Text> : null}
                    {answer.results.map((item) => {
                        const ok = item.status === 'sent';
                        return (
                            <View key={item.accountId} testID={`publisher-dm-result-${item.accountId}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                                <View style={{ height: 20, justifyContent: 'center' }}><Ionicons name={ok ? 'checkmark-circle-outline' : 'alert-circle-outline'} size={16} color={ok ? c.live : danger} /></View>
                                <Text style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: c.ink }}>{item.displayName}</Text>
                                <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color: c.sub }}>{ok ? t('dingtalk.forward.delivered') : dmFailure(item)}</Text>
                            </View>
                        );
                    })}
                </View>
            ) : null}
        </Frame>
    );
}

function Frame({ children }: { children: React.ReactNode }) {
    const c = useLoungePalette();
    return <View testID="publisher-dm-panel" style={{ borderRadius: 14, borderWidth: 1, borderColor: c.line, padding: 16, gap: 12, backgroundColor: c.soft }}>{children}</View>;
}
