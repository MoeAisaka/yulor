import { toolPreview } from '@/utils/lmc/toolPreview';
import { Text } from '@/components/StyledText';
import { useChatMaxWidth } from './ChatWidthContext';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { openSessionArtifact, openSessionFile, openToolDetail } from '@/components/lmc/toolOverlayStore';
import {
    AgentWorkGroupItem,
    ToolGroupItem,
    formatWorkDuration,
    generateGroupSummary,
} from '@/hooks/useGroupedMessages';
import { MessageView } from './MessageView';
import { Metadata } from '@/sync/storageTypes';
import { layout } from './layout';
import { getCurrentLanguage, t } from '@/text';
import { Message, ToolCallMessage } from '@/sync/typesMessage';
import { getCollapsedToolLabel, getToolSummaryCategory, isCommandTool, isInteractiveQuestionToolName, ToolSummaryCategory } from '@/utils/toolDisplay';
import { YulorIcon, type YulorIconName } from './lmc/YulorIcon';
import { useRouter } from 'expo-router';
import { TurnTimeline } from './TurnTimeline';
import { getTimelineStatus, isTimelineExpanded } from '@/utils/turnTimeline';
import { isBrowserRunMessage } from '@/utils/lmc/browserToolRuns';
import { isStandaloneOrchestrationToolCall } from '@/utils/lmc/orchestrationTools';
import { SessionStatusRing } from '@/components/lmc/SessionStatusRing';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { Typography } from '@/constants/Typography';
import { useSetting } from '@/sync/storage';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { TurnDeliveryCard, summarizeTurnDelivery } from '@/components/lmc/TurnDeliveryCard';
import { ArtifactShortcuts, findPreviewArtifacts, isPreviewArtifact } from '@/components/lmc/ArtifactShortcuts';

interface ToolGroupViewProps {
    group: ToolGroupItem;
    metadata: Metadata | null;
    sessionId: string;
    expanded: boolean;
    onToggle: () => void;
    onAnchorLayoutChange?: (anchor: ToolGroupLayoutAnchor) => void;
    nested?: boolean;
    hideSingleToolChildren?: boolean;
    forceCompleted?: boolean;
}

export type ToolGroupLayoutAnchor = {
    node: View;
    y: number;
};

export const ToolGroupView = React.memo<ToolGroupViewProps>((props) => {
    const chatMaxWidth = useChatMaxWidth();
    const {
        group,
        metadata,
        sessionId,
        expanded,
        onToggle,
        onAnchorLayoutChange,
        nested,
        hideSingleToolChildren,
        forceCompleted,
    } = props;
    const router = useRouter();
    const concise = useSetting('workspaceViewMode') === 'concise';
    const detailedSummary = React.useMemo(() => generateGroupSummary(group.messages), [group.messages]);
    const toolCount = group.messages.filter(m => m.kind === 'tool-call').length;
    // Concise view trades the raw tool digest for a plain-language step count until expanded.
    const summary = concise && !expanded && toolCount > 1
        ? getV280CopyA(getCurrentLanguage()).viewMode.conciseSummary(toolCount)
        : detailedSummary;
    const summaryCategory = React.useMemo(() => getGroupSummaryCategory(group.messages), [group.messages]);
    const hasRunning = !forceCompleted && group.hasRunning;
    const suppressChildren = hideSingleToolChildren && group.messages.length === 1 && group.messages[0]?.kind === 'tool-call';
    const singleToolMessage = suppressChildren && group.messages[0]?.kind === 'tool-call'
        ? group.messages[0]
        : null;
    const handleSingleToolPress = React.useCallback(() => {
        if (!singleToolMessage) {
            onToggle();
            return;
        }
        const filePath = isFileEditTool(singleToolMessage.tool.name) && typeof singleToolMessage.tool.input?.file_path === 'string'
            ? singleToolMessage.tool.input.file_path
            : null;
        if (filePath) {
            if (!openSessionFile(filePath, sessionId)) router.push(`/session/${sessionId}/file?path=${btoa(filePath)}`);
            return;
        }
        if (!openToolDetail(singleToolMessage.id)) router.push(`/session/${sessionId}/message/${singleToolMessage.id}`);
    }, [onToggle, router, sessionId, singleToolMessage]);
    const handleAnchoredToggle = useAnchoredToggle(expanded, onToggle, onAnchorLayoutChange);
    const renderGroupMessage = React.useCallback((msg: Message) => (
        <ToolGroupMessageRow
            key={msg.id}
            message={msg}
            metadata={metadata}
            sessionId={sessionId}
        />
    ), [metadata, sessionId]);

    // The same single step outside a turn timeline.
    const artifacts = !hasRunning && !nested && group.messages.length === 1 && group.messages[0]?.kind === 'tool-call'
        ? findPreviewArtifacts(group.messages[0].tool)
        : [];

    const body = (
        <View style={nested ? styles.nestedInnerContainer : [styles.innerContainer, { maxWidth: chatMaxWidth }]}>
            <CollapseHeader
                expanded={expanded}
                hasRunning={hasRunning}
                label={summary}
                onPress={singleToolMessage ? handleSingleToolPress : handleAnchoredToggle}
                category={summaryCategory}
                showChevron
            />
            {!suppressChildren && (
                <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                    <View style={styles.content}>
                        {group.messages.map(renderGroupMessage)}
                    </View>
                </SmoothCollapsible>
            )}
            {artifacts.length > 0 && <ArtifactShortcuts sessionId={sessionId} paths={artifacts} />}
        </View>
    );

    if (nested) {
        return (
            <View style={styles.nestedOuterContainer}>
                {body}
            </View>
        );
    }

    return (
        <View style={styles.outerContainer}>
            {body}
        </View>
    );
});

