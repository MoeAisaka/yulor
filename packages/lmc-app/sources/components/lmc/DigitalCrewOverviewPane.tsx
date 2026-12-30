/** The hub's landing page: every mission, routine and specialist in one dense list, live ones first. */
import * as React from 'react';
import { Platform, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import type { AutopilotMission } from 'lmc-wire';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { lmcColors, touchTarget, uiFont, uiRadius, uiStableGutter, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { revealInStrip } from '@/hooks/usePaneMotion';
import { useSpecialistsStore, type SpecialistRun } from '@/sync/apiSpecialists';
import type { ScheduledRoutine } from '@/sync/settings';
import { t } from '@/text';
import { staffNumber } from '@/utils/lmc/cyberBadge';
import { playListSwap } from '@/utils/lmc/sessionListMotion';
import { CrewPresetChips, CrewTagEditor } from './CyberEmployeeTagPicker';
import { crewDetailLine, crewGlyph, crewScheduleText, crewSourceLabel, crewStatusView } from './crewText';
import { CREW_FILTERS, buildDigitalCrewRoster, crewFilterPill, matchesCrewFilter, matchesCrewQuery, partitionCrew, type CrewFilter, type CrewFilterPill, type CrewMember, type CrewPersona, type CrewPresetId, type CrewSummary } from './digitalCrew';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { CyberEmployeeAvatarWithBadge, openCyberEmployeeBadge } from './specialists/CyberEmployeeBadgeCard';
import { badgeOfSpecialist, type BadgeTone } from './specialists/cyberBadgeModel';
import { openSpecialistDispatch } from './specialists/SpecialistDispatchDialog';
import { activeTriggers, specialistAccessScope } from './specialists/specialistsModel';

/** From here the readout, the filters and the search share one line. */
const ONE_LINE_BAR_FROM = 1000;
const SEARCH_WIDTH = 232;
/** Search, side padding, the divider and the three gaps around it. */
const BAR_FIXED_WIDTH = SEARCH_WIDTH + 32 + 1 + 36;
const NARROW_BELOW = 760;
const isWeb = Platform.OS === 'web';

const filterLabel = (filter: CrewFilterPill) => (filter === 'all' ? t('lmc.specialists.filterAll') : filter === 'active' ? t('lmc.crew.statusOnCall') : crewSourceLabel(filter));

function RowAction({ testID, icon, label, disabled, expanded, onPress }: { testID: string; icon: keyof typeof Ionicons.glyphMap; label: string; disabled?: boolean; expanded?: boolean; onPress: () => void }) {
    const { theme } = useUnistyles();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled, expanded }}
            aria-expanded={expanded}
            tooltip={label}
            disabled={disabled}
            onPress={onPress}
            {...touchTarget(30, 2)}
            style={{ width: 30, height: 30, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.4 : 1, backgroundColor: expanded ? lmcColors(theme).subtle : 'transparent' }}
        >
            <Ionicons name={icon} size={16} color={theme.colors.textSecondary} />
        </Pressable>
    );
}

