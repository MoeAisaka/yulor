import { Text } from '@/components/StyledText';
import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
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
import { LiveStepChecklistBar } from './lmc/LiveStepChecklistBar';
import { SmoothCollapsible } from './lmc/SmoothCollapsible';
import { MessageView } from './MessageView';
import { extractTurnStepChecklist } from '@/utils/liveSteps';
import { t } from '@/text';

export function timelineStatusLabel(status: TimelineStatus): string {
    return t(`toolGroup.timeline.${status}`);
}

export const TurnTimeline = React.memo(function TurnTimeline({ group, metadata, sessionId, now, expanded, header }: {
    group: AgentWorkGroupItem; metadata: Metadata | null; sessionId: string; now: number; expanded: boolean; header: React.ReactNode;
}) {
    const [showEarlier, setShowEarlier] = React.useState(false);
    const [selected, setSelected] = React.useState<string | null>(null);
    const active = group.completedAt === null;
    const items = React.useMemo(() => buildTurnTimeline(group.messages, group.startedAt, active, now), [group, active, now]);
    const expandedSelection = selectTimelineItems(items, true, active, showEarlier);
    const turnChecklist = React.useMemo(() => extractTurnStepChecklist(group.messages), [group.messages]);
    const router = useRouter();
    const open = React.useCallback((id: string) => {
        setSelected(id);
        if (!openToolDetail(id)) router.push(`/session/${sessionId}/message/${id}`);
    }, [router, sessionId]);
    const renderStep = (step: TimelineStep) => (
        <TimelineRow key={step.id} step={step}
            selected={selected === step.id} onPress={() => open(step.id)} metadata={metadata} sessionId={sessionId} />
    );
    // Progress prose stays outside process surfaces and never disappears on fold.
    // Completed steps glide smoothly open/shut inside SmoothCollapsible while the
    // header and any active/error/waiting steps remain stably anchored.
    const sections: React.ReactNode[] = [];
    let hasHeader = true;
    let alwaysVisibleRows: React.ReactNode[] = [];
    let foldableRows: React.ReactNode[] = [];
    let sectionKey = 'header';
    if (expandedSelection.hiddenCount > 0) {
        foldableRows.push(
            <Pressable key="earlier" accessibilityRole="button" onPress={() => setShowEarlier(true)} style={styles.earlier}>
                <Text style={styles.earlierText}>{t('toolGroup.timeline.earlier', { count: expandedSelection.hiddenCount })}</Text>
            </Pressable>,
        );
    }
    let lastProcessSectionIndex = -1;
    const flush = () => {
        if (!hasHeader && alwaysVisibleRows.length === 0 && foldableRows.length === 0) {
            return;
        }
        const onlyFoldable = !hasHeader && alwaysVisibleRows.length === 0;
        if (onlyFoldable) {
            sections.push(
                <SmoothCollapsible key={sectionKey} expanded={expanded} unmountWhenCollapsed>
                    <View style={styles.process} testID="timeline-process">
                        {foldableRows}
                    </View>
                </SmoothCollapsible>,
            );
        } else {
            sections.push(
                <View key={sectionKey} style={styles.process} testID="timeline-process">
                    {hasHeader ? header : null}
                    {alwaysVisibleRows}
                    {foldableRows.length > 0 && (
                        <SmoothCollapsible expanded={expanded} unmountWhenCollapsed contentStyle={styles.foldableContent}>
                            {foldableRows}
                        </SmoothCollapsible>
                    )}
                </View>,
            );
        }
        lastProcessSectionIndex = sections.length - 1;
        hasHeader = false;
        alwaysVisibleRows = [];
        foldableRows = [];
    };
    for (const item of expandedSelection.items) {
        if (item.type === 'message') {
            flush();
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
    flush();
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

function TimelineRow({ step, selected, onPress, metadata, sessionId }: {
    step: TimelineStep; selected: boolean; onPress: () => void;
    metadata: Metadata | null; sessionId: string;
}) {
    const { theme } = useUnistyles();
    const { tool } = step.message;
    const running = step.status === 'running';
    const needsExplanation = step.status !== 'completed' && !running;
    const title = getTimelineToolLabel(tool);
    const duration = step.durationMs === null ? t('toolGroup.timeline.unrecorded') : formatWorkDuration(step.durationMs);
    const color = step.status === 'error' ? theme.colors.textDestructive
        : running || step.status === 'waiting' ? theme.colors.textLink : theme.colors.textSecondary;
    const typeIcon = typeIcons[tool.name === 'WebSearch' ? 'web' : getToolSummaryCategory(tool.name)];
    const icon: YulorIconName = step.status === 'completed' ? 'check' : step.status === 'error' ? 'x-circle'
        : step.status === 'waiting' ? 'clock' : step.status === 'stopped' ? 'square' : 'help-circle';
    return (
        <View>
            <Pressable onPress={onPress} accessibilityRole="button"
                accessibilityLabel={`${title}, ${timelineStatusLabel(step.status)}, ${duration}`}
                style={({ pressed }) => [styles.row, (running || selected || pressed) && styles.highlight]}
                testID={`timeline-step-${step.id}`}>
                <View style={[styles.status, step.status === 'completed' && styles.subdued]} testID={`timeline-status-${step.id}`}>
                    {running ? <View style={styles.spinner}><ActivityIndicator size="small" color={color} style={styles.spinnerScale} /></View>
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
                <View style={styles.subdued}>
                    <YulorIcon name="chevron-right" size={14} color={theme.colors.textSecondary} strokeWidth={1.75} />
                </View>
            </Pressable>
            {step.status === 'waiting' && (
                <MessageView message={step.message} metadata={metadata} sessionId={sessionId} />
            )}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    process: { marginHorizontal: 16, marginVertical: 4, paddingHorizontal: 14, paddingVertical: 10, gap: 4, borderRadius: 10, backgroundColor: theme.colors.processSurface },
    foldableContent: { gap: 4 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 34, borderRadius: 6, paddingHorizontal: 8 },
    highlight: { backgroundColor: theme.colors.surfacePressed },
    subdued: { opacity: 0.45 },
    status: { width: 14, flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
    typeIcon: { width: 14, height: 22, alignItems: 'center', justifyContent: 'center' },
    body: { flex: 1, minWidth: 0, gap: 2, paddingVertical: 5 },
    title: { fontSize: 14, lineHeight: 22, color: theme.colors.textSecondary, ...Typography.default() },
    subtitle: { fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() },
    spinner: { width: 14, height: 14, alignItems: 'center', justifyContent: 'center' },
    spinnerScale: { transform: [{ scale: 0.7 }] },
    parallel: {
        marginVertical: 2, paddingHorizontal: 10, paddingVertical: 8, gap: 4,
        borderRadius: 8, borderWidth: 1,
        borderColor: theme.colors.processGroupBorder,
        backgroundColor: theme.colors.processSurface,
    },
    parallelTitle: { paddingHorizontal: 8, fontSize: 12, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
    earlier: { minHeight: 28, justifyContent: 'center', marginBottom: 4, borderRadius: 6, paddingHorizontal: 8 },
    earlierText: { fontSize: 12, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
}));
