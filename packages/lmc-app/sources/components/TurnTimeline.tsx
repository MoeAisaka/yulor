import { Text } from '@/components/StyledText';
import * as React from 'react';
import { View } from 'react-native';
import { EdgePressable } from '@/components/EdgePressable';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { YulorIcon, type YulorIconName } from './lmc/YulorIcon';
import { useRouter } from 'expo-router';
import { Typography } from '@/constants/Typography';
import { buildTurnTimeline, selectTimelineItems, type TimelineStep, type TimelineStatus } from '@/utils/turnTimeline';
import { getTimelineToolLabel, getToolSummaryCategory, type ToolSummaryCategory } from '@/utils/toolDisplay';
import { formatWorkDuration, type AgentWorkGroupItem } from '@/hooks/useGroupedMessages';
import type { Metadata } from '@/sync/storageTypes';
import { openToolDetail } from './lmc/toolOverlayStore';
import { SessionStatusRing } from './lmc/SessionStatusRing';
import { LiveStepChecklistBar } from './lmc/LiveStepChecklistBar';
import { SmoothCollapsible } from './lmc/SmoothCollapsible';
import { MessageView } from './MessageView';
import { extractTurnStepChecklist } from '@/utils/liveSteps';
import { useElapsedTime } from '@/hooks/useElapsedTime';
import { uiFont } from './ui/tokens';
import { t } from '@/text';
import { PROCESS_CONTENT_INSET, PROCESS_ROW_INSET, PROCESS_SURFACE_FRAME } from './processSurface';

export function timelineStatusLabel(status: TimelineStatus): string {
    return t(`toolGroup.timeline.${status}`);
}