interface AgentWorkGroupViewProps {
    group: AgentWorkGroupItem;
    metadata: Metadata | null;
    sessionId: string;
    expanded?: boolean;
    onToggle: () => void;
    onAnchorLayoutChange?: (anchor: ToolGroupLayoutAnchor) => void;
}

export const AgentWorkGroupView = React.memo<AgentWorkGroupViewProps>((props) => {
    const chatMaxWidth = useChatMaxWidth();
    const { group, metadata, sessionId, onToggle, onAnchorLayoutChange } = props;
    const isCompleted = group.completedAt !== null;
    const expanded = isTimelineExpanded(props.expanded, isCompleted);
    const handleAnchoredToggle = useAnchoredToggle(expanded, onToggle, onAnchorLayoutChange);
    const tools = group.messages.filter((m): m is ToolCallMessage => m.kind === 'tool-call' && !isStandaloneOrchestrationToolCall(m) && !isBrowserRunMessage(m));
    const statuses = tools.map(m => getTimelineStatus(m.tool, !isCompleted));
    const status = statuses.includes('waiting') ? 'waiting' : statuses.includes('error') ? 'error'
        : !isCompleted ? 'running' : statuses.includes('unknown') ? 'unknown'
            : statuses.includes('stopped') ? 'stopped' : 'completed';
    const errors = tools.filter(m => m.tool.state === 'error').length;
    const concise = useSetting('workspaceViewMode') === 'concise';
    const viewCopy = getV280CopyA(getCurrentLanguage()).viewMode;
    // A finished, folded, clean turn is history: one quiet line saying how long it took.
    const settled = status === 'completed' && !expanded && !errors && group.completedAt !== null;
    const elapsed = settled
        ? getV280CopyA(getCurrentLanguage()).delivery.elapsed(formatWorkDuration(group.completedAt! - group.startedAt))
        : null;
    const timelineLabel = elapsed
        ?? (concise && isCompleted && !expanded && status === 'completed'
            ? viewCopy.conciseSummary(tools.length)
            : `${t('toolGroup.timeline.process')} · ${t(`toolGroup.timeline.${status}`)}`);
    const timelineDetail = errors ? t('toolGroup.timeline.errors', { count: errors })
        : settled ? (concise ? undefined : t('toolGroup.timeline.operations', { count: tools.length }))
            : concise && !expanded ? viewCopy.showDetails
                : t('toolGroup.timeline.operations', { count: tools.length });
    const delivery = React.useMemo(
        () => (isCompleted && tools.length >= 2 ? summarizeTurnDelivery(tools.map(m => m.tool)) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [isCompleted, group.messages],
    );
    // Things to look at open beside the chat; source files keep the file overlay.
    const handleOpenDeliveredFile = React.useCallback((path: string) => {
        if (isPreviewArtifact(path)) openSessionArtifact(path, sessionId);
        else openSessionFile(path, sessionId);
    }, [sessionId]);
    // A single-step turn has no delivery card, but a drawing or a page it wrote deserves a way in.
    const artifacts = isCompleted && tools.length === 1 ? findPreviewArtifacts(tools[0].tool) : [];

    return (
        <View style={styles.outerContainer}>
            <View style={[styles.innerContainer, { maxWidth: chatMaxWidth }]}>
                <TurnTimeline group={group} metadata={metadata} sessionId={sessionId} expanded={expanded} quiet={settled} onCollapse={onToggle} header={<CollapseHeader key="header"
                    expanded={expanded}
                    hasRunning={!isCompleted && group.hasRunning}
                    label={timelineLabel}
                    onPress={handleAnchoredToggle}
                    timeline
                    quiet={settled}
                    detail={timelineDetail}
                />} />
                {artifacts.length > 0 && <ArtifactShortcuts sessionId={sessionId} paths={artifacts} inset />}
                {delivery && group.completedAt !== null && (
                    <TurnDeliveryCard elapsedMs={group.completedAt - group.startedAt} summary={delivery} onOpenFile={handleOpenDeliveredFile} />
                )}
            </View>
        </View>
    );
});

function CollapseHeader(props: {
    expanded: boolean;
    hasRunning: boolean;
    label: string;
    onPress: (anchor?: ToolGroupLayoutAnchor) => void;
    category?: ToolSummaryCategory | null;
    showChevron?: boolean;
    disabled?: boolean;
    timeline?: boolean;
    detail?: string;
    /** Finished work recedes until the pointer is on it. */
    quiet?: boolean;
}) {
    const { theme } = useUnistyles();
    const showChevron = props.showChevron ?? true;
    const headerRef = React.useRef<View>(null);
    const handlePress = React.useCallback(() => {
        const node = headerRef.current;
        if (!node) {
            props.onPress();
            return;
        }
        node.measureInWindow((_x, y, _width, height) => {
            if (!Number.isFinite(y) || height <= 0) {
                props.onPress();
                return;
            }
            props.onPress({ node, y });
        });
    }, [props.onPress]);
    const content = (
        <>
            {props.category ? (
                <View style={styles.headerIcon}>
                    <ToolSummaryIcon category={props.category} color={theme.colors.textSecondary} />
                </View>
            ) : null}
            <Text style={[styles.summaryText, props.timeline && styles.timelineSummary]} numberOfLines={1}>
                {props.label}
            </Text>
            {props.detail && <Text style={styles.headerDetail}>{props.detail}</Text>}
            {props.hasRunning && (
                <SessionStatusRing tone="working" size={12} />
            )}
            {showChevron ? (
                <SmoothChevron
                    expanded={props.expanded}
                    mode="forward-down"
                    size={13}
                    color={theme.colors.textSecondary}
                />
            ) : null}
        </>
    );

    if (props.disabled) {
        return (
            <View style={styles.header}>
                {content}
            </View>
        );
    }

    return (
        <Pressable
            ref={headerRef}
            accessibilityRole="button"
            accessibilityLabel={props.label}
            accessibilityState={{ expanded: props.expanded }}
            aria-expanded={props.expanded}
            collapsable={false}
            onPress={handlePress}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.header,
                props.timeline && styles.timelineHeader,
                props.quiet && styles.quietHeader,
                hovered && styles.headerHovered,
                pressed && styles.headerPressed,
            ]}
        >
            {content}
        </Pressable>
    );
}

