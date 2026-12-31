/** What a specialist learns from its colleagues' work: each member offers their own chats and takes them back, and the reusable points drawn from them can be read and removed. */
import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius, uiStableGutter } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
    deleteSpecialistKnowledgeEntry, distillSpecialistKnowledge, fetchSpecialistKnowledge, subscribeSpecialistKnowledge, unsubscribeSpecialistKnowledge,
    type DigitalSpecialist, type SpecialistKnowledge,
} from '@/sync/apiSpecialists';
import { useAllSessions, useSetting } from '@/sync/storage';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { getSessionName } from '@/utils/sessionUtils';
import { MissionBadge, MissionButton, MissionNotice } from '../missionUi';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { mayBindSession } from './contextSessions';
import { SpecialistPicker } from './SpecialistPicker';
import { specialistErrorText } from './specialistsModel';

type Work = { kind: 'load' | 'add' | 'distill' } | { kind: 'revoke' | 'delete'; id: string };

export const SpecialistKnowledgePanel = React.memo(function SpecialistKnowledgePanel({ specialistId, enabled = true }: { specialistId: string; /** A paused specialist takes no new chats and distils nothing. */ enabled?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const sessions = useAllSessions();
    const locked = useSetting('lockedSessionIds') ?? [];
    const [data, setData] = React.useState<SpecialistKnowledge | null>(null);
    const [work, setWork] = React.useState<Work | null>({ kind: 'load' });
    const [error, setError] = React.useState<string | null>(null);
    /** The entry whose removal is asked about, in place. */
    const [asking, setAsking] = React.useState<string | null>(null);
    const live = React.useRef(true);
    React.useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

    const run = React.useCallback(async (next: Work, action: () => Promise<SpecialistKnowledge>, done?: (result: SpecialistKnowledge) => string) => {
        setWork(next);
        setError(null);
        try {
            const result = await action();
            if (!live.current) return;
            setData(result);
            if (done) showToast(done(result), 'success');
        } catch (failure) {
            if (live.current) setError(specialistErrorText(failure));
        }
        if (live.current) setWork(null);
    }, []);
    const load = React.useCallback(() => run({ kind: 'load' }, () => fetchSpecialistKnowledge(specialistId)), [run, specialistId]);
    React.useEffect(() => { setData(null); void load(); }, [load]);

    const mine = data?.subscriptions ?? [];
    const taken = new Set(mine.map((item) => item.sessionId));
    const choices = sessions.filter((session) => mayBindSession(session, locked) && !taken.has(session.id)).map((session) => ({ id: session.id, label: getSessionName(session) }));
    // A title says what a chat is about. One locked or closed off after it was offered keeps its row, so it can be withdrawn, but not its name.
    const nameOf = (sessionId: string) => {
        const session = sessions.find((item) => item.id === sessionId);
        if (!session) return t('lmc.specialists.knowledgeGone');
        return mayBindSession(session, locked) ? getSessionName(session) : t('lmc.specialists.knowledgeLocked');
    };
    const mayDistill = enabled && data !== null && data.subscriptionCount > 0 && (data.canManage || mine.length > 0);
    const caption = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    const heading = (text: string) => <Text accessibilityRole="header" style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default('semiBold') }}>{text}</Text>;
    const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10, paddingVertical: 8, paddingHorizontal: 12, borderRadius: uiRadius.control, backgroundColor: colors.subtle };

    return (
        <View testID="specialist-knowledge" style={{ gap: 14 }}>
            <MissionNotice testID="specialist-knowledge-privacy" icon="shield-checkmark-outline">{t('lmc.specialists.knowledgePrivacy')}</MissionNotice>
            {error ? (
                <View style={{ gap: 8, alignItems: 'flex-start' }}>
                    <MissionNotice testID="specialist-knowledge-error" tone="danger" icon="alert-circle-outline">{error}</MissionNotice>
                    {data === null ? <MissionButton label={t('common.retry')} onPress={() => void load()} /> : null}
                </View>
            ) : null}
            {data === null ? (error ? null : <ActivityIndicator style={{ paddingVertical: 20 }} color={theme.colors.textSecondary} />) : (
                <>
                    <View style={{ gap: 8 }}>
                        {heading(t('lmc.specialists.knowledgeMine', { count: mine.length }))}
                        {mine.length === 0 ? <Text testID="specialist-knowledge-none" style={caption}>{t('lmc.specialists.knowledgeNone')}</Text> : null}
                        {mine.map((item) => (
                            <View key={item.id} testID={`specialist-knowledge-source-${item.sessionId}`} style={row}>
                                <Ionicons name="chatbubble-outline" size={15} color={theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{nameOf(item.sessionId)}</Text>
                                <MissionButton testID={`specialist-knowledge-revoke-${item.sessionId}`} label={t('lmc.specialists.knowledgeRevoke')} busy={work?.kind === 'revoke' && work.id === item.sessionId} disabled={work !== null}
                                    onPress={() => void run({ kind: 'revoke', id: item.sessionId }, () => unsubscribeSpecialistKnowledge(specialistId, item.sessionId), () => t('lmc.specialists.knowledgeRevoked'))} />
                            </View>
                        ))}
                        {enabled ? (
                            <SpecialistPicker testID="specialist-knowledge-add" label={t('lmc.specialists.knowledgeAdd')} hint={t('lmc.specialists.knowledgeAddHint')} placeholder={work?.kind === 'add' ? t('common.loading') : t('lmc.specialists.choose')} options={choices} value={[]}
                                onChange={([sessionId]) => { if (sessionId && work === null) void run({ kind: 'add' }, () => subscribeSpecialistKnowledge(specialistId, sessionId), () => t('lmc.specialists.knowledgeAdded')); }} />
                        ) : <Text style={caption}>{t('lmc.specialists.errPaused')}</Text>}
                    </View>
                    <View style={{ gap: 8, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.border }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                            <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                                {heading(t('lmc.specialists.knowledgeEntries', { count: data.entryCount }))}
                                <Text testID="specialist-knowledge-total" style={caption}>{t('lmc.specialists.knowledgeTotal', { count: data.subscriptionCount })}</Text>
                            </View>
                            <MissionButton testID="specialist-knowledge-distill" kind="primary" icon="sparkles-outline" label={t('lmc.specialists.knowledgeDistill')} busy={work?.kind === 'distill'} disabled={!mayDistill || work !== null}
                                onPress={() => void run({ kind: 'distill' }, () => distillSpecialistKnowledge(specialistId), (result) => t('lmc.specialists.knowledgeDistilled', { count: result.entryCount }))} />
                        </View>
                        {data.entries.length === 0 ? <Text testID="specialist-knowledge-empty" style={caption}>{t('lmc.specialists.knowledgeEmpty')}</Text> : null}
                        {data.entries.map((entry) => (
                            <View key={entry.id} testID={`specialist-knowledge-entry-${entry.id}`} style={{ gap: 8, padding: 12, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}>
                                <Text selectable style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{entry.text}</Text>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                    {entry.mine ? <MissionBadge tone="neutral" label={t('lmc.specialists.knowledgeFromMe')} /> : null}
                                    <Text style={{ flex: 1, minWidth: 60, ...caption }}>{formatRelativeShort(entry.createdAt, Date.now())}</Text>
                                    {!entry.canDelete ? null : asking === entry.id ? (
                                        <>
                                            <MissionButton label={t('common.cancel')} disabled={work !== null} onPress={() => setAsking(null)} />
                                            <MissionButton testID={`specialist-knowledge-delete-confirm-${entry.id}`} kind="danger" label={t('common.delete')} busy={work?.kind === 'delete' && work.id === entry.id} disabled={work !== null}
                                                onPress={() => void run({ kind: 'delete', id: entry.id }, () => deleteSpecialistKnowledgeEntry(specialistId, entry.id), () => t('lmc.specialists.knowledgeDeleted')).then(() => setAsking(null))} />
                                        </>
                                    ) : (
                                        <Pressable testID={`specialist-knowledge-delete-${entry.id}`} accessibilityRole="button" accessibilityLabel={t('common.delete')} tooltip={t('common.delete')} disabled={work !== null} hitSlop={6} onPress={() => setAsking(entry.id)}
                                            style={{ width: 32, height: 32, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center' }}>
                                            <Ionicons name="trash-outline" size={16} color={theme.colors.textSecondary} />
                                        </Pressable>
                                    )}
                                </View>
                            </View>
                        ))}
                    </View>
                </>
            )}
        </View>
    );
});

/** The same panel for those who may use a specialist but not edit it. */
const SpecialistKnowledgeDialog = React.memo(function SpecialistKnowledgeDialog({ specialist, onClose }: { specialist: Pick<DigitalSpecialist, 'id' | 'name' | 'enabled'>; onClose?: () => void }) {
    return (
        <UtilityDialog title={`${t('lmc.specialists.knowledgeTitle')} · ${specialist.name}`} onClose={onClose} maxWidth={640} testID="specialist-knowledge-dialog">
            <ScrollView style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20 }}>
                <SpecialistKnowledgePanel specialistId={specialist.id} enabled={specialist.enabled} />
            </ScrollView>
        </UtilityDialog>
    );
});

export function openSpecialistKnowledge(specialist: Pick<DigitalSpecialist, 'id' | 'name' | 'enabled'>): void {
    Modal.show({ component: SpecialistKnowledgeDialog, props: { specialist }, blurBackdrop: true });
}