export const TurnTimeline = React.memo(function TurnTimeline({ group, metadata, sessionId, expanded, header, onCollapse, quiet }: {
    group: AgentWorkGroupItem; metadata: Metadata | null; sessionId: string; expanded: boolean; header: React.ReactNode; onCollapse?: () => void;
    /** A finished, folded, clean turn drops its card and reads as one line. */
    quiet?: boolean;
}) {
    const [showEarlier, setShowEarlier] = React.useState(false);
    const [selected, setSelected] = React.useState<string | null>(null);
    const active = group.completedAt === null;
    // A snapshot is enough to order and group the steps. Live durations belong to
    // `StepElapsed`; ticking here would rebuild and re-render the whole timeline.
    const items = React.useMemo(() => {
        // Device clocks drift: the snapshot must not predate a step that already started,
        // or two running steps would not read as parallel.
        const snapshot = group.completedAt ?? group.messages.reduce(
            (latest, message) => Math.max(latest, message.kind === 'tool-call' ? (message.tool.startedAt ?? 0) + 1 : 0),
            Date.now(),
        );
        return buildTurnTimeline(group.messages, group.startedAt, active, snapshot);
    }, [group, active]);
    const expandedSelection = selectTimelineItems(items, true, active, showEarlier);
    const turnChecklist = React.useMemo(() => extractTurnStepChecklist(group.messages), [group.messages]);
    const router = useRouter();
    const open = React.useCallback((id: string) => {
        setSelected(id);
        if (!openToolDetail(id)) router.push(`/session/${sessionId}/message/${id}`);
    }, [router, sessionId]);
    const renderStep = (step: TimelineStep) => (
        <TimelineRow key={step.id} step={step}
            selected={selected === step.id} onOpen={open} metadata={metadata} sessionId={sessionId} />
    );
    // Progress prose stays outside process surfaces and never disappears on fold.
    // Completed steps glide smoothly open/shut inside SmoothCollapsible while the
    // header and any active/error/waiting steps remain stably anchored.
    const sections: React.ReactNode[] = [];
    let hasHeader = true;
    let alwaysVisibleRows: React.ReactNode[] = [];
    let foldableRows: React.ReactNode[] = [];
    let sectionKey = 'header';
    let earlierInserted = expandedSelection.hiddenCount <= 0;
    const pushEarlierRow = () => {
        if (earlierInserted) return;
        earlierInserted = true;
        foldableRows.push(
            <EdgePressable key="earlier" testID="timeline-earlier" accessibilityRole="button" onPress={() => setShowEarlier(true)} style={styles.earlier}>
                <Text style={styles.earlierText}>{t('toolGroup.timeline.earlier', { count: expandedSelection.hiddenCount })}</Text>
            </EdgePressable>,
        );
    };
    const foldableCount = expandedSelection.items.reduce((sum, item) => (
        item.type === 'step' ? sum + (item.status === 'completed' ? 1 : 0)
            : item.type === 'parallel' ? sum + (item.steps.every((s) => s.status === 'completed') ? item.steps.length : 0)
                : sum
    ), 0);
    const collapseFooter = !active && expanded && onCollapse && foldableCount >= 6 ? (
        <Pressable
            key="collapse-footer"
            testID="timeline-collapse-footer"
            accessibilityRole="button"
            onPress={onCollapse}
            style={({ pressed }) => [styles.earlier, styles.collapseFooter, pressed && styles.highlight]}
        >
            <Text style={styles.earlierText}>
                {t('lmc.list.collapse')}
            </Text>
        </Pressable>
    ) : null;
    let lastProcessSectionIndex = -1;
    let lastFoldableSectionIndex = -1;
    const flush = () => {
        if (!hasHeader && alwaysVisibleRows.length === 0 && foldableRows.length === 0) {
            return;
        }
        const onlyFoldable = !hasHeader && alwaysVisibleRows.length === 0;
        const hadFoldable = foldableRows.length > 0;
        if (onlyFoldable) {
            sections.push(
                <SmoothCollapsible key={sectionKey} expanded={expanded} unmountWhenCollapsed>
                    <View style={[styles.process, styles.rowsAbove, styles.rowsBelow]} testID="timeline-process">
                        {foldableRows}
                    </View>
                </SmoothCollapsible>,
            );
        } else {
            sections.push(
                <View key={sectionKey} style={[styles.process, quiet && styles.quietProcess, !hasHeader && styles.rowsAbove, alwaysVisibleRows.length > 0 && !(hadFoldable && expanded) && styles.rowsBelow]} testID="timeline-process">
                    {hasHeader ? header : null}
                    {alwaysVisibleRows}
                    {foldableRows.length > 0 && (
                        <SmoothCollapsible expanded={expanded} unmountWhenCollapsed contentStyle={[styles.foldableContent, styles.rowsBelow]}>
                            {foldableRows}
                        </SmoothCollapsible>
                    )}
                </View>,
            );
        }
        lastProcessSectionIndex = sections.length - 1;
        if (hadFoldable) lastFoldableSectionIndex = lastProcessSectionIndex;
        hasHeader = false;
        alwaysVisibleRows = [];
        foldableRows = [];
    };
    for (let idx = 0; idx < expandedSelection.items.length; idx++) {
        const item = expandedSelection.items[idx];
        if (!earlierInserted && idx === expandedSelection.earlierInsertIndex) {
            pushEarlierRow();
        }
        if (item.type === 'message') {
            // Leading progress prose before any process step stays chronologically
            // above the first process card instead of pushing an empty header card above it.
            if (alwaysVisibleRows.length > 0 || foldableRows.length > 0) {
                flush();
            }
            sections.push(
                <MessageView key={item.id} message={item.message} metadata={metadata} sessionId={sessionId} withinChatColumn />
            );
            continue;
        }
        if (!hasHeader && alwaysVisibleRows.length === 0 && foldableRows.length === 0) {
            sectionKey = item.id;
        }
        if (item.type === 'step') {
            const node = renderStep(item);
            if (item.status === 'completed') foldableRows.push(node);
            else alwaysVisibleRows.push(node);
        } else {
            const nonCompletedSteps = item.steps.filter((s) => s.status !== 'completed');
            const node = (
                <View key={item.id} style={styles.parallel} testID="timeline-parallel">
                    <Text style={styles.parallelTitle}>{t('toolGroup.timeline.parallel', { count: item.steps.length })}</Text>
                    {item.steps.map(renderStep)}
                </View>
            );
            if (nonCompletedSteps.length === 0) foldableRows.push(node);
            else alwaysVisibleRows.push(node);
        }
    }
    pushEarlierRow();
    flush();
    if (collapseFooter && lastFoldableSectionIndex >= 0) {
        sections.splice(lastFoldableSectionIndex + 1, 0, collapseFooter);
    }
    if (turnChecklist) {
        // Place the checklist at the bottom of this turn's execution chain, directly
        // above the formal final response text (both while streaming and once completed).
        const insertAt = group.completedAt !== null
            ? sections.length
            : (lastProcessSectionIndex >= 0 ? Math.min(sections.length, lastProcessSectionIndex + 1) : sections.length);
        sections.splice(insertAt, 0, <LiveStepChecklistBar key={`checklist-${turnChecklist.sourceId}`} checklist={turnChecklist} active={active} superseded={Boolean(group.superseded)} />);
    }
    return <View testID="turn-timeline">{sections}</View>;

});

const typeIcons: Record<ToolSummaryCategory, YulorIconName> = {
    read: 'file-text', search: 'search', edit: 'pencil',
    terminal: 'terminal', web: 'globe', task: 'layers', other: 'wrench',
};

/** The only part of the timeline that runs on the clock. */
const StepElapsed = React.memo(function StepElapsed({ since }: { since: number }) {
    return <Text style={styles.elapsed} testID="timeline-step-elapsed">{formatWorkDuration(useElapsedTime(since) * 1000)}</Text>;
});

type TimelineRowProps = {
    step: TimelineStep; selected: boolean; onOpen: (id: string) => void;
    metadata: Metadata | null; sessionId: string;
};