function useAnchoredToggle(
    expanded: boolean,
    onToggle: () => void,
    onAnchorLayoutChange?: (anchor: ToolGroupLayoutAnchor) => void,
): (anchor?: ToolGroupLayoutAnchor) => void {
    const pendingAnchorRef = React.useRef<ToolGroupLayoutAnchor | null>(null);

    React.useLayoutEffect(() => {
        const anchor = pendingAnchorRef.current;
        if (!anchor) {
            return;
        }
        pendingAnchorRef.current = null;
        onAnchorLayoutChange?.(anchor);
    }, [expanded, onAnchorLayoutChange]);

    return React.useCallback((anchor?: ToolGroupLayoutAnchor) => {
        pendingAnchorRef.current = anchor ?? null;
        onToggle();
    }, [onToggle]);
}

function ToolGroupMessageRow(props: {
    message: Message;
    metadata: Metadata | null;
    sessionId: string;
}) {
    if (props.message.kind !== 'tool-call') {
        return (
            <MessageView
                message={props.message}
                metadata={props.metadata}
                sessionId={props.sessionId}
            />
        );
    }

    const shouldRenderFullTool = props.message.tool.permission?.status === 'pending'
        || isInteractiveQuestionToolName(props.message.tool.name);
    if (shouldRenderFullTool) {
        return (
            <MessageView
                message={props.message}
                metadata={props.metadata}
                sessionId={props.sessionId}
            />
        );
    }

    return (
        <ToolSummaryRow
            message={props.message}
            sessionId={props.sessionId}
        />
    );
}

