import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { YulorIcon, type YulorIconName } from './YulorIcon';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { lmcColors } from './lmcColors';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { openMarketplace } from './MarketplaceDialog';
import { refreshMarketplaceStore, useMarketplaceStore } from '@/sync/apiMarketplace';
import {
    computeAnchoredPopoverBox,
    popoverBackdropDataSet,
    popoverMotionDataSet,
    usePopoverPresence,
    useVisualViewportBounds,
} from './PopoverPresence';

interface QuickAttachCard {
    id: string;
    icon: YulorIconName;
    label: string;
    onPress: () => void;
}

interface ActionRowItem {
    id: string;
    icon: YulorIconName;
    title: string;
    subtitle: string;
    accent?: boolean;
    onPress: () => void;
}

/**
 * Dual-tier "+" action sheet anchored cleanly above the composer card:
 * - Top row: even-width quick-attach squircle cards (Photos, Files, Clipboard)
 * - Bottom list: clean capability rows (Quick Workflows, Marketplace) with subtle subtitles
 */
export const ComposerPlusSheet = React.memo(function ComposerPlusSheet({
    hasSelectedImages = false,
    onPickImages,
    onPickFiles,
    clipboardAvailable = false,
    onPasteImage,
    onTriggerSlashWorkflow,
    onInsertWorkflowCommand,
    onShowSpecialistBar,
    buttonStyle,
}: {
    hasSelectedImages?: boolean;
    onPickImages?: () => void;
    onPickFiles?: () => void;
    clipboardAvailable?: boolean;
    onPasteImage?: () => void;
    onTriggerSlashWorkflow?: () => void;
    onInsertWorkflowCommand?: (commandText: string) => void;
    /** Given only while the person has put the digital staff bar away; brings it back. */
    onShowSpecialistBar?: () => void;
    buttonStyle?: any;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const [open, setOpen] = React.useState(false);
    const [workflowsExpanded, setWorkflowsExpanded] = React.useState(false);
    const marketplaceState = useMarketplaceStore();
    const presence = usePopoverPresence(open, 155);
    const viewport = useVisualViewportBounds(presence.mounted);
    const anchorRef = React.useRef<View>(null);
    const [anchorRect, setAnchorRect] = React.useState<{ x: number; y: number; width: number; height: number } | null>(null);

    const enabledWorkflows = React.useMemo(
        () => (marketplaceState.data?.items ?? []).filter((item) => item.kind === 'workflow' && item.enabled),
        [marketplaceState.data],
    );

    React.useEffect(() => {
        if (!open) {
            setWorkflowsExpanded(false);
            return;
        }
        if (onInsertWorkflowCommand && !marketplaceState.loaded) {
            void refreshMarketplaceStore();
        }
    }, [open, onInsertWorkflowCommand, marketplaceState.loaded]);

    const measureAnchor = React.useCallback(() => {
        const el = anchorRef.current as any;
        if (!el) return;
        const composerEl = typeof el.closest === 'function'
            ? el.closest('[data-yulor-focus-within="composer"]')
            : null;
        const targetEl = composerEl ?? el;
        if (typeof targetEl.getBoundingClientRect === 'function') {
            const r = targetEl.getBoundingClientRect();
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
    }, []);

    React.useEffect(() => {
        if (!presence.mounted || Platform.OS !== 'web') return;
        measureAnchor();
    }, [presence.mounted, viewport, measureAnchor]);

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

    const handleTriggerPress = () => {
        if (Platform.OS !== 'web') {
            (onPickFiles ?? onPickImages)?.();
            return;
        }
        if (open) {
            setOpen(false);
            return;
        }
        measureAnchor();
        setOpen(true);
    };

    const runAction = (fn?: () => void) => {
        setOpen(false);
        fn?.();
    };

    const attachCards: QuickAttachCard[] = [];
    if (onPickFiles) {
        attachCards.push({
            id: 'files',
            icon: 'file-plus',
            label: zh ? '添加文件' : 'Files',
            onPress: () => runAction(onPickFiles),
        });
    }
    if (onPickImages) {
        attachCards.push({
            id: 'images',
            icon: 'image',
            label: zh ? '照片/视频' : 'Media',
            onPress: () => runAction(onPickImages),
        });
    }
    if (clipboardAvailable && onPasteImage) {
        attachCards.push({
            id: 'paste',
            icon: 'clipboard',
            label: zh ? '粘贴图片' : 'Paste',
            onPress: () => runAction(onPasteImage),
        });
    }

    const capabilityRows: ActionRowItem[] = [];
    if (onTriggerSlashWorkflow) {
        capabilityRows.push({
            id: 'workflows',
            icon: 'zap',
            title: zh ? '快捷工作流' : 'Quick Workflows',
            subtitle: zh ? '插入 / 快速检索已启用工作流与命令' : 'Insert / to run enabled workflows & commands',
            onPress: () => runAction(onTriggerSlashWorkflow),
        });
    } else if (onInsertWorkflowCommand) {
        capabilityRows.push({
            id: 'workflows',
            icon: 'zap',
            title: zh ? '快捷工作流' : 'Quick Workflows',
            subtitle: enabledWorkflows.length > 0
                ? (zh ? `已启用 ${enabledWorkflows.length} 个工作流，点选直接插入` : `${enabledWorkflows.length} enabled — tap to insert`)
                : (zh ? '查看已启用工作流或前往能力市场开启' : 'Browse enabled workflows or enable in Marketplace'),
            onPress: () => setWorkflowsExpanded((v) => !v),
        });
    }
    if (onShowSpecialistBar) {
        capabilityRows.push({
            id: 'specialist-bar',
            icon: 'users',
            title: t('lmc.composer.quickSummonShowBar'),
            subtitle: t('lmc.composer.quickSummonShowBarHint'),
            onPress: () => runAction(onShowSpecialistBar),
        });
    }
    capabilityRows.push({
        id: 'marketplace',
        icon: 'blocks-plus',
        title: t('lmc.settings.marketplace'),
        subtitle: zh ? '管理 MCP 工具、技能与固定上下文' : 'Manage MCP servers, Skills & pinned contexts',
        onPress: () => runAction(() => openMarketplace()),
    });

    const isCompactViewport = viewport.width < 640;
    const preferredSheetWidth = isCompactViewport && anchorRect
        ? Math.min(380, Math.max(240, anchorRect.width))
        : 344;
    const popoverBox = computeAnchoredPopoverBox(anchorRect, viewport, {
        preferredWidth: preferredSheetWidth,
        preferredMaxHeight: 380,
        align: 'left',
        preferredDirection: 'up',
        margin: 12,
        gap: 8,
        fallbackBottom: 84,
    });
    const popoverOrigin = popoverBox.direction === 'down' ? 'top-left' : 'bottom-left';

    const renderSheet = () => {
        if (!presence.mounted || Platform.OS !== 'web') return null;
        const reactDom = require('react-dom') as typeof import('react-dom');
        if (typeof document === 'undefined') return null;

        const cardBg = theme.dark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(15, 23, 42, 0.045)';
        const cardBgPressed = theme.dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.085)';

        return reactDom.createPortal(
            <View
                pointerEvents={presence.phase === 'closing' ? 'none' : 'auto'}
                style={{ position: 'fixed' as any, top: 0, left: 0, right: 0, bottom: 0, zIndex: 9550 }}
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

                <View
                    testID="composer-plus-sheet"
                    {...popoverMotionDataSet(presence.phase, popoverOrigin, popoverBox.direction)}
                    style={{
                        position: 'absolute',
                        left: popoverBox.left,
                        ...(popoverBox.top !== undefined ? { top: popoverBox.top } : { bottom: popoverBox.bottom }),
                        width: popoverBox.width,
                        maxHeight: popoverBox.maxHeight,
                        borderRadius: 22,
                        overflow: 'hidden',
                        backgroundColor: theme.colors.surface,
                        ...lmcSurfaceBorder(theme),
                        ...lmcElevation(theme, 3),
                    }}
                >
                    {/* Tier 1: Quick-attach squircle cards (even full-width row on mobile & desktop PC) */}
                    {attachCards.length > 0 && (
                        <View
                            style={{
                                flexDirection: 'row',
                                paddingHorizontal: 12,
                                paddingTop: 12,
                                paddingBottom: 10,
                                gap: 8,
                                flexShrink: 0,
                            }}
                        >
                            {attachCards.map((card) => (
                                <Pressable
                                    key={card.id}
                                    testID={`composer-plus-attach-${card.id}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={card.label}
                                    onPress={card.onPress}
                                    style={({ pressed }) => ({
                                        flex: 1,
                                        minWidth: 0,
                                        height: 72,
                                        borderRadius: 15,
                                        backgroundColor: pressed ? cardBgPressed : cardBg,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: 6,
                                    })}
                                >
                                    <YulorIcon name={card.icon} size={20} color={theme.colors.text} />
                                    <Text
                                        numberOfLines={1}
                                        style={{
                                            fontSize: 12.5,
                                            lineHeight: 16,
                                            color: theme.colors.text,
                                            ...Typography.default('semiBold'),
                                        }}
                                    >
                                        {card.label}
                                    </Text>
                                </Pressable>
                            ))}
                        </View>
                    )}
                    {onPickFiles && (
                        <Text
                            testID="composer-plus-file-formats-hint"
                            style={{
                                paddingHorizontal: 14,
                                paddingBottom: 10,
                                fontSize: 11.5,
                                lineHeight: 16,
                                color: theme.colors.textSecondary,
                                ...Typography.default(),
                            }}
                        >
                            {zh
                                ? '支持任意格式：文档、3D/CAD 模型、代码脚本、压缩包、音视频与图片（单文件最大 2 GB）'
                                : 'All file formats: docs, 3D/CAD models, scripts, archives, media & images (up to 2 GB)'}
                        </Text>
                    )}

                    {/* Subtle divider between quick attach deck & capability rows */}
                    {attachCards.length > 0 && capabilityRows.length > 0 && (
                        <View
                            style={{
                                height: 1,
                                marginHorizontal: 14,
                                backgroundColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.06)',
                            }}
                        />
                    )}

                    {/* Tier 2: Editorial capability rows */}
                    <View style={{ padding: 8, gap: 2 }}>
                        {capabilityRows.map((row) => (
                            <React.Fragment key={row.id}>
                                <Pressable
                                    testID={`composer-plus-action-${row.id}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={row.title}
                                    onPress={row.onPress}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 11,
                                        paddingHorizontal: 10,
                                        paddingVertical: 9,
                                        borderRadius: 12,
                                        backgroundColor: pressed ? colors.rowSelected : 'transparent',
                                    })}
                                >
                                    <View
                                        style={{
                                            width: 32,
                                            height: 32,
                                            borderRadius: 10,
                                            backgroundColor: cardBg,
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            flexShrink: 0,
                                        }}
                                    >
                                        <YulorIcon name={row.icon} size={16.5} color={row.accent ? colors.brandInk : theme.colors.text} />
                                    </View>
                                    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                        <Text
                                            numberOfLines={1}
                                            style={{
                                                fontSize: 13.5,
                                                lineHeight: 18,
                                                color: theme.colors.text,
                                                ...Typography.default('semiBold'),
                                            }}
                                        >
                                            {row.title}
                                        </Text>
                                        <Text
                                            numberOfLines={1}
                                            style={{
                                                fontSize: 11.5,
                                                lineHeight: 15,
                                                color: theme.colors.textSecondary,
                                                ...Typography.default(),
                                            }}
                                        >
                                            {row.subtitle}
                                        </Text>
                                    </View>
                                    {row.id === 'workflows' && onInsertWorkflowCommand ? (
                                        <SmoothChevron expanded={workflowsExpanded} mode="forward-down" size={14} color={colors.tertiary} />
                                    ) : (
                                        <YulorIcon name="chevron-right" size={14} color={colors.tertiary} />
                                    )}
                                </Pressable>
                                {row.id === 'workflows' && onInsertWorkflowCommand && (
                                    <SmoothCollapsible expanded={workflowsExpanded}>
                                    <View style={{ paddingLeft: 12, paddingRight: 6, paddingTop: 2, paddingBottom: 6 }}>
                                        {enabledWorkflows.length === 0 ? (
                                            <Pressable
                                                onPress={() => runAction(() => openMarketplace())}
                                                style={({ pressed }) => ({
                                                    paddingHorizontal: 10,
                                                    paddingVertical: 8,
                                                    borderRadius: 10,
                                                    backgroundColor: pressed ? colors.rowSelected : cardBg,
                                                })}
                                            >
                                                <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                                    {zh ? '暂未启用工作流，点此去能力市场开启 →' : 'No workflows enabled yet — open Marketplace →'}
                                                </Text>
                                            </Pressable>
                                        ) : (
                                            <ScrollView style={{ maxHeight: 164 }} contentContainerStyle={{ gap: 2 }}>
                                                {enabledWorkflows.map((wf) => {
                                                    const slug = (wf.workflow?.slashCommand || wf.workflow?.slug || wf.id).replace(/^\/+/, '');
                                                    return (
                                                        <Pressable
                                                            key={wf.id}
                                                            testID={`composer-plus-workflow-${wf.id}`}
                                                            onPress={() => runAction(() => onInsertWorkflowCommand(`/${slug} `))}
                                                            style={({ pressed }) => ({
                                                                flexDirection: 'row',
                                                                alignItems: 'center',
                                                                gap: 8,
                                                                paddingHorizontal: 10,
                                                                paddingVertical: 7,
                                                                borderRadius: 10,
                                                                backgroundColor: pressed ? colors.rowSelected : 'transparent',
                                                            })}
                                                        >
                                                            <Text style={{ fontSize: 12, color: colors.brandInk, ...Typography.mono('semiBold') }}>
                                                                /{slug}
                                                            </Text>
                                                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12.5, color: theme.colors.text }}>
                                                                {wf.name}
                                                            </Text>
                                                        </Pressable>
                                                    );
                                                })}
                                            </ScrollView>
                                        )}
                                    </View>
                                    </SmoothCollapsible>
                                )}
                            </React.Fragment>
                        ))}
                    </View>
                </View>
            </View>,
            document.body,
        );
    };

    return (
        <>
            <View ref={anchorRef} collapsable={false} style={{ flexShrink: 0 }}>
                <Pressable
                    testID="composer-plus-button"
                    accessibilityRole="button"
                    accessibilityLabel={onPickFiles ? t('lmc.common.addFileOrImage') : t('lmc.common.addImage')}
                    accessibilityState={{ expanded: open }}
                    onPress={handleTriggerPress}
                    hitSlop={{ top: 5, bottom: 10, left: 0, right: 0 }}
                    style={(p) => [
                        buttonStyle,
                        {
                            opacity: p.pressed ? 0.7 : 1,
                            transform: [{ rotate: open ? '45deg' : '0deg' }],
                            ...(Platform.OS === 'web'
                                ? ({ transition: 'transform 200ms cubic-bezier(.22, 1.25, .36, 1), background-color 180ms ease' } as any)
                                : {}),
                        },
                    ]}
                >
                    <YulorIcon
                        name="plus"
                        size={18}
                        color={hasSelectedImages || open ? theme.colors.radio.active : theme.colors.text}
                    />
                </Pressable>
            </View>
            {renderSheet()}
        </>
    );
});