/** Steps are rebuilt with every message; only what a row actually draws counts as a change. */
export function sameTimelineRow(prev: TimelineRowProps, next: TimelineRowProps): boolean {
    return prev.step.id === next.step.id
        && prev.step.message === next.step.message
        && prev.step.status === next.step.status
        && prev.step.startedAt === next.step.startedAt
        && prev.step.endedAt === next.step.endedAt
        && prev.selected === next.selected
        && prev.onOpen === next.onOpen
        && prev.metadata === next.metadata
        && prev.sessionId === next.sessionId;
}

const TimelineRow = React.memo(function TimelineRow({ step, selected, onOpen, metadata, sessionId }: TimelineRowProps) {
    const { theme } = useUnistyles();
    const { tool } = step.message;
    const running = step.status === 'running';
    const needsExplanation = step.status !== 'completed' && !running;
    const title = getTimelineToolLabel(tool);
    // A running or waiting step's snapshot goes stale at once, so only finished steps announce a duration.
    const duration = running || step.status === 'waiting' ? null
        : step.durationMs === null ? t('toolGroup.timeline.unrecorded') : formatWorkDuration(step.durationMs);
    const color = step.status === 'error' ? theme.colors.textDestructive
        : running || step.status === 'waiting' ? theme.colors.textLink : theme.colors.textSecondary;
    const typeIcon = typeIcons[tool.name === 'WebSearch' ? 'web' : getToolSummaryCategory(tool.name)];
    const icon: YulorIconName = step.status === 'completed' ? 'check' : step.status === 'error' ? 'x-circle'
        : step.status === 'waiting' ? 'clock' : step.status === 'stopped' ? 'square' : 'help-circle';
    return (
        <View>
            <EdgePressable onPress={() => onOpen(step.id)} accessibilityRole="button"
                accessibilityLabel={[title, timelineStatusLabel(step.status), duration].filter(Boolean).join(', ')}
                style={[styles.row, selected && styles.highlight]}
                testID={`timeline-step-${step.id}`}>
                <View style={[styles.status, step.status === 'completed' && styles.subdued]} testID={`timeline-status-${step.id}`}>
                    {running ? <SessionStatusRing tone="working" size={12} />
                        : <YulorIcon name={icon} size={13.5} color={color} strokeWidth={1.85} />}
                </View>
                <View testID={`timeline-type-${step.id}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.typeIcon}>
                    <YulorIcon name={typeIcon} size={14.5} color={theme.colors.textSecondary} strokeWidth={1.75} />
                </View>
                <View style={styles.body}>
                    <Text style={styles.title} numberOfLines={1}>{title}</Text>
                    {needsExplanation && <Text style={[styles.subtitle, { color }]} numberOfLines={2}>
                        {timelineStatusLabel(step.status)}
                    </Text>}
                </View>
                {running && step.startedAt !== null && <StepElapsed since={step.startedAt} />}
                <View style={styles.subdued}>
                    <YulorIcon name="chevron-right" size={14} color={theme.colors.textSecondary} strokeWidth={1.75} />
                </View>
            </EdgePressable>
            {step.status === 'waiting' && (
                <View style={styles.waiting}>
                    <MessageView message={step.message} metadata={metadata} sessionId={sessionId} />
                </View>
            )}
        </View>
    );
}, sameTimelineRow);

const styles = StyleSheet.create(theme => ({
    // No padding of its own: the header and the rows run to its edges, and it clips them to its corners.
    process: { ...PROCESS_SURFACE_FRAME, paddingHorizontal: 0, overflow: 'hidden', gap: 4, backgroundColor: theme.colors.processSurface },
    quietProcess: { backgroundColor: 'transparent' },
    rowsAbove: { paddingTop: 10 },
    rowsBelow: { paddingBottom: 10 },
    waiting: { paddingHorizontal: PROCESS_SURFACE_FRAME.paddingHorizontal },
    foldableContent: { gap: 4 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 34, paddingHorizontal: PROCESS_CONTENT_INSET },
    highlight: { backgroundColor: theme.colors.surfacePressed },
    subdued: { opacity: 0.45 },
    status: { width: 14, flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
    typeIcon: { width: 14, height: 22, alignItems: 'center', justifyContent: 'center' },
    body: { flex: 1, minWidth: 0, gap: 2, paddingVertical: 5 },
    title: { fontSize: 14, lineHeight: 22, color: theme.colors.textSecondary, ...Typography.default() },
    subtitle: { fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() },
    elapsed: { ...uiFont.micro, flexShrink: 0, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() },
    parallel: {
        // The process card is the only surface; a hairline above and below is enough to hold a group.
        marginVertical: 4, paddingVertical: 8, gap: 4,
        borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.processGroupBorder,
    },
    parallelTitle: { paddingHorizontal: PROCESS_CONTENT_INSET, fontSize: 12, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
    earlier: { minHeight: 28, justifyContent: 'center', marginBottom: 4, paddingHorizontal: PROCESS_CONTENT_INSET },
    collapseFooter: { marginHorizontal: PROCESS_SURFACE_FRAME.marginHorizontal, marginTop: 2, alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: PROCESS_ROW_INSET },
    earlierText: { fontSize: 12, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
}));