const CrewRow = React.memo(function CrewRow({ member, first, narrow, now, canTagMission, onOpenSession, onDetails, onTag, onDispatched }: {
    member: CrewMember;
    first: boolean;
    narrow: boolean;
    now: number;
    canTagMission: boolean;
    onOpenSession: (sessionId: string) => void;
    onDetails: (member: CrewMember) => void;
    onTag: (member: CrewMember, persona: CrewPersona) => Promise<boolean>;
    onDispatched: (run: SpecialistRun) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [editing, setEditing] = React.useState(false);
    const editorRef = React.useRef<View>(null);
    // Opened on the last row, the form would start below the fold.
    React.useEffect(() => {
        if (editing && isWeb) (editorRef.current as unknown as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' });
    }, [editing]);
    const status = crewStatusView(member);
    const tone = uiTones(theme)[status.tone];
    const lit = member.onDuty || member.status === 'attention' || member.status === 'working';
    const canTag = member.source === 'routine' || (member.source === 'mission' && canTagMission);
    const line = crewDetailLine(member, now);
    const source = crewSourceLabel(member.source);
    const specialistBadge = React.useMemo(() => {
        if (member.source !== 'specialist') return null;
        const { specialist } = member;
        const { stats } = specialist;
        const waiting = stats.pendingApprovals > 0;
        const working = stats.activeRuns > stats.pendingApprovals;
        const badgeState: { tone: BadgeTone; label: string } = !specialist.enabled
            ? { tone: 'idle', label: t('lmc.specialists.paused') }
            : waiting
                ? { tone: 'attention', label: t('lmc.specialists.waitingCount', { count: stats.pendingApprovals }) }
                : working
                    ? { tone: 'active', label: t('lmc.specialists.workingCount', { count: stats.activeRuns }) }
                    : { tone: 'scheduled', label: t('lmc.specialists.standby') };
        const triggers = activeTriggers(specialist);
        const canOrder = specialist.triggers.manualEnabled && specialist.canDispatch;
        return {
            tone: badgeState.tone,
            open: () => openCyberEmployeeBadge(
                badgeOfSpecialist(specialist, badgeState, triggers),
                canOrder ? { label: t('lmc.specialists.dispatch'), icon: 'paper-plane-outline', onPress: () => openSpecialistDispatch(specialist, onDispatched) } : null,
            ),
        };
    }, [member, onDispatched]);
    const state = (
        <View testID={`crew-state-${member.key}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone.fg, opacity: status.tone === 'neutral' ? 0.6 : 1 }} />
            <Text numberOfLines={1} style={{ ...uiFont.caption, color: status.tone === 'neutral' ? theme.colors.textSecondary : tone.fg, ...Typography.default() }}>{status.label}</Text>
        </View>
    );
    return (
        <View testID={`crew-card-${member.key}`} style={first ? undefined : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.divider }}>
            <View {...(isWeb ? { dataSet: { yulorActionHost: 'true' } } : {})} style={{ minHeight: 60 }}>
                {/* The row is one button under its text; the small actions sit beside it, never inside it. */}
                <Pressable
                    testID={`crew-details-${member.key}`}
                    accessibilityRole="button"
                    accessibilityLabel={[member.name, member.role, source, status.label, line].filter(Boolean).join(', ')}
                    dataSet={{ yulorHover: 'inset' }}
                    onPress={() => onDetails(member)}
                    style={StyleSheet.absoluteFill}
                />
                <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', gap: narrow ? 10 : 12, minHeight: 60, paddingVertical: specialistBadge ? 9 : 8, paddingLeft: narrow ? 12 : 14, paddingRight: narrow ? 6 : 12 }}>
                    {member.source === 'specialist' && specialistBadge ? (
                        <CyberEmployeeAvatarWithBadge
                            testID={`crew-badge-${member.key}`}
                            id={member.specialist.id}
                            name={member.specialist.name}
                            avatarUrl={member.specialist.avatarUrl}
                            tone={specialistBadge.tone}
                            size={narrow ? 36 : 42}
                            muted={!member.specialist.enabled}
                            showMiniBadge
                            onOpen={specialistBadge.open}
                        />
                    ) : (
                        <View pointerEvents="none" style={{ width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center', flexShrink: 0, backgroundColor: lit ? colors.brandSoft : colors.subtle }}>
                            <Ionicons name={crewGlyph(member)} size={16} color={lit ? colors.brandInk : theme.colors.textSecondary} />
                        </View>
                    )}
                    <View pointerEvents="box-none" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text pointerEvents="none" numberOfLines={1} style={{ ...uiFont.body, flexShrink: 1, color: lit ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{member.name}</Text>
                            {member.source === 'specialist' && specialistBadge && !narrow ? (
                                <Pressable
                                    testID={`crew-badge-id-${member.key}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={t('lmc.staffBadge.open', { name: member.name })}
                                    tooltip={t('lmc.staffBadge.title')}
                                    onPress={specialistBadge.open}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 3,
                                        flexShrink: 0,
                                        paddingHorizontal: 6,
                                        paddingVertical: 1.5,
                                        borderRadius: uiRadius.pill,
                                        borderWidth: 1,
                                        borderColor: colors.border,
                                        backgroundColor: colors.subtle,
                                        opacity: pressed ? 0.72 : 1,
                                    })}
                                >
                                    <Ionicons name="id-card-outline" size={11} color={colors.brandInk} />
                                    <Text style={{ fontSize: 10, lineHeight: 14, color: theme.colors.textSecondary, ...Typography.mono('semiBold') }}>{`NO.${staffNumber(member.specialist.id, member.specialist.badgeNumber)}`}</Text>
                                </Pressable>
                            ) : null}
                            {member.source === 'specialist' && specialistAccessScope(member.specialist) === 'exclusive' ? (
                                <View
                                    testID={`crew-scope-${member.key}`}
                                    pointerEvents="none"
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 0, paddingHorizontal: 6, paddingVertical: 1, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: uiTones(theme).warning.border, backgroundColor: uiTones(theme).warning.bg }}
                                >
                                    <Ionicons name="lock-closed-outline" size={10} color={uiTones(theme).warning.fg} />
                                    <Text numberOfLines={1} style={{ ...uiFont.micro, color: uiTones(theme).warning.fg, ...Typography.default('semiBold') }}>{t('lmc.specialists.scopeExclusiveShort')}</Text>
                                </View>
                            ) : null}
                            {member.role ? (
                                <View pointerEvents="none" style={{ flexShrink: 0, maxWidth: narrow ? 96 : 160, paddingHorizontal: 7, paddingVertical: 1, borderRadius: uiRadius.pill, backgroundColor: lit ? colors.brandSoft : colors.subtle }}>
                                    <Text numberOfLines={1} style={{ ...uiFont.micro, color: lit ? colors.brandInk : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{member.role}</Text>
                                </View>
                            ) : null}
                            {narrow ? null : <Text pointerEvents="none" numberOfLines={1} style={{ ...uiFont.micro, flexShrink: 0, color: theme.colors.textSecondary, ...Typography.default() }}>{source}</Text>}
                        </View>
                        <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            {narrow ? state : null}
                            <Text numberOfLines={1} style={{ ...uiFont.caption, flex: 1, minWidth: 0, color: theme.colors.textSecondary, ...Typography.default() }}>{line}</Text>
                        </View>
                    </View>
                    <View {...(isWeb ? { dataSet: { yulorActionReveal: 'true' } } : {})} style={{ flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                        {member.source === 'specialist' && member.specialist.triggers.manualEnabled ? <RowAction testID={`crew-dispatch-${member.key}`} icon="paper-plane-outline" label={`${t('lmc.specialists.dispatch')}: ${member.name}`} disabled={!member.specialist.canDispatch} onPress={() => openSpecialistDispatch(member.specialist, onDispatched)} /> : null}
                        {member.sessionId ? <RowAction testID={`crew-open-${member.key}`} icon="chatbubble-outline" label={`${t('lmc.specialists.openSession')}: ${member.name}`} onPress={() => onOpenSession(member.sessionId!)} /> : null}
                        {canTag ? <RowAction testID={`crew-tag-${member.key}`} icon="id-card-outline" label={`${t(member.tagged ? 'lmc.crew.editTag' : 'lmc.crew.tag')}: ${member.name}`} expanded={editing} onPress={() => setEditing((open) => !open)} /> : null}
                    </View>
                    {narrow ? null : (
                        <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, minWidth: 82, flexShrink: 0 }}>
                            {state}
                            <Ionicons name="chevron-forward" size={14} color={colors.tertiary} />
                        </View>
                    )}
                </View>
            </View>
            {editing ? (
                <View ref={editorRef} {...(isWeb ? { dataSet: { yulorTabPanel: 'true' } } : {})} style={{ paddingHorizontal: narrow ? 12 : 14, paddingBottom: 14 }}>
                    <CrewTagEditor item={member.source === 'mission' ? member.mission : member.source === 'routine' ? member.routine : {}} onSave={(persona) => onTag(member, persona)} onClose={() => setEditing(false)} testID={`crew-editor-${member.key}`} />
                </View>
            ) : null}
        </View>
    );
});

