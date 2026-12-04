import * as React from 'react';
import {
    ActivityIndicator,
    Platform,
    ScrollView,
    TextInput,
    View,
    useWindowDimensions,
} from 'react-native';
import { Switch } from '@/components/Switch';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { storage } from '@/sync/storage';
import { useWorkspaceBus } from '../workspaceBusStore';
import { lmcColors } from '../lmcColors';
import { SegmentedTabs } from '../SegmentedTabs';
import {
    deletePersonalMarketplaceItem,
    estimateContextTokens,
    updateMarketplaceSubscription,
    useMarketplaceStore,
    type LocalCapabilitySource,
    type MarketplaceItemView,
    type MarketplaceKind,
} from '@/sync/apiMarketplace';
import {
    CustomExtensionOverlay,
    ItemConfigOverlay,
    ItemPreviewOverlay,
    WorkflowRunOverlay,
} from './MarketplaceOverlay';

type KindTab = MarketplaceKind;
type FilterPill = 'all' | 'enabled' | 'available';

function formatLocalSources(sources: LocalCapabilitySource[] | undefined, zh: boolean): string {
    if (!sources || sources.length === 0) return '';
    const map: Record<LocalCapabilitySource, string> = {
        agy: 'AGY',
        claude: 'Claude',
        codex: 'Codex',
        agents: zh ? '共享目录' : 'Shared',
    };
    return sources.map((s) => map[s] ?? s).join(' / ');
}