function ToolSummaryRow(props: {
    message: ToolCallMessage;
    sessionId: string;
}) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const { tool } = props.message;
    const category = getToolSummaryCategory(tool.name);
    const activity = getCollapsedToolLabel(tool);
    const preview = isCommandTool(tool) ? '' : toolPreview(tool.name, tool.input);
    const label = preview && !activity.includes(preview) ? activity + ' · ' + preview : activity;
    const filePath = isFileEditTool(tool.name) && typeof tool.input?.file_path === 'string'
        ? tool.input.file_path
        : null;
    const isPressable = Boolean(props.sessionId);
    const handlePress = React.useCallback(() => {
        if (filePath) {
            if (!openSessionFile(filePath, props.sessionId)) router.push(`/session/${props.sessionId}/file?path=${btoa(filePath)}`);
            return;
        }
        if (!openToolDetail(props.message.id)) router.push(`/session/${props.sessionId}/message/${props.message.id}`);
    }, [filePath, props.message.id, props.sessionId, router]);

    const content = (
        <>
            <View style={styles.toolSummaryIcon}>
                <ToolSummaryIcon
                    category={category}
                    color={theme.colors.textSecondary}
                    size={18}
                    toolName={tool.name}
                />
            </View>
            <Text style={styles.toolSummaryLabel} numberOfLines={1}>
                {label}
            </Text>
        </>
    );

    if (!isPressable) {
        return (
            <View style={styles.toolSummaryRow}>
                {content}
            </View>
        );
    }

    return (
        <Pressable
            onPress={handlePress}
            style={({ pressed }) => [
                styles.toolSummaryRow,
                pressed && styles.toolSummaryRowPressed,
            ]}
        >
            {content}
        </Pressable>
    );
}

function ToolSummaryIcon(props: {
    category: ToolSummaryCategory;
    color: string;
    size?: number;
    toolName?: string;
}) {
    const size = (props.size ?? 12) + 1.5;
    const map: Record<ToolSummaryCategory, YulorIconName> = {
        terminal: 'terminal',
        edit: 'pencil',
        read: 'file-text',
        search: 'search',
        web: 'globe',
        task: 'layers',
        other: 'wrench',
    };
    const name: YulorIconName = props.toolName === 'WebSearch' ? 'globe' : map[props.category];
    return <YulorIcon name={name} size={size} color={props.color} strokeWidth={1.75} />;
}

function getGroupSummaryCategory(messages: Message[]): ToolSummaryCategory | null {
    const categories = new Set<ToolSummaryCategory>();
    for (const message of messages) {
        if (message.kind === 'tool-call') {
            categories.add(getToolSummaryCategory(message.tool.name));
        }
    }
    if (categories.size === 1) {
        return categories.values().next().value ?? null;
    }
    return categories.size > 1 ? 'other' : null;
}

function isFileEditTool(toolName: string): boolean {
    return toolName === 'Edit' || toolName === 'MultiEdit' || toolName === 'Write';
}

const styles = StyleSheet.create((theme) => ({
    outerContainer: {
        flexDirection: 'row',
        justifyContent: 'center',
    },
    innerContainer: {
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 0,
        maxWidth: layout.maxWidth,
        marginVertical: 8,
        overflow: Platform.select({ web: 'clip' as any, default: 'hidden' }),
    },
    nestedOuterContainer: {
        overflow: Platform.select({ web: 'clip' as any, default: 'hidden' }),
    },
    nestedInnerContainer: {
        minWidth: 0,
        overflow: Platform.select({ web: 'clip' as any, default: 'hidden' }),
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        alignSelf: 'stretch',
        marginHorizontal: 8,
        paddingHorizontal: 8,
        minHeight: 28,
        paddingVertical: 4,
        borderRadius: 8,
    },
    timelineHeader: { marginHorizontal: 0, minHeight: 28, gap: 8, marginBottom: 4, borderRadius: 8, paddingHorizontal: 8 },
    timelineSummary: { flex: 1, fontSize: 13, lineHeight: 20, ...Typography.default() },
    headerDetail: { fontSize: 13, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
    headerPressed: {
        opacity: 0.6,
    },
    quietHeader: { marginBottom: 0 },
    headerHovered: { backgroundColor: theme.colors.surfaceHigh },
    headerIcon: {
        width: 14,
        height: 18,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    summaryText: {
        flexShrink: 1,
        minWidth: 0,
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.textSecondary,
    },
    content: {
        marginTop: 6,
        gap: 4,
    },
    toolSummaryRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 32,
        marginHorizontal: 8,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 8,
        overflow: 'hidden',
    },
    toolSummaryRowPressed: {
        opacity: 0.65,
    },
    toolSummaryIcon: {
        width: 20,
        height: 22,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    toolSummaryLabel: {
        flex: 1,
        minWidth: 0,
        fontSize: 15,
        lineHeight: 22,
        color: theme.colors.textSecondary,
    },
}));