/** What is going on, in one quiet line. Only something that waits for the person gets a colour. */
function Readout({ summary }: { summary: CrewSummary }) {
    const { theme } = useUnistyles();
    const ink = { ...uiFont.caption, color: theme.colors.textSecondary, fontVariant: ['tabular-nums' as const], ...Typography.default() };
    return (
        <Text testID="crew-readout" numberOfLines={1} style={{ ...ink, flexShrink: 0 }}>
            {t('lmc.crew.onDuty', { count: summary.activeCount })}{' · '}{t('lmc.crew.runningCount', { count: summary.workingCount })}
            {summary.attentionCount > 0 ? <>{' · '}<Text testID="crew-readout-attention" style={{ ...ink, color: uiTones(theme).warning.fg, ...Typography.default('semiBold') }}>{t('lmc.crew.waitingCount', { count: summary.attentionCount })}</Text></> : null}
        </Text>
    );
}

export function DigitalCrewOverviewPane({ missions, routines, lockedSessionIds, initialFilter, onOpenSession, onOpenMission, onOpenRoutine, onOpenSpecialists, onNewRoutine, onTagRoutine, onTagMission }: {
    missions: readonly AutopilotMission[];
    routines: readonly ScheduledRoutine[];
    lockedSessionIds: readonly string[];
    initialFilter?: CrewFilter;
    onOpenSession: (sessionId: string) => void;
    onOpenMission: (missionId: string) => void;
    onOpenRoutine: (routineId: string) => void;
    onOpenSpecialists: (runId?: string) => void;
    onNewRoutine: (preset: CrewPresetId) => void;
    onTagRoutine: (routineId: string, persona: CrewPersona) => Promise<boolean>;
    onTagMission: (missionId: string, persona: CrewPersona) => Promise<boolean>;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width } = useLayoutWindowDimensions();
    const narrow = width < NARROW_BELOW;
    // Longer languages need more room than the breakpoint allows, so the bar also goes by what its two texts measure.
    const [barWidth, setBarWidth] = React.useState(0);
    const [readoutWidth, setReadoutWidth] = React.useState(0);
    const [pillsWidth, setPillsWidth] = React.useState(0);
    const oneLine = width >= ONE_LINE_BAR_FROM && (barWidth === 0 || readoutWidth + pillsWidth + BAR_FIXED_WIDTH <= barWidth);
    const { specialists } = useSpecialistsStore();
    const { members, summary } = React.useMemo(() => buildDigitalCrewRoster({ missions, routines, specialists, lockedSessionIds }), [missions, routines, specialists, lockedSessionIds]);
    const [filter, setFilter] = React.useState<CrewFilterPill>(() => crewFilterPill(initialFilter));
    const [query, setQuery] = React.useState('');
    /** Null until the person opens or closes it. */
    const [idleOpen, setIdleOpen] = React.useState<boolean | null>(null);
    const thumb = useSlidingThumb(filter, CREW_FILTERS.map(filterLabel).join('|'));
    const strip = React.useRef<ScrollView>(null);
    const rowsRef = React.useRef<View>(null);
    const lastFilter = React.useRef(filter);
    React.useLayoutEffect(() => {
        if (lastFilter.current === filter) return;
        lastFilter.current = filter;
        revealInStrip(strip.current, `crew-filter-${filter}`);
        // Replayed in place: a remount would close a role form that is being filled in.
        if (isWeb) playListSwap(rowsRef.current as unknown as HTMLElement | null);
    }, [filter]);
    const now = Date.now();
    const searching = query.trim().length > 0;
    const matching = members.filter((member) => matchesCrewFilter(member, filter) && matchesCrewQuery(member, query, `${crewSourceLabel(member.source)}\n${crewScheduleText(member, now)}`));
    const { attention, active, idle } = partitionCrew(matching);
    const showIdle = searching || (idleOpen ?? attention.length + active.length === 0);

    const onDetails = (member: CrewMember) => (member.source === 'mission' ? onOpenMission(member.id) : member.source === 'routine' ? onOpenRoutine(member.id) : onOpenSpecialists());
    const onTag = (member: CrewMember, persona: CrewPersona) => (member.source === 'mission' ? onTagMission(member.id, persona) : onTagRoutine(member.id, persona));
    const list = (rows: CrewMember[]) => (
        <View style={{ borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, overflow: 'hidden' }}>
            {rows.map((member, index) => (
                <CrewRow key={member.key} member={member} first={index === 0} narrow={narrow} now={now} canTagMission={isWeb} onOpenSession={onOpenSession} onDetails={onDetails} onTag={onTag} onDispatched={(run) => onOpenSpecialists(run.id)} />
            ))}
        </View>
    );
    const heading = (label: string, total: number, ink: string) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28, paddingHorizontal: 4 }}>
            <Text accessibilityRole="header" style={{ ...uiFont.caption, color: ink, ...Typography.default('semiBold') }}>{label}</Text>
            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() }}>{total}</Text>
        </View>
    );

    if (members.length === 0) {
        return (
            <ScrollView testID="crew-pane" style={[{ flex: 1 }, isWeb && uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16 }}>
                <View testID="crew-empty" style={{ alignItems: 'center', gap: 12, paddingVertical: 48, paddingHorizontal: 12 }}>
                    <View style={{ width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandSoft }}><Ionicons name="pulse-outline" size={22} color={colors.brandInk} /></View>
                    <Text style={{ ...uiFont.title, textAlign: 'center', color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.crew.empty')}</Text>
                    <Text style={{ ...uiFont.bodySm, textAlign: 'center', maxWidth: 420, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.crew.emptyHint')}</Text>
                    <View style={{ maxWidth: 420 }}><CrewPresetChips testIDPrefix="crew-recruit" onPick={(preset) => onNewRoutine(preset.id)} /></View>
                </View>
            </ScrollView>
        );
    }

    const pills = (
        <View accessibilityRole="radiogroup" onLayout={(event) => setPillsWidth(Math.ceil(event.nativeEvent.layout.width))} style={{ position: 'relative', flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            <SlidingThumb testID="crew-filter-thumb" state={thumb} style={{ top: 0, height: 28, borderRadius: uiRadius.pill, backgroundColor: colors.rowSelected }} />
            {CREW_FILTERS.map((key) => {
                const chosen = filter === key;
                const label = filterLabel(key);
                return (
                    <Pressable key={key} {...thumb.segmentProps(key)} testID={`crew-filter-${key}`} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: chosen }} aria-checked={chosen} onPress={() => setFilter(key)} {...touchTarget(28, 2)} style={{ height: 28, paddingHorizontal: 10, borderRadius: uiRadius.pill, justifyContent: 'center', backgroundColor: chosen && !thumb.box ? colors.rowSelected : 'transparent' }}>
                        <Text numberOfLines={1} style={{ ...uiFont.caption, color: chosen ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
    const readout = <View onLayout={(event) => setReadoutWidth(Math.ceil(event.nativeEvent.layout.width))} style={{ flexShrink: 0 }}><Readout summary={summary} /></View>;
    const search = (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: narrow ? 36 : 32, paddingLeft: 10, paddingRight: 4, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, ...(oneLine ? { width: SEARCH_WIDTH } : narrow ? { width: '100%' } : { flexGrow: 1, flexShrink: 1, maxWidth: 280 }) }}>
            <Ionicons name="search-outline" size={14} color={theme.colors.textSecondary} />
            <TextInput
                testID="crew-search"
                accessibilityLabel={t('lmc.crew.search')}
                placeholder={t('lmc.crew.search')}
                placeholderTextColor={theme.colors.textSecondary}
                value={query}
                onChangeText={setQuery}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
                // 16px keeps iOS Safari from zooming the dialog on focus.
                style={{ flex: 1, minWidth: 0, height: '100%', fontSize: narrow ? 16 : 13, color: theme.colors.text, ...Typography.default(), ...(isWeb ? ({ outlineStyle: 'none' } as object) : {}) }}
            />
            {query ? (
                <Pressable testID="crew-search-clear" accessibilityRole="button" accessibilityLabel={t('lmc.crew.clear')} onPress={() => setQuery('')} {...touchTarget(24)} style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="close-circle" size={15} color={theme.colors.textSecondary} />
                </Pressable>
            ) : null}
        </View>
    );

    return (
        <View testID="crew-pane" style={{ flex: 1, minHeight: 0 }}>
            <View testID="crew-bar" onLayout={(event) => setBarWidth(Math.floor(event.nativeEvent.layout.width))} style={{ paddingHorizontal: narrow ? 12 : 16, paddingTop: 12, paddingBottom: 6, gap: 8 }}>
                {oneLine ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                        {readout}
                        <View style={{ width: 1, height: 14, backgroundColor: theme.colors.divider }} />
                        <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1, minWidth: 0 }}>{pills}</ScrollView>
                        {search}
                    </View>
                ) : (
                    <>
                        {narrow ? search : <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>{readout}{search}</View>}
                        <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ alignItems: 'center', gap: 10 }}>
                            {narrow ? <View style={{ paddingLeft: 4 }}><Readout summary={summary} /></View> : null}
                            {pills}
                        </ScrollView>
                    </>
                )}
            </View>
            <ScrollView testID="crew-list" style={[{ flex: 1 }, isWeb && uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: narrow ? 12 : 16, paddingTop: 4, paddingBottom: 20 }}>
                <View ref={rowsRef} style={{ gap: 12 }}>
                {matching.length === 0 ? <Text testID="crew-no-match" style={{ ...uiFont.bodySm, textAlign: 'center', paddingVertical: 40, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.crew.noMatch')}</Text> : null}
                {attention.length > 0 ? <View testID="crew-section-attention" style={{ gap: 4 }}>{heading(t('lmc.crew.statusAttention'), attention.length, uiTones(theme).warning.fg)}{list(attention)}</View> : null}
                {active.length > 0 ? <View testID="crew-section-active" style={{ gap: 4 }}>{heading(t('lmc.crew.sectionActive'), active.length, theme.colors.text)}{list(active)}</View> : null}
                {idle.length > 0 ? (
                    <View testID="crew-section-idle">
                        {searching ? heading(t('lmc.crew.sectionIdle'), idle.length, theme.colors.textSecondary) : (
                            <Pressable testID="crew-idle-toggle" accessibilityRole="button" accessibilityLabel={`${t('lmc.crew.sectionIdle')} (${idle.length})`} accessibilityState={{ expanded: showIdle }} aria-expanded={showIdle} onPress={() => setIdleOpen(!showIdle)} {...touchTarget(32, 8)} style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, height: 32, paddingLeft: 4, paddingRight: 10, borderRadius: uiRadius.control }}>
                                <SmoothChevron expanded={showIdle} size={14} color={theme.colors.textSecondary} />
                                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{t('lmc.crew.sectionIdle')}</Text>
                                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() }}>{idle.length}</Text>
                            </Pressable>
                        )}
                        <SmoothCollapsible expanded={showIdle} unmountWhenCollapsed><View style={{ paddingTop: 4 }}>{list(idle)}</View></SmoothCollapsible>
                    </View>
                ) : null}
                </View>
            </ScrollView>
        </View>
    );
}