export const MarketplacePane = React.memo(function MarketplacePane({
    onCloseSettings,
}: {
    onCloseSettings?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width } = useWindowDimensions();
    const zh = isChineseLanguage(getCurrentLanguage());
    const { loaded, loading, error, data, refresh } = useMarketplaceStore(true);

    const [kindTab, setKindTab] = React.useState<KindTab>('mcp');
    const [filterPill, setFilterPill] = React.useState<FilterPill>('all');
    const [query, setQuery] = React.useState('');
    const [busyItemId, setBusyItemId] = React.useState<string | null>(null);
    const [configItem, setConfigItem] = React.useState<MarketplaceItemView | null>(null);
    const [previewItem, setPreviewItem] = React.useState<MarketplaceItemView | null>(null);
    const [runWorkflowItem, setRunWorkflowItem] = React.useState<MarketplaceItemView | null>(null);
    const [showCustomCreator, setShowCustomCreator] = React.useState(false);

    const items = data?.items ?? [];
    const summary = data?.summary;
    const activeContextStats = React.useMemo(() => {
        const active = items.filter((i) => i.kind === 'context' && i.enabled);
        const tokens = active.reduce((sum, i) => sum + (i.estimatedTokens ?? estimateContextTokens(i.context?.content)), 0);
        return { count: active.length, tokens: summary?.contextEstimatedTokens ?? tokens };
    }, [items, summary?.contextEstimatedTokens]);

    const filteredItems = React.useMemo(() => {
        const q = query.trim().toLowerCase();
        return items.filter((item) => {
            if (item.kind !== kindTab) return false;
            if (filterPill === 'enabled' && !item.enabled) return false;
            if (filterPill === 'available' && item.enabled) return false;
            if (!q) return true;
            const hay = [
                item.id,
                item.name,
                item.nameEn,
                item.description,
                item.descriptionEn,
                item.mcp?.serverName,
                item.skill?.slug,
                item.workflow?.slashCommand,
                item.context?.slug,
            ].filter(Boolean).join(' ').toLowerCase();
            return hay.includes(q);
        });
    }, [items, kindTab, filterPill, query]);

    const handleToggle = async (item: MarketplaceItemView, nextEnabled: boolean) => {
        if (item.coreLocked) return;
        // If enabling an MCP that has missing required fields, jump straight into Config overlay.
        if (nextEnabled && item.kind === 'mcp' && item.missingRequiredFields.length > 0) {
            setConfigItem(item);
            return;
        }
        setBusyItemId(item.id);
        try {
            await updateMarketplaceSubscription(item.id, { enabled: nextEnabled });
            await refresh(true);
        } catch (err) {
            Modal.alert(zh ? '操作失败' : 'Error', err instanceof Error ? err.message : String(err));
        } finally {
            setBusyItemId(null);
        }
    };

    const handleDeleteCustom = async (item: MarketplaceItemView) => {
        const confirmed = await Modal.confirm(
            zh ? '删除自定义能力' : 'Delete Custom Capability',
            zh ? `确认删除「${item.name}」？此操作不可撤销。` : `Delete "${item.nameEn}"? This cannot be undone.`,
            { cancelText: zh ? '取消' : 'Cancel', confirmText: zh ? '删除' : 'Delete' },
        );
        if (!confirmed) return;
        setBusyItemId(item.id);
        try {
            await deletePersonalMarketplaceItem(item.id);
            await refresh(true);
        } catch (err) {
            Modal.alert(zh ? '删除失败' : 'Delete failed', err instanceof Error ? err.message : String(err));
        } finally {
            setBusyItemId(null);
        }
    };

    const handleInsertWorkflowPrompt = React.useCallback((prompt: string) => {
        const currentSessionId = storage.getState().currentViewingSessionId;
        if (currentSessionId) {
            useWorkspaceBus.getState().insertIntoComposer(currentSessionId, prompt);
            onCloseSettings?.();
        } else {
            Modal.alert(
                zh ? '已生成工作流指令' : 'Workflow Prompt Ready',
                zh ? '请先打开任意会话窗口，再从输入框或能力市场一键填入执行。' : 'Open a session first to insert the workflow prompt into the composer.',
            );
        }
    }, [onCloseSettings, zh]);

    const renderCard = (item: MarketplaceItemView) => {
        const busy = busyItemId === item.id;
        const isLocalDiscovered = item.scope === 'local';
        const hasFields = !isLocalDiscovered && (item.mcp?.fields?.length ?? 0) > 0;
        const canPreview = !isLocalDiscovered && (item.kind === 'skill' || item.kind === 'workflow' || item.kind === 'context');
        const canRun = !isLocalDiscovered && item.kind === 'workflow' && item.enabled;
        const canDelete = item.scope === 'personal';
        const localSourceText = formatLocalSources(item.localSources, zh);
        const iconName = (item.icon || 'extension-puzzle-outline') as keyof typeof Ionicons.glyphMap;
        const displayTitle = zh ? item.name : item.nameEn;
        const displayDesc = zh ? item.description : item.descriptionEn;
        const transportTag = item.kind === 'mcp' && item.mcp?.transport && item.mcp.transport !== 'builtin'
            ? item.mcp.transport.toUpperCase()
            : null;
        const skillSlugTag = item.kind === 'skill' && item.skill?.slug && item.skill.slug.toLowerCase() !== displayTitle.toLowerCase()
            ? item.skill.slug
            : null;
        const contextSlugTag = item.kind === 'context' && item.context?.slug && item.context.slug.toLowerCase() !== displayTitle.toLowerCase()
            ? item.context.slug
            : null;
        const contextTokens = item.kind === 'context'
            ? (item.estimatedTokens ?? estimateContextTokens(item.context?.content))
            : 0;
        const hasBadges = Boolean(
            item.installedLocally
            || item.scope === 'local'
            || item.scope === 'personal'
            || (item.enabled && item.missingRequiredFields.length > 0),
        );
        const hasActions = hasFields || canPreview || canRun || canDelete;

        return (
            <View
                key={item.id}
                testID={`marketplace-card-${item.id}`}
                style={{
                    width: '100%',
                    borderRadius: 13,
                    paddingHorizontal: 15,
                    paddingVertical: 13,
                    borderWidth: 1,
                    borderColor: item.enabled ? `${colors.brand}42` : theme.colors.divider,
                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.026)' : theme.colors.surfaceHigh,
                    gap: 10,
                }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                    {/* Left Icon Anchor */}
                    <View
                        style={{
                            width: 38,
                            height: 38,
                            borderRadius: 10,
                            flexShrink: 0,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: item.enabled ? `${colors.brand}18` : (theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)'),
                        }}
                    >
                        <Ionicons name={iconName} size={19} color={item.enabled ? colors.brand : theme.colors.textSecondary} />
                    </View>

                    {/* Right Structured Content Column */}
                    <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                        {/* Row 1: Full Title + Contextual Subtitle Tag + Right-Aligned Control */}
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                            <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                <Text style={{ fontSize: 14.5, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {displayTitle}
                                </Text>
                                {item.workflow ? (
                                    <View style={{ paddingHorizontal: 6.5, paddingVertical: 1.5, borderRadius: 6, backgroundColor: `${colors.brand}16` }}>
                                        <Text style={{ fontSize: 11.5, color: colors.brand, ...Typography.mono('semiBold') }}>
                                            /{item.workflow.slashCommand}
                                        </Text>
                                    </View>
                                ) : transportTag ? (
                                    <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 6, backgroundColor: theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.06)' }}>
                                        <Text style={{ fontSize: 10.5, color: theme.colors.textSecondary, ...Typography.mono('semiBold') }}>
                                            {transportTag}
                                        </Text>
                                    </View>
                                ) : skillSlugTag ? (
                                    <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 6, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)' }}>
                                        <Text style={{ fontSize: 10.5, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                            {skillSlugTag}
                                        </Text>
                                    </View>
                                ) : contextSlugTag ? (
                                    <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 6, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)' }}>
                                        <Text style={{ fontSize: 10.5, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                            {contextSlugTag}
                                        </Text>
                                    </View>
                                ) : null}
                                {item.kind === 'context' && contextTokens > 0 ? (
                                    <View
                                        testID={`marketplace-context-tokens-${item.id}`}
                                        style={{
                                            paddingHorizontal: 6.5,
                                            paddingVertical: 1.5,
                                            borderRadius: 6,
                                            backgroundColor: contextTokens > 1500
                                                ? 'rgba(217,119,6,0.14)'
                                                : (theme.dark ? 'rgba(59,130,246,0.16)' : 'rgba(37,99,235,0.1)'),
                                        }}
                                    >
                                        <Text
                                            style={{
                                                fontSize: 10.5,
                                                color: contextTokens > 1500 ? '#D97706' : colors.brand,
                                                ...Typography.mono('semiBold'),
                                            }}
                                        >
                                            {`~${contextTokens.toLocaleString()} tokens`}
                                        </Text>
                                    </View>
                                ) : null}
                            </View>

                            {/* Right-Aligned Toggle / Core / Local-Installed Control */}
                            <View style={{ flexShrink: 0, alignItems: 'flex-end', justifyContent: 'center', minWidth: 52 }}>
                                {busy ? (
                                    <ActivityIndicator size="small" color={colors.brand} />
                                ) : item.coreLocked ? (
                                    <View
                                        testID={`marketplace-core-badge-${item.id}`}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 3.5,
                                            paddingHorizontal: 8,
                                            paddingVertical: 4,
                                            borderRadius: 8,
                                            backgroundColor: theme.dark ? 'rgba(34,197,94,0.14)' : 'rgba(22,163,74,0.1)',
                                        }}
                                    >
                                        <Ionicons name="checkmark-circle" size={12.5} color="#16A34A" />
                                        <Text style={{ fontSize: 11.5, color: '#16A34A', ...Typography.default('semiBold') }}>
                                            {zh ? '核心内置' : 'Core'}
                                        </Text>
                                    </View>
                                ) : isLocalDiscovered ? (
                                    <View
                                        testID={`marketplace-local-badge-${item.id}`}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 3.5,
                                            paddingHorizontal: 8,
                                            paddingVertical: 4,
                                            borderRadius: 8,
                                            backgroundColor: theme.dark ? 'rgba(14,165,233,0.15)' : 'rgba(2,132,199,0.1)',
                                        }}
                                    >
                                        <Ionicons name="checkmark-circle" size={12.5} color={theme.dark ? '#38BDF8' : '#0284C7'} />
                                        <Text style={{ fontSize: 11.5, color: theme.dark ? '#38BDF8' : '#0284C7', ...Typography.default('semiBold') }}>
                                            {zh ? '已安装' : 'Installed'}
                                        </Text>
                                    </View>
                                ) : (
                                    <Switch
                                        testID={`marketplace-toggle-${item.id}`}
                                        value={item.enabled}
                                        onValueChange={(v) => void handleToggle(item, v)}
                                        disabled={busy}
                                    />
                                )}
                            </View>
                        </View>

                        {/* Row 2: Complete Readable Description (zero harsh truncation) */}
                        <Text style={{ fontSize: 12.5, lineHeight: 19, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {displayDesc}
                        </Text>

                        {/* Row 3: Status Badges (Left) + Action Buttons (Right) */}
                        {(hasBadges || hasActions) ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, paddingTop: 2 }}>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', flexShrink: 1 }}>
                                    {item.installedLocally ? (
                                        <View
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 4,
                                                paddingHorizontal: 7.5,
                                                paddingVertical: 2.5,
                                                borderRadius: 6,
                                                backgroundColor: theme.dark ? 'rgba(14,165,233,0.14)' : 'rgba(2,132,199,0.09)',
                                            }}
                                        >
                                            <Ionicons name="desktop-outline" size={11.5} color={theme.dark ? '#38BDF8' : '#0284C7'} />
                                            <Text style={{ fontSize: 11.5, color: theme.dark ? '#38BDF8' : '#0284C7' }}>
                                                {item.kind === 'mcp'
                                                    ? (zh ? `本机已配好${localSourceText ? ` · ${localSourceText}` : ''}` : `Configured Locally${localSourceText ? ` · ${localSourceText}` : ''}`)
                                                    : (zh ? `本机已安装${localSourceText ? ` · ${localSourceText}` : ''}` : `Installed Locally${localSourceText ? ` · ${localSourceText}` : ''}`)}
                                            </Text>
                                        </View>
                                    ) : null}
                                    {item.scope === 'local' ? (
                                        <View style={{ paddingHorizontal: 7.5, paddingVertical: 2.5, borderRadius: 6, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)' }}>
                                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                                {zh ? '本机发现' : 'Local Discovered'}
                                            </Text>
                                        </View>
                                    ) : item.scope === 'personal' ? (
                                        <View style={{ paddingHorizontal: 7.5, paddingVertical: 2.5, borderRadius: 6, backgroundColor: `${colors.brand}16` }}>
                                            <Text style={{ fontSize: 11.5, color: colors.brand }}>{zh ? '个人自定义' : 'Personal'}</Text>
                                        </View>
                                    ) : null}
                                    {item.enabled && item.missingRequiredFields.length > 0 ? (
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7.5, paddingVertical: 2.5, borderRadius: 6, backgroundColor: 'rgba(217,119,6,0.14)' }}>
                                            <Ionicons name="alert-circle-outline" size={11.5} color="#D97706" />
                                            <Text style={{ fontSize: 11.5, color: '#D97706' }}>{zh ? '待填写配置' : 'Config Required'}</Text>
                                        </View>
                                    ) : null}
                                </View>

                                {hasActions ? (
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 'auto' as any }}>
                                        {canDelete ? (
                                            <Pressable
                                                onPress={() => void handleDeleteCustom(item)}
                                                style={{
                                                    flexDirection: 'row',
                                                    alignItems: 'center',
                                                    gap: 4,
                                                    paddingHorizontal: 8,
                                                    paddingVertical: 4.5,
                                                    borderRadius: 8,
                                                }}
                                            >
                                                <Ionicons name="trash-outline" size={13} color="#DC2626" />
                                                <Text style={{ fontSize: 12, color: '#DC2626' }}>{zh ? '删除' : 'Delete'}</Text>
                                            </Pressable>
                                        ) : null}
                                        {canPreview ? (
                                            <Pressable
                                                onPress={() => setPreviewItem(item)}
                                                style={{
                                                    flexDirection: 'row',
                                                    alignItems: 'center',
                                                    gap: 4,
                                                    paddingHorizontal: 9.5,
                                                    paddingVertical: 4.5,
                                                    borderRadius: 8,
                                                    borderWidth: 1,
                                                    borderColor: theme.colors.divider,
                                                }}
                                            >
                                                <Ionicons name="eye-outline" size={13} color={theme.colors.textSecondary} />
                                                <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                                    {zh ? '查看' : 'View'}
                                                </Text>
                                            </Pressable>
                                        ) : null}
                                        {hasFields ? (
                                            <Pressable
                                                testID={`marketplace-config-${item.id}`}
                                                onPress={() => setConfigItem(item)}
                                                style={{
                                                    flexDirection: 'row',
                                                    alignItems: 'center',
                                                    gap: 4,
                                                    paddingHorizontal: 9.5,
                                                    paddingVertical: 4.5,
                                                    borderRadius: 8,
                                                    borderWidth: 1,
                                                    borderColor: theme.colors.divider,
                                                    backgroundColor: theme.colors.surface,
                                                }}
                                            >
                                                <Ionicons name="settings-outline" size={13} color={theme.colors.text} />
                                                <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                    {item.installedLocally
                                                        ? (zh ? '云端覆盖' : 'Cloud Override')
                                                        : (zh ? '配置凭据' : 'Configure')}
                                                </Text>
                                            </Pressable>
                                        ) : null}
                                        {canRun ? (
                                            <Pressable
                                                testID={`marketplace-run-${item.id}`}
                                                onPress={() => setRunWorkflowItem(item)}
                                                style={{
                                                    flexDirection: 'row',
                                                    alignItems: 'center',
                                                    gap: 4,
                                                    paddingHorizontal: 10.5,
                                                    paddingVertical: 4.5,
                                                    borderRadius: 8,
                                                    backgroundColor: colors.brand,
                                                }}
                                            >
                                                <Ionicons name="play" size={11.5} color="#FFFFFF" />
                                                <Text style={{ fontSize: 12, color: '#FFFFFF', ...Typography.default('semiBold') }}>
                                                    {zh ? '运行' : 'Run'}
                                                </Text>
                                            </Pressable>
                                        ) : null}
                                    </View>
                                ) : null}
                            </View>
                        ) : null}
                    </View>
                </View>
            </View>
        );
    };

    const isCompact = width < 680;

    const kindTabsNode = (
        <SegmentedTabs
            compact
            testID="marketplace-kind-tabs"
            idPrefix="marketplace-kind"
            selected={kindTab}
            onSelect={setKindTab}
            items={[
                { value: 'mcp', label: 'MCP' },
                { value: 'skill', label: 'Skills' },
                { value: 'workflow', label: 'Workflows' },
                { value: 'context', label: zh ? '固定上下文' : 'Contexts' },
            ]}
        />
    );

    const searchBoxNode = (
        <View
            style={{
                flex: isCompact ? undefined : 1,
                minWidth: isCompact ? undefined : 160,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingHorizontal: 10,
                height: isCompact ? 36 : 38,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.divider,
                backgroundColor: theme.dark ? 'rgba(255,255,255,0.035)' : theme.colors.surface,
            }}
        >
            <Ionicons name="search-outline" size={14.5} color={colors.tertiary} />
            <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={zh ? '搜索钉钉、云效、Skill、/工作流或固定上下文…' : 'Search MCPs, Skills, Workflows, Contexts…'}
                placeholderTextColor={colors.tertiary}
                autoCapitalize="none"
                autoCorrect={false}
                style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 13,
                    color: theme.colors.text,
                    ...Typography.default(),
                    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
                }}
            />
            {query.length > 0 ? (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={zh ? '清空搜索' : 'Clear search'}
                    onPress={() => setQuery('')}
                    style={{ padding: 2 }}
                >
                    <Ionicons name="close-circle" size={15} color={colors.tertiary} />
                </Pressable>
            ) : null}
        </View>
    );

    const filterPillsItems: Array<{ key: FilterPill; label: string }> = [
        { key: 'all', label: zh ? '全部状态' : 'All Status' },
        { key: 'enabled', label: zh ? '已开启' : 'Enabled' },
        { key: 'available', label: zh ? '未开启' : 'Available' },
    ];

    const summaryAndActionsNode = (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 1 }}>
                {summary ? (
                    <Text style={{ fontSize: isCompact ? 11.5 : 12.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {zh
                            ? `MCP ${summary.mcpActive}/${summary.mcpTotal} · Skills ${summary.skillActive}/${summary.skillTotal} · Workflows ${summary.workflowActive}/${summary.workflowTotal} · 上下文 ${summary.contextActive ?? 0}/${summary.contextTotal ?? 0}`
                            : `MCP ${summary.mcpActive}/${summary.mcpTotal} · Skills ${summary.skillActive}/${summary.skillTotal} · Workflows ${summary.workflowActive}/${summary.workflowTotal} · Contexts ${summary.contextActive ?? 0}/${summary.contextTotal ?? 0}`}
                    </Text>
                ) : null}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Pressable
                    testID="marketplace-add-custom-button"
                    onPress={() => setShowCustomCreator(true)}
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4.5,
                        paddingHorizontal: isCompact ? 10 : 11,
                        paddingVertical: isCompact ? 4.5 : 5.5,
                        borderRadius: 9,
                        backgroundColor: colors.brand,
                    }}
                >
                    <Ionicons name="add" size={14.5} color="#FFFFFF" />
                    <Text style={{ fontSize: 12, color: '#FFFFFF', ...Typography.default('semiBold') }}>
                        {zh ? '自定义添加' : 'Add Custom'}
                    </Text>
                </Pressable>
            </View>
        </View>
    );

    const renderFilterPill = (pill: { key: FilterPill; label: string }) => {
        const active = filterPill === pill.key;
        return (
            <Pressable
                key={pill.key}
                interaction="none"
                onPress={() => setFilterPill(pill.key)}
                style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 999,
                    backgroundColor: active ? (theme.dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.08)') : 'transparent',
                }}
            >
                <Text style={{ fontSize: 12, color: active ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                    {pill.label}
                </Text>
            </Pressable>
        );
    };

    return (
        <View style={{ flex: 1, minHeight: 0 }} testID="marketplace-pane">
            {isCompact ? (
                /* Mobile / Narrow: pin ONLY slim single-row category tabs (~42px) so list body gets maximum height */
                <View
                    testID="marketplace-compact-tabs-bar"
                    style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderBottomWidth: 1,
                        borderBottomColor: theme.colors.divider,
                    }}
                >
                    {kindTabsNode}
                </View>
            ) : (
                /* Desktop / Wide: full sticky controls header */
                <View
                    testID="marketplace-sticky-controls"
                    style={{
                        paddingHorizontal: 16,
                        paddingTop: 12,
                        paddingBottom: 10,
                        gap: 10,
                        borderBottomWidth: 1,
                        borderBottomColor: theme.colors.divider,
                    }}
                >
                    {summaryAndActionsNode}

                    {/* Kind Tabs (fixed equal-width SegmentedTabs — zero layout shift) + Search */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <View style={{ width: 384, flexShrink: 0 }}>
                            {kindTabsNode}
                        </View>
                        {searchBoxNode}
                    </View>

                    {/* Status Filter Pills */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        {filterPillsItems.map(renderFilterPill)}
                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, marginLeft: 'auto' as any }}>
                            {zh ? '修改后新会话自动生效' : 'Applies automatically on new sessions'}
                        </Text>
                    </View>
                </View>
            )}

            {/* Body */}
            <ScrollView
                testID="marketplace-scroll-body"
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: isCompact ? 12 : 16, gap: isCompact ? 10 : 12 }}
                keyboardShouldPersistTaps="handled"
            >
                {isCompact ? (
                    <View
                        testID="marketplace-scroll-controls"
                        style={{
                            gap: 8,
                            paddingBottom: 6,
                            borderBottomWidth: 1,
                            borderBottomColor: theme.colors.divider,
                        }}
                    >
                        {summaryAndActionsNode}
                        {searchBoxNode}
                        <ScrollView
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                        >
                            {filterPillsItems.map(renderFilterPill)}
                        </ScrollView>
                    </View>
                ) : null}
                {kindTab === 'context' ? (
                    <View
                        testID="marketplace-context-budget-strip"
                        style={{
                            borderRadius: 11,
                            paddingHorizontal: 12,
                            paddingVertical: 9,
                            borderWidth: 1,
                            borderColor: activeContextStats.tokens > 4000
                                ? 'rgba(217,119,6,0.35)'
                                : `${colors.brand}36`,
                            backgroundColor: activeContextStats.tokens > 4000
                                ? 'rgba(217,119,6,0.09)'
                                : `${colors.brand}0E`,
                            gap: 4,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                                <Ionicons name="speedometer-outline" size={14} color={activeContextStats.tokens > 4000 ? '#D97706' : colors.brand} />
                                <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh
                                        ? `已开启 ${activeContextStats.count} 项固定上下文 · 预计每次会话注入约 ~${activeContextStats.tokens.toLocaleString()} tokens`
                                        : `${activeContextStats.count} active pinned contexts · est. ~${activeContextStats.tokens.toLocaleString()} tokens per session`}
                                </Text>
                            </View>
                        </View>
                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, lineHeight: 17 }}>
                            {zh
                                ? '按需开关内置或自定义固定上下文，点击右上角「自定义添加」即可沉淀你的长期规则与背景信息。'
                                : 'Toggle built-in or custom pinned contexts, or click Add Custom to save persistent rules and background context.'}
                        </Text>
                    </View>
                ) : null}

                {loading && !loaded ? (
                    <View style={{ paddingVertical: 40, alignItems: 'center', gap: 8 }}>
                        <ActivityIndicator size="small" color={colors.brand} />
                        <Text style={{ fontSize: 13, color: theme.colors.textSecondary }}>
                            {zh ? '正在加载能力市场…' : 'Loading Marketplace…'}
                        </Text>
                    </View>
                ) : error && !loaded ? (
                    <View style={{ paddingVertical: 32, alignItems: 'center', gap: 10 }}>
                        <Text style={{ fontSize: 13, color: '#DC2626' }}>{error}</Text>
                        <Pressable
                            onPress={() => void refresh(true)}
                            style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 9, backgroundColor: colors.brand }}
                        >
                            <Text style={{ fontSize: 12.5, color: '#FFFFFF', ...Typography.default('semiBold') }}>
                                {zh ? '重试' : 'Retry'}
                            </Text>
                        </Pressable>
                    </View>
                ) : filteredItems.length === 0 ? (
                    <View style={{ paddingVertical: 36, alignItems: 'center' }}>
                        <Text style={{ fontSize: 13, color: theme.colors.textSecondary }}>
                            {zh ? '没有匹配的能力项，试试切换分类或自定义添加。' : 'No matching capabilities found.'}
                        </Text>
                    </View>
                ) : (
                    <View style={{ gap: 9 }}>
                        {filteredItems.map(renderCard)}
                    </View>
                )}

                {isCompact ? (
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, textAlign: 'center', paddingTop: 4, paddingBottom: 2 }}>
                        {zh ? '修改后新会话自动生效' : 'Applies automatically on new sessions'}
                    </Text>
                ) : null}
            </ScrollView>

            <ItemConfigOverlay
                item={configItem}
                onClose={() => setConfigItem(null)}
                onSaved={() => refresh(true)}
            />
            <CustomExtensionOverlay
                visible={showCustomCreator}
                defaultKind={kindTab}
                onClose={() => setShowCustomCreator(false)}
                onCreated={() => refresh(true)}
            />
            <WorkflowRunOverlay
                item={runWorkflowItem}
                onClose={() => setRunWorkflowItem(null)}
                onInsertPrompt={handleInsertWorkflowPrompt}
            />
            <ItemPreviewOverlay
                item={previewItem}
                onClose={() => setPreviewItem(null)}
            />
        </View>
    );
});
