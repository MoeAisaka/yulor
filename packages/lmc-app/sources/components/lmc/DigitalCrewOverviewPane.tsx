/** "AI Crew": everyone who works unattended, whatever they run on, with the ways to hire one more. */
import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import type { AutopilotMission } from 'lmc-wire';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, touchTarget, uiFont, uiRadius, uiStableGutter, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { useSpecialistsStore, type SpecialistRun } from '@/sync/apiSpecialists';
import type { ScheduledRoutine } from '@/sync/settings';
import { t } from '@/text';
import { CrewPresetChips, CrewTagEditor } from './CyberEmployeeTagPicker';
import { crewScheduleText, crewSourceLabel, crewStatusView } from './crewText';
import { buildDigitalCrewRoster, matchesCrewFilter, type CrewFilter, type CrewMember, type CrewPersona, type CrewPresetId } from './digitalCrew';
import { MissionBadge, MissionButton } from './missionUi';
import { openSpecialistDispatch } from './specialists/SpecialistDispatchDialog';
import { specialistIcon } from './specialists/specialistIcons';

const TWO_COLUMNS_FROM = 760;
/** Finished work stays one press away instead of filling the page. */
const DONE_SHOWN = 2;

function Kpi({ testID, label, value, tone }: { testID: string; label: string; value: string; tone?: 'warning' | 'accent' | 'success' }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View testID={testID} accessible accessibilityLabel={`${label}: ${value}`} style={{ flexGrow: 1, flexBasis: 120, minWidth: 0, gap: 2, paddingHorizontal: 14, paddingVertical: 10, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}>
            <Text style={{ ...uiFont.display, color: tone ? uiTones(theme)[tone].fg : theme.colors.text, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{value}</Text>
            <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{label}</Text>
        </View>
    );
}

function CrewCard({ member, half, now, canTagMission, onOpenSession, onDetails, onTag, onDispatched }: {
    member: CrewMember;
    half: boolean;
    now: number;
    canTagMission: boolean;
    onOpenSession: (sessionId: string) => void;
    onDetails: () => void;
    onTag: (persona: CrewPersona) => Promise<boolean>;
    onDispatched: (run: SpecialistRun) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [editing, setEditing] = React.useState(false);
    const status = crewStatusView(member);
    const tone = uiTones(theme)[status.tone];
    const canTag = member.source === 'routine' || (member.source === 'mission' && canTagMission);
    const secondary = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    return (
        <View testID={`crew-card-${member.key}`} style={{ ...(half && !editing ? { flexBasis: '48%', flexGrow: 1, maxWidth: '49.4%' } : { width: '100%' }), minWidth: 0, gap: 10, padding: 14, borderRadius: uiRadius.card, borderWidth: 1, borderColor: member.status === 'attention' ? tone.border : colors.border, backgroundColor: theme.colors.surface }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', flexShrink: 0, backgroundColor: member.onDuty || member.status === 'attention' ? colors.brandSoft : colors.subtle }}>
                    <Ionicons name={specialistIcon(member.icon)} size={19} color={member.onDuty || member.status === 'attention' ? colors.brandInk : theme.colors.textSecondary} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text numberOfLines={2} style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{member.name}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        {member.role ? <MissionBadge tone="accent" label={member.role} /> : null}
                        <Text style={secondary}>{crewSourceLabel(member.source)}</Text>
                    </View>
                </View>
                <View testID={`crew-state-${member.key}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0, minHeight: 22 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone.fg }} />
                    <Text style={{ ...uiFont.caption, color: status.tone === 'neutral' ? theme.colors.textSecondary : tone.fg, ...Typography.default('semiBold') }}>{status.label}</Text>
                </View>
            </View>
            <View style={{ gap: 2 }}>
                {member.name !== member.title ? <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{member.title}</Text> : null}
                {member.summary ? <Text numberOfLines={1} style={secondary}>{member.summary}</Text> : null}
                <Text numberOfLines={1} style={{ ...uiFont.caption, color: colors.tertiary, ...Typography.default() }}>{crewScheduleText(member, now)}</Text>
            </View>
            {editing ? <CrewTagEditor item={member.source === 'mission' ? member.mission : member.source === 'routine' ? member.routine : {}} onSave={onTag} onClose={() => setEditing(false)} testID={`crew-editor-${member.key}`} /> : (
                /* Cards in one row are equally tall; their feet line up. */
                <View style={{ flexGrow: 1, justifyContent: 'flex-end' }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        {canTag && !member.tagged ? <MissionButton testID={`crew-tag-${member.key}`} icon="id-card-outline" label={t('lmc.crew.tag')} onPress={() => setEditing(true)} /> : null}
                        {member.source === 'specialist' && member.specialist.triggers.manualEnabled ? <MissionButton testID={`crew-dispatch-${member.key}`} kind="primary" icon="paper-plane-outline" label={t('lmc.specialists.dispatch')} disabled={!member.specialist.canDispatch} onPress={() => openSpecialistDispatch(member.specialist, onDispatched)} /> : null}
                        {member.sessionId ? <MissionButton testID={`crew-open-${member.key}`} icon="chatbubble-outline" label={t('lmc.specialists.openSession')} onPress={() => onOpenSession(member.sessionId!)} /> : null}
                        <MissionButton testID={`crew-details-${member.key}`} label={t('lmc.specialists.details')} onPress={onDetails} />
                        {canTag && member.tagged ? (
                            <Pressable testID={`crew-tag-${member.key}`} accessibilityRole="button" accessibilityLabel={`${t('lmc.crew.editTag')}: ${member.name}`} tooltip={t('lmc.crew.editTag')} onPress={() => setEditing(true)} {...touchTarget(36, 8)} style={{ width: 36, height: 36, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center' }}>
                                <Ionicons name="pencil-outline" size={15} color={theme.colors.textSecondary} />
                            </Pressable>
                        ) : null}
                    </View>
                </View>
            )}
        </View>
    );
}

export function DigitalCrewOverviewPane({ missions, routines, lockedSessionIds, initialFilter = 'all', onOpenSession, onOpenMission, onOpenRoutines, onOpenSpecialists, onNewRoutine, onNewMission, onTagRoutine, onTagMission }: {
    missions: readonly AutopilotMission[];
    routines: readonly ScheduledRoutine[];
    lockedSessionIds: readonly string[];
    initialFilter?: CrewFilter;
    onOpenSession: (sessionId: string) => void;
    onOpenMission: (missionId: string) => void;
    onOpenRoutines: () => void;
    onOpenSpecialists: (runId?: string) => void;
    onNewRoutine: (preset: CrewPresetId) => void;
    onNewMission: () => void;
    onTagRoutine: (routineId: string, persona: CrewPersona) => Promise<boolean>;
    onTagMission: (missionId: string, persona: CrewPersona) => Promise<boolean>;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width } = useLayoutWindowDimensions();
    const { specialists } = useSpecialistsStore();
    const { members, summary } = React.useMemo(() => buildDigitalCrewRoster({ missions, routines, specialists, lockedSessionIds }), [missions, routines, specialists, lockedSessionIds]);
    const [filter, setFilter] = React.useState<CrewFilter>(initialFilter);
    const [allDone, setAllDone] = React.useState(false);
    const isWeb = Platform.OS === 'web';
    const now = Date.now();
    const matching = members.filter((member) => matchesCrewFilter(member, filter));
    const done = matching.filter((member) => member.status === 'done');
    const hidden = allDone ? 0 : Math.max(0, done.length - DONE_SHOWN);
    const shown = hidden > 0 ? matching.slice(0, matching.length - hidden) : matching;
    const count = (key: CrewFilter) => members.filter((member) => matchesCrewFilter(member, key)).length;
    const filters: [CrewFilter, string][] = [['all', t('lmc.specialists.filterAll')], ['routine', crewSourceLabel('routine')], ['mission', crewSourceLabel('mission')], ['specialist', crewSourceLabel('specialist')], ['untagged', t('lmc.crew.filterUntagged')]];

    const recruit = (
        <View testID="crew-recruit" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <MissionButton testID="crew-new-routine" kind="primary" icon="add" label={t('lmc.crew.newRoutine')} onPress={() => onNewRoutine('patrol')} />
            {isWeb ? <MissionButton testID="crew-new-mission" icon="rocket-outline" label={t('lmc.crew.newMission')} onPress={onNewMission} /> : null}
            <MissionButton testID="crew-specialists" icon="people-outline" label={t('lmc.crew.sourceSpecialist')} onPress={() => onOpenSpecialists()} />
        </View>
    );

    return (
        <ScrollView testID="crew-pane" style={[{ flex: 1 }, isWeb && uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingTop: 6, gap: 14 }}>
            {members.length === 0 ? (
                <View testID="crew-empty" style={{ alignItems: 'center', gap: 12, paddingVertical: 40, paddingHorizontal: 12 }}>
                    <View style={{ width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandSoft }}><Ionicons name="id-card-outline" size={26} color={colors.brandInk} /></View>
                    <Text style={{ ...uiFont.title, textAlign: 'center', color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.crew.empty')}</Text>
                    <Text style={{ ...uiFont.bodySm, textAlign: 'center', maxWidth: 420, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.crew.emptyHint')}</Text>
                    <View style={{ maxWidth: 420 }}><CrewPresetChips testIDPrefix="crew-recruit" onPick={(preset) => onNewRoutine(preset.id)} /></View>
                    {recruit}
                </View>
            ) : (
                <>
                    <View testID="crew-kpis" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <Kpi testID="crew-kpi-active" label={t('lmc.crew.kpiOnDuty')} value={String(summary.activeCount)} tone={summary.activeCount > 0 ? 'success' : undefined} />
                        <Kpi testID="crew-kpi-working" label={t('lmc.crew.statusWorking')} value={String(summary.workingCount)} tone={summary.workingCount > 0 ? 'accent' : undefined} />
                        <Kpi testID="crew-kpi-attention" label={t('lmc.crew.statusAttention')} value={String(summary.attentionCount)} tone={summary.attentionCount > 0 ? 'warning' : undefined} />
                        <Kpi testID="crew-kpi-tagged" label={t('lmc.crew.kpiTagged')} value={`${summary.taggedCount}/${summary.total}`} />
                    </View>
                    {recruit}
                    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {filters.map(([key, label]) => {
                            const active = filter === key;
                            const total = count(key);
                            return (
                                <Pressable key={key} testID={`crew-filter-${key}`} accessibilityRole="radio" accessibilityLabel={`${label} (${total})`} accessibilityState={{ checked: active }} aria-checked={active} onPress={() => setFilter(key)} {...touchTarget(32, 8)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 12, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: active ? colors.brandSoft : theme.colors.surface }}>
                                    <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
                                    <Text style={{ ...uiFont.micro, color: active ? colors.brandInk : theme.colors.textSecondary, ...Typography.default() }}>{total}</Text>
                                </Pressable>
                            );
                        })}
                    </View>
                    {summary.untaggedCount > 0 && filter !== 'untagged' ? (
                        <Pressable testID="crew-untagged-banner" accessibilityRole="button" accessibilityLabel={`${t('lmc.crew.untaggedPrompt', { count: summary.untaggedCount })} ${t('lmc.crew.untaggedAction')}`} onPress={() => setFilter('untagged')} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 12, paddingVertical: 8, borderRadius: uiRadius.control, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.brandBorder, backgroundColor: colors.brandSoft }}>
                            <Ionicons name="id-card-outline" size={15} color={colors.brandInk} />
                            <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{t('lmc.crew.untaggedPrompt', { count: summary.untaggedCount })}</Text>
                            <Text style={{ ...uiFont.bodySm, color: colors.brandInk, ...Typography.default('semiBold') }}>{t('lmc.crew.untaggedAction')}</Text>
                        </Pressable>
                    ) : null}
                    {matching.length === 0 ? <Text testID="crew-no-match" style={{ ...uiFont.bodySm, textAlign: 'center', paddingVertical: 24, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.crew.noMatch')}</Text> : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                        {shown.map((member) => (
                            <CrewCard
                                key={member.key}
                                member={member}
                                half={width >= TWO_COLUMNS_FROM}
                                now={now}
                                canTagMission={isWeb}
                                onOpenSession={onOpenSession}
                                onDetails={() => (member.source === 'mission' ? onOpenMission(member.id) : member.source === 'routine' ? onOpenRoutines() : onOpenSpecialists())}
                                onTag={(persona) => (member.source === 'mission' ? onTagMission(member.id, persona) : onTagRoutine(member.id, persona))}
                                onDispatched={(run) => onOpenSpecialists(run.id)}
                            />
                        ))}
                    </View>
                    {hidden > 0 ? <View style={{ alignItems: 'center' }}><MissionButton testID="crew-show-done" icon="chevron-down" label={t('lmc.crew.showDone', { count: hidden })} onPress={() => setAllDone(true)} /></View> : null}
                </>
            )}
        </ScrollView>
    );
}
