import * as React from 'react';
import { uiTones } from '@/components/ui/tokens';
import { Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { lmcColors } from './lmcColors';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import {
    computeAnchoredPopoverBox,
    popoverBackdropDataSet,
    popoverMotionDataSet,
    usePopoverPresence,
    useVisualViewportBounds,
} from './PopoverPresence';
import { openLmcSettings } from './settings/LmcSettingsDialog';
import {
    estimateContextTokens,
    renderMarketplaceWorkflow,
    useMarketplaceStore,
    type MarketplaceItemView,
} from '@/sync/apiMarketplace';
import { WorkflowRunOverlay } from './settings/MarketplaceOverlay';
import { PersonalPcWorkspaceSkillsSection } from './PersonalPcWorkspaceSkillsSection';

export interface SessionMarketplaceSummaryProp {
    revision: number;
    mcpCount: number;
    skillCount: number;
    workflowCount: number;
    contextCount?: number;
    contextEstimatedTokens?: number;
    activeMcps: Array<{ id: string; name: string; serverName: string; locked: boolean; managedByAdmin: boolean }>;
    activeSkills: Array<{ id: string; name: string; slug: string; locked: boolean }>;
    activeWorkflows: Array<{ id: string; name: string; slug: string; slashCommand: string; locked: boolean }>;
    activeContexts?: Array<{ id: string; name: string; slug: string; estimatedTokens?: number; locked: boolean }>;
}

/**
 * Compact composer toolbar pill & floating status popover (Scheme A Entry #3).
 * Shows active MCPs / Skills / Workflows for this session, lets the user quick-run
 * any enabled Workflow directly into the composer, and jumps straight to Marketplace.
 */
export const ComposerMarketplacePill = React.memo(function ComposerMarketplacePill({
    sessionSummary,
    onInsertWorkflowPrompt,
    chipStyle,
}: {
    sessionSummary?: SessionMarketplaceSummaryProp | null;
    onInsertWorkflowPrompt?: (prompt: string) => void;
    chipStyle?: any;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width, height } = useWindowDimensions();
    const zh = isChineseLanguage(getCurrentLanguage());
    const { data, refresh } = useMarketplaceStore(true);
    const [open, setOpen] = React.useState(false);
    const presence = usePopoverPresence(open, 145);
    const viewport = useVisualViewportBounds(presence.mounted);
    const [pendingWorkflow, setPendingWorkflow] = React.useState<MarketplaceItemView | null>(null);
    const [refreshingSession, setRefreshingSession] = React.useState(false);
    const anchorRef = React.useRef<View>(null);
    const [anchorRect, setAnchorRect] = React.useState<{ x: number; y: number; width: number; height: number } | null>(null);

    const activeMcps = React.useMemo(() => {
        if (data?.items) {
            return data.items.filter((i) => i.kind === 'mcp' && i.enabled && i.policy !== 'disabled' && i.id !== 'nowledge-mem');
        }
        return [];
    }, [data]);
    const activeSkills = React.useMemo(() => {
        if (data?.items) {
            return data.items.filter((i) => i.kind === 'skill' && i.enabled && i.policy !== 'disabled');
        }
        return [];
    }, [data]);
    const activeWorkflows = React.useMemo(() => {
        if (data?.items) {
            return data.items.filter((i) => i.kind === 'workflow' && i.enabled && i.policy !== 'disabled');
        }
        return [];
    }, [data]);
    const activeContexts = React.useMemo(() => {
        if (data?.items) {
            return data.items.filter((i) => i.kind === 'context' && i.enabled && i.policy !== 'disabled');
        }
        return [];
    }, [data]);

    const mcpCount = sessionSummary?.mcpCount ?? data?.summary.mcpActive ?? activeMcps.length;
    const contextCount = sessionSummary?.contextCount ?? data?.summary.contextActive ?? activeContexts.length;
    const activeContextTokens = data?.summary.contextEstimatedTokens
        ?? activeContexts.reduce((sum, ctx) => sum + (ctx.estimatedTokens ?? estimateContextTokens(ctx.context?.content)), 0);
    const totalActive = (sessionSummary
        ? sessionSummary.mcpCount + sessionSummary.skillCount + sessionSummary.workflowCount + (sessionSummary.contextCount ?? 0)
        : (data ? data.summary.mcpActive + data.summary.skillActive + data.summary.workflowActive + (data.summary.contextActive ?? 0) : 0));
    const hasPendingRevision = Boolean(
        sessionSummary && data && data.revision > sessionSummary.revision,
    );

    const handleRefreshInPlace = React.useCallback(async () => {
        if (refreshingSession) return;
        setRefreshingSession(true);
        try {
            const [{ storage }, { formatSessionRefreshNotice, refreshSessionCli, sessionRefreshNoticeTone }, { showToast }] = await Promise.all([
                import('@/sync/storage'),
                import('@/sync/sessionConfiguration'),
                import('@/components/lmc/Toast'),
            ]);
            const sid = storage.getState?.()?.currentViewingSessionId;
            if (!sid) return;
            const res = await refreshSessionCli(sid);
            setOpen(false);
            showToast(formatSessionRefreshNotice(res?.status, { isBusy: Boolean(storage?.getState?.()?.sessions?.[sid]?.thinking) }), sessionRefreshNoticeTone(res?.status));
        } catch (err) {
            try {
                const { Modal } = await import('@/modal');
                Modal.alert(
                    zh ? '刷新失败' : 'Refresh Failed',
                    err instanceof Error ? err.message : t('localFeatures.configFailed'),
                );
            } catch {}
        } finally {
            setRefreshingSession(false);
        }
    }, [refreshingSession, zh]);

    const toggleOpen = () => {
        if (open) {
            setOpen(false);
            return;
        }
        void refresh(false);
        if (anchorRef.current && typeof (anchorRef.current as any).measureInWindow === 'function') {
            (anchorRef.current as any).measureInWindow((x: number, y: number, w: number, h: number) => {
                setAnchorRect({ x, y, width: w, height: h });
                setOpen(true);
            });
        } else {
            setAnchorRect(null);
            setOpen(true);
        }
    };

    React.useEffect(() => {
        if (!open || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                setOpen(false);
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [open]);

    const handleQuickRunWorkflow = async (item: MarketplaceItemView) => {
        setOpen(false);
        if ((item.workflow?.inputs?.length ?? 0) > 0) {
            setPendingWorkflow(item);
            return;
        }
        try {
            const res = await renderMarketplaceWorkflow(item.id, {});
            onInsertWorkflowPrompt?.(res.prompt);
        } catch {
            if (item.workflow?.content) {
                onInsertWorkflowPrompt?.(item.workflow.content);
            }
        }
    };

    React.useEffect(() => {
        if (!presence.mounted || Platform.OS !== 'web') return;
        const el = anchorRef.current as any;
        if (!el) return;
        if (typeof el.getBoundingClientRect === 'function') {
            const r = el.getBoundingClientRect();
            if (r.width > 0 || r.height > 0) {
                setAnchorRect({ x: r.left, y: r.top, width: r.width, height: r.height });
            }
        } else if (typeof el.measureInWindow === 'function') {
            el.measureInWindow((x: number, y: number, w: number, h: number) => {
                if (w > 0 || h > 0) {
                    setAnchorRect({ x, y, width: w, height: h });
                }
            });
        }
    }, [presence.mounted, viewport]);

    const popoverBox = computeAnchoredPopoverBox(anchorRect, viewport, {
        preferredWidth: 340,
        preferredMaxHeight: 440,
        align: 'left',
        preferredDirection: 'up',
        margin: 12,
        gap: 8,
        fallbackBottom: 84,
    });
    const popoverOrigin = popoverBox.direction === 'down' ? 'top-left' : 'bottom-left';

    const renderPopover = () => {
        if (!presence.mounted) return null;
        const panel = (
            <View
                testID="composer-marketplace-popover"
                {...popoverMotionDataSet(presence.phase, popoverOrigin, popoverBox.direction)}
                style={{
                    position: 'absolute',
                    left: popoverBox.left,
                    ...(popoverBox.top !== undefined ? { top: popoverBox.top } : { bottom: popoverBox.bottom }),
                    width: popoverBox.width,
                    maxHeight: popoverBox.maxHeight,
                    borderRadius: 16,
                    overflow: 'hidden',
                    backgroundColor: theme.colors.surface,
                    ...lmcSurfaceBorder(theme),
                    ...lmcElevation(theme, 3),
                }}
            >
                {/* Header */}
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        borderBottomWidth: 1,
                        borderBottomColor: theme.colors.divider,
                    }}
                >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="storefront-outline" size={15} color={colors.brandInk} />
                        <Text style={{ fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {t('lmc.settings.marketplace')}
                        </Text>
                    </View>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                        {zh
                            ? `MCP ${mcpCount} · 技能 ${activeSkills.length} · 流程 ${activeWorkflows.length} · 上下文 ${contextCount}`
                            : `${mcpCount} MCP · ${activeSkills.length} Skills · ${activeWorkflows.length} WF · ${contextCount} Ctx`}
                    </Text>
                </View>

                {hasPendingRevision ? (
                    <View
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            paddingHorizontal: 12,
                            paddingVertical: 7,
                            backgroundColor: 'rgba(217,119,6,0.12)',
                            borderBottomWidth: 1,
                            borderBottomColor: theme.colors.divider,
                        }}
                    >
                        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                            <Text style={{ fontSize: 12, lineHeight: 18, color: uiTones(theme).warning.fg, ...Typography.default('semiBold') }}>
                                {zh ? '配置已更新' : 'Config updated'}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 10.5, lineHeight: 14, color: theme.colors.textSecondary }}>
                                {zh ? '会话右上角 ··· → 刷新会话配置' : 'Session ··· → Refresh session config'}
                            </Text>
                        </View>
                        <Pressable
                            testID="composer-marketplace-refresh-button"
                            accessibilityRole="button"
                            disabled={refreshingSession}
                            onPress={() => void handleRefreshInPlace()}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: 999,
                                backgroundColor: '#D97706',
                                opacity: refreshingSession ? 0.6 : pressed ? 0.8 : 1,
                            })}
                        >
                            <Ionicons name="refresh-outline" size={12} color="#FFFFFF" />
                            <Text style={{ fontSize: 11, color: '#FFFFFF', ...Typography.default('semiBold') }}>
                                {refreshingSession ? (zh ? '刷新中…' : 'Refreshing…') : (zh ? '刷新会话配置' : 'Refresh Config')}
                            </Text>
                        </Pressable>
                    </View>
                ) : null}

                <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ padding: 12, gap: 10 }}>
                    {/* Active MCPs */}
                    <View style={{ gap: 5 }}>
                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {zh ? '已启用 MCP' : 'Active MCPs'}
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {activeMcps.map((m) => (
                                <View
                                    key={m.id}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        paddingHorizontal: 8,
                                        paddingVertical: 4,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                        backgroundColor: theme.dark ? 'rgba(255,255,255,0.035)' : 'rgba(15,23,42,0.03)',
                                    }}
                                >
                                    {m.locked ? <Ionicons name="lock-closed" size={10.5} color="#16A34A" /> : null}
                                    {m.managedByAdmin ? <Ionicons name="key-outline" size={10.5} color="#16A34A" /> : null}
                                    <Text style={{ fontSize: 12, color: theme.colors.text }}>
                                        {zh ? m.name : m.nameEn}
                                    </Text>
                                </View>
                            ))}
                        </View>
                    </View>

                    {/* Quick-run Workflows */}
                    {activeWorkflows.length > 0 ? (
                        <View style={{ gap: 5 }}>
                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '快捷工作流（点击填入输入框）' : 'Quick Workflows'}
                            </Text>
                            {activeWorkflows.slice(0, 6).map((wf) => (
                                <Pressable
                                    key={wf.id}
                                    onPress={() => void handleQuickRunWorkflow(wf)}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 8,
                                        paddingHorizontal: 9,
                                        paddingVertical: 6.5,
                                        borderRadius: 9,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                        backgroundColor: pressed ? colors.rowSelected : theme.colors.surface,
                                    })}
                                >
                                    <View style={{ flex: 1, minWidth: 0 }}>
                                        <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                            {zh ? wf.name : wf.nameEn}
                                        </Text>
                                        <Text numberOfLines={1} style={{ fontSize: 11, color: colors.brandInk, ...Typography.mono() }}>
                                            /{wf.workflow?.slashCommand}
                                        </Text>
                                    </View>
                                    <Ionicons name="play-circle-outline" size={16} color={colors.brandInk} />
                                </Pressable>
                            ))}
                        </View>
                    ) : null}

                    {/* Active Pinned Contexts */}
                    {activeContexts.length > 0 ? (
                        <View style={{ gap: 5 }}>
                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh
                                    ? `已开启固定上下文 (${activeContexts.length} · ~${activeContextTokens.toLocaleString()} tokens)`
                                    : `Pinned Contexts (${activeContexts.length} · ~${activeContextTokens.toLocaleString()} tokens)`}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                                {activeContexts.map((ctx) => {
                                    const tok = ctx.estimatedTokens ?? estimateContextTokens(ctx.context?.content);
                                    return (
                                        <View
                                            key={ctx.id}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 4,
                                                paddingHorizontal: 7,
                                                paddingVertical: 3,
                                                borderRadius: 7,
                                                backgroundColor: `${colors.brandInk}1A`,
                                            }}
                                        >
                                            <Ionicons name="document-text-outline" size={11} color={colors.brandInk} />
                                            <Text style={{ fontSize: 11.5, color: theme.colors.text }}>
                                                {zh ? ctx.name : ctx.nameEn}
                                            </Text>
                                            {tok > 0 ? (
                                                <Text style={{ fontSize: 10.5, color: colors.brandInk, ...Typography.mono() }}>
                                                    {`~${tok}t`}
                                                </Text>
                                            ) : null}
                                        </View>
                                    );
                                })}
                            </View>
                        </View>
                    ) : null}

                    {/* Active Skills */}
                    {activeSkills.length > 0 ? (
                        <View style={{ gap: 5 }}>
                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? `已启用 Skills (${activeSkills.length})` : `Active Skills (${activeSkills.length})`}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                                {activeSkills.map((sk) => (
                                    <View
                                        key={sk.id}
                                        style={{
                                            paddingHorizontal: 7,
                                            paddingVertical: 3,
                                            borderRadius: 7,
                                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)',
                                        }}
                                    >
                                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                            {zh ? sk.name : sk.nameEn}
                                        </Text>
                                    </View>
                                ))}
                            </View>
                        </View>
                    ) : null}

                    <PersonalPcWorkspaceSkillsSection onInsert={onInsertWorkflowPrompt} onClose={() => setOpen(false)} />
                </ScrollView>

                {/* Footer CTA */}
                <Pressable dataSet={{ yulorHover: 'inset' }}
                    testID="composer-marketplace-open-settings"
                    onPress={() => {
                        setOpen(false);
                        openLmcSettings('marketplace');
                    }}
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                        paddingVertical: 10,
                        borderTopWidth: 1,
                        borderTopColor: theme.colors.divider,
                        backgroundColor: pressed ? colors.rowSelected : 'transparent',
                    })}
                >
                    <Ionicons name="storefront-outline" size={14} color={colors.brandInk} />
                    <Text style={{ fontSize: 12.5, color: colors.brandInk, ...Typography.default('semiBold') }}>
                        {zh ? '打开能力市场管理与配置…' : 'Manage in Marketplace…'}
                    </Text>
                </Pressable>
            </View>
        );

        if (Platform.OS === 'web') {
            const reactDom = require('react-dom') as typeof import('react-dom');
            if (typeof document === 'undefined') return null;
            return reactDom.createPortal(
                <View
                    pointerEvents={presence.phase === 'closing' ? 'none' : 'auto'}
                    style={{ position: 'fixed' as any, top: 0, left: 0, right: 0, bottom: 0, zIndex: 9500 }}
                >
                    <View
                        {...popoverBackdropDataSet(presence.phase)}
                        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                    >
                        <Pressable
                            interaction="none"
                            onPress={() => setOpen(false)}
                            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                        />
                    </View>
                    {panel}
                </View>,
                document.body,
            );
        }
        return null;
    };

    const pendingSuffix = hasPendingRevision
        ? (zh ? ' · 需刷新会话配置' : ' · refresh session config')
        : '';
    const buttonTitle = totalActive > 0
        ? (zh ? `${t('lmc.settings.marketplace')}（已启用 ${totalActive} 项${pendingSuffix}）` : `${t('lmc.settings.marketplace')} (${totalActive} active${pendingSuffix})`)
        : `${t('lmc.settings.marketplace')}${pendingSuffix}`;

    return (
        <>
            <View ref={anchorRef} collapsable={false} style={{ flexShrink: 0 }}>
                <Pressable
                    testID="composer-marketplace-pill"
                    accessibilityRole="button"
                    accessibilityLabel={buttonTitle}
                    {...(Platform.OS === 'web' ? ({ title: buttonTitle } as any) : {})}
                    onPress={Platform.OS === 'web' ? toggleOpen : () => openLmcSettings('marketplace')}
                    hitSlop={{ top: 5, bottom: 10, left: 2, right: 2 }}
                    style={(p) => [
                        chipStyle,
                        { opacity: p.pressed ? 0.7 : 1, position: 'relative' },
                    ]}
                >
                    <Ionicons
                        name="extension-puzzle-outline"
                        size={15}
                        color={hasPendingRevision ? '#D97706' : theme.colors.text}
                    />
                    {hasPendingRevision && (
                        <View
                            testID="composer-marketplace-pending-dot"
                            style={{
                                position: 'absolute',
                                top: 4,
                                right: 4,
                                width: 6,
                                height: 6,
                                borderRadius: 3,
                                backgroundColor: '#D97706',
                            }}
                        />
                    )}
                </Pressable>
            </View>
            {renderPopover()}
            <WorkflowRunOverlay
                item={pendingWorkflow}
                onClose={() => setPendingWorkflow(null)}
                onInsertPrompt={(prompt) => onInsertWorkflowPrompt?.(prompt)}
            />
        </>
    );
});
