import * as React from 'react';
import {
    ActivityIndicator,
    Linking,
    Platform,
    ScrollView,
    StyleSheet,
    TextInput,
    View,
    useWindowDimensions,
} from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { YulorIcon } from '../YulorIcon';
import { SmoothCollapsible } from '../SmoothCollapsible';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { storage } from '@/sync/storage';
import { useWorkspaceBus } from '../workspaceBusStore';
import { lmcColors } from '../lmcColors';
import { touchTarget, uiFont, uiHeight, uiRadius, uiSpace, uiTones, uiStableGutter, uiSettingsFont } from '@/components/ui/tokens';
import {
    deleteAdminMarketplaceItem,
    deletePersonalMarketplaceItem,
    estimateContextTokens,
    probeMarketplaceMcp,
    setAdminMarketplaceAudience,
    setAdminMarketplacePolicy,
    updateMarketplaceSubscription,
    useMarketplaceStore,
    type MarketplaceAudience,
    type MarketplaceItemView,
    type MarketplaceKind,
    type MarketplaceMcpProbeResult,
    type MarketplacePolicy,
} from '@/sync/apiMarketplace';
import { MarketplaceSquircleIcon } from './MarketplaceSquircleIcon';
import { MarketplaceAudienceModal, useMarketplaceAudienceOptions } from './MarketplaceAudienceModal';
import { formatAudienceBadge, isOutsideAudience, normalizeMarketplaceAudience } from './marketplaceAudience';
import { CommunityCardMeta, CommunityReviewQueue, CommunitySortRow, CommunityTitleBadge } from './MarketplaceCommunity';
import { canSubscribeCommunityItem, pendingCommunityItems, sortCommunityItems, type CommunitySort } from '@/sync/marketplaceCommunity';
import {
    CustomExtensionOverlay,
    InstalledOverviewOverlay,
    ItemConfigOverlay,
    ItemDetailOverlay,
    ItemPreviewOverlay,
    ManagedSecretsOverlay,
    WorkflowRunOverlay,
} from './MarketplaceOverlay';
import { VersionPill } from './MarketplaceEditOverlay';
import { MarketplaceVersionHistoryModal } from './MarketplaceVersionHistoryModal';
import { useMcpOAuth } from './McpOAuth';
import { ContextOffloadSuggestion } from './ContextOffload';
import { isLongAlwaysOn, offloadStats } from './contextInjection';
import { canAuthorize, describeOAuth } from './marketplaceOAuth';
import { editTarget, hasVersionHistory, resolveEditSource } from './marketplaceVersions';
import { SettingsSegmentedControl } from './settingsPrimitives';
import { ConfigSyncNote, resolveConfigSyncState, type ConfigChange } from './ConfigSyncNote';
import { useTabPanel } from '@/hooks/useTabPanel';
import { formatContextChars, resolveContextBudget } from '@/sync/contextBudget';

type KindTab = MarketplaceKind;
type FilterPill = 'all' | 'enabled' | 'available' | 'locked' | 'community';

const KIND_ORDER: readonly KindTab[] = ['mcp', 'skill', 'workflow', 'context'];

/** Probes run at most this many at a time ("Test all MCPs"). */
const PROBE_CONCURRENCY = 3;

type ProbeState = { loading: boolean; result?: MarketplaceMcpProbeResult; error?: string };
type ProbeTone = 'ok' | 'neutral' | 'warn' | 'danger';

/** Pill label + tone for a probe outcome; a thrown request error counts as unreachable. */
function describeProbe(state: ProbeState, zh: boolean): { label: string; tone: ProbeTone } | null {
    if (state.loading && !state.result && !state.error) return null;
    const result = state.result;
    if (!result) {
        return state.error ? { label: zh ? '无法连接' : 'Unreachable', tone: 'danger' } : null;
    }
    const http = result.httpStatus ? ` ${result.httpStatus}` : '';
    switch (result.status) {
        case 'healthy': {
            const parts = [zh ? '已连通' : 'Connected'];
            if (result.toolsCount != null) parts.push(zh ? `${result.toolsCount} 工具` : `${result.toolsCount} tools`);
            parts.push(`${Math.max(0, Math.round(result.latencyMs))}ms`);
            return { label: parts.join(' · '), tone: 'ok' };
        }
        case 'configured_local':
            return { label: zh ? '宿主机就绪' : 'Host ready', tone: 'neutral' };
        case 'not_configured':
            return { label: zh ? '待配置' : 'Needs config', tone: 'warn' };
        case 'oauth_required':
            return { label: zh ? '需要 OAuth 授权' : 'OAuth required', tone: 'warn' };
        case 'auth_failed':
            return { label: `${zh ? '鉴权失败' : 'Auth failed'}${http}`, tone: 'danger' };
        case 'bad_request':
            return { label: `${zh ? '握手异常' : 'Handshake error'}${http}`, tone: 'danger' };
        case 'timeout':
            return { label: zh ? '连接超时' : 'Timed out', tone: 'danger' };
        default:
            return { label: zh ? '无法连接' : 'Unreachable', tone: 'danger' };
    }
}

function probeHintText(state: ProbeState, zh: boolean): string | null {
    const result = state.result;
    if (!result) return state.error ?? null;
    if (result.ok && result.status === 'healthy') return null;
    // The server writes this hint in Chinese only.
    if (result.status === 'oauth_required' && !zh) return 'This MCP signs in with OAuth 2.0. Authorize once to connect.';
    if (result.hint) return result.hint;
    return result.missingFields?.length ? result.missingFields.join(', ') : null;
}

function PersonLockGlyph({ color }: { color: string }) {
    return (
        <Svg viewBox="0 0 20 20" width={17} height={17} fill="none">
            <Circle cx="8.2" cy="6.6" r="2.7" stroke={color} strokeWidth="1.55" />
            <Path d="M3.5 15.8c.5-2.5 2.4-3.8 4.7-3.8 1.2 0 2.3.3 3.1.9" stroke={color} strokeWidth="1.55" strokeLinecap="round" />
            <Rect x="12.6" y="12.5" width="4.4" height="3.8" rx="0.9" stroke={color} strokeWidth="1.5" />
            <Path d="M13.6 12.5v-1a1.2 1.2 0 1 1 2.4 0v1" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
        </Svg>
    );
}

function compactTileName(item: MarketplaceItemView, zh: boolean): string {
    if (item.kind === 'workflow' && item.workflow?.slashCommand) {
        return `/${item.workflow.slashCommand}`;
    }
    const raw = zh ? item.name : item.nameEn;
    const cleaned = raw
        .replace(/^Yulor\s+/i, '')
        .replace(/\s*\([^)]*\)\s*/g, '')
        .trim();
    return cleaned || raw;
}

function formatCompactTokens(tokens: number): string {
    if (tokens >= 1000) return `~${(tokens / 1000).toFixed(1)}k tok`;
    return `~${tokens} tok`;
}

function canProbeMcp(item: MarketplaceItemView): boolean {
    return item.kind === 'mcp'
        && item.enabled
        && item.scope !== 'local'
        && item.policy !== 'disabled'
        && item.lockReason !== 'admin_grant_required';
}

function readActiveAccountScope(): string {
    return storage.getState?.()?.profile?.id ?? '';
}

function useActiveAccountScope(): string {
    if (typeof storage === 'function') {
        return storage((s) => s.profile?.id ?? '');
    }
    return readActiveAccountScope();
}

function safeExternalDocsUrl(raw: string | null | undefined): string | null {
    if (!raw || typeof raw !== 'string') return null;
    try {
        const parsed = new URL(raw.trim());
        return parsed.protocol === 'https:' ? parsed.toString() : null;
    } catch {
        return null;
    }
}

function externalDocsLabel(url: string, zh: boolean): string {
    try {
        const host = new URL(url).hostname.toLowerCase();
        if (host.endsWith('dingtalk.com')) return zh ? '钉钉开放平台' : 'DingTalk Open';
        if (host.endsWith('aliyun.com')) return zh ? '云效控制台' : 'Yunxiao';
        if (host.endsWith('github.com')) return 'GitHub';
        if (host.endsWith('figma.com')) return 'Figma';
    } catch {
        // fall through
    }
    return zh ? '开放平台' : 'Docs';
}

function openExternalDocsUrl(url: string): void {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(url, '_blank', 'noopener,noreferrer');
        return;
    }
    void Linking.openURL(url).catch(() => {});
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
    const { loaded, loading, error, data, mcpRevision, refresh } = useMarketplaceStore(false);
    React.useEffect(() => {
        void refresh(true);
    }, [refresh]);

    const kindTabs = useTabPanel<KindTab>('mcp', KIND_ORDER);
    const kindTab = kindTabs.tab;
    const [filterPill, setFilterPill] = React.useState<FilterPill>('all');
    const [query, setQuery] = React.useState('');
    const [communitySort, setCommunitySort] = React.useState<CommunitySort>('used');
    const [adminMode, setAdminMode] = React.useState(false);
    const [busyItemId, setBusyItemId] = React.useState<string | null>(null);
    const [detailItemId, setDetailItemId] = React.useState<string | null>(null);
    const [configItem, setConfigItem] = React.useState<MarketplaceItemView | null>(null);
    const [previewItem, setPreviewItem] = React.useState<MarketplaceItemView | null>(null);
    const [runWorkflowItem, setRunWorkflowItem] = React.useState<MarketplaceItemView | null>(null);
    const [showCustomCreator, setShowCustomCreator] = React.useState(false);
    // Kept as opened, so a refresh in the background cannot reset a half-written edit.
    const [editing, setEditing] = React.useState<{ source: MarketplaceItemView; openedFrom: string; offload?: boolean } | null>(null);
    const [versionsItemId, setVersionsItemId] = React.useState<string | null>(null);
    const [audienceItemId, setAudienceItemId] = React.useState<string | null>(null);
    const [showSecretsModal, setShowSecretsModal] = React.useState(false);
    const [showInstalledModal, setShowInstalledModal] = React.useState(false);
    const [localChange, setLocalChange] = React.useState<ConfigChange | null>(null);
    const noteChange = React.useCallback((kind: MarketplaceKind | undefined) => {
        setLocalChange((prev) => (prev === 'tools' || kind === 'mcp' ? 'tools' : 'other'));
    }, []);
    const [refreshingSession, setRefreshingSession] = React.useState(false);
    const [probesState, setProbesState] = React.useState<{ scope: string; byId: Record<string, ProbeState> }>(() => ({
        scope: readActiveAccountScope(),
        byId: {},
    }));
    const [probingAll, setProbingAll] = React.useState(false);
    // Probe results belong strictly to one account and one saved configuration.
    // Subscribe reactively to profile.id and scope-gate render reads so switching
    // accounts never flashes or leaks another account's probe badges.
    const accountScope = useActiveAccountScope();
    const audienceOptions = useMarketplaceAudienceOptions(accountScope);
    const probeTokensRef = React.useRef<Record<string, number>>({});
    const probeInflightRef = React.useRef<Record<string, Promise<void>>>({});
    const probeAllRunRef = React.useRef(0);
    const mountedRef = React.useRef(true);
    const lastScopeRef = React.useRef(accountScope);

    // Synchronously invalidate tokens & in-flight map on account switch so
    // any settling response from the previous account is immediately rejected.
    if (lastScopeRef.current !== accountScope) {
        lastScopeRef.current = accountScope;
        probeAllRunRef.current += 1;
        for (const id of Object.keys(probeTokensRef.current)) probeTokensRef.current[id] += 1;
        probeInflightRef.current = {};
    }

    const probes = probesState.scope === accountScope ? probesState.byId : {};

    const invalidateAllProbes = React.useCallback(() => {
        const activeScope = readActiveAccountScope();
        probeAllRunRef.current += 1;
        for (const id of Object.keys(probeTokensRef.current)) probeTokensRef.current[id] += 1;
        probeInflightRef.current = {};
        setProbesState({ scope: activeScope, byId: {} });
        setProbingAll(false);
    }, []);

    const clearProbe = React.useCallback((itemId: string) => {
        probeTokensRef.current[itemId] = (probeTokensRef.current[itemId] ?? 0) + 1;
        delete probeInflightRef.current[itemId];
        setProbesState((prev) => {
            if (!(itemId in prev.byId)) return prev;
            const nextById = { ...prev.byId };
            delete nextById[itemId];
            return { scope: prev.scope, byId: nextById };
        });
    }, []);

    React.useEffect(() => {
        if (probesState.scope !== accountScope) {
            setProbesState({ scope: accountScope, byId: {} });
            setProbingAll(false);
        }
    }, [accountScope, probesState.scope]);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            probeAllRunRef.current += 1;
            for (const id of Object.keys(probeTokensRef.current)) probeTokensRef.current[id] += 1;
        };
    }, []);

    const runProbe = React.useCallback((itemId: string): Promise<void> => {
        const existing = probeInflightRef.current[itemId];
        if (existing) return existing;
        const startScope = readActiveAccountScope();
        const token = (probeTokensRef.current[itemId] ?? 0) + 1;
        probeTokensRef.current[itemId] = token;
        const isCurrent = () =>
            mountedRef.current
            && probeTokensRef.current[itemId] === token
            && lastScopeRef.current === startScope
            && readActiveAccountScope() === startScope;
        setProbesState((prev) => {
            const base = prev.scope === startScope ? prev.byId : {};
            return {
                scope: startScope,
                byId: { ...base, [itemId]: { loading: true, result: base[itemId]?.result } },
            };
        });
        const job = (async () => {
            try {
                const result = await probeMarketplaceMcp(itemId);
                if (isCurrent()) {
                    setProbesState((prev) => ({
                        scope: startScope,
                        byId: { ...(prev.scope === startScope ? prev.byId : {}), [itemId]: { loading: false, result } },
                    }));
                }
            } catch (err) {
                if (isCurrent()) {
                    setProbesState((prev) => ({
                        scope: startScope,
                        byId: {
                            ...(prev.scope === startScope ? prev.byId : {}),
                            [itemId]: { loading: false, error: err instanceof Error ? err.message : String(err) },
                        },
                    }));
                }
            } finally {
                if (probeTokensRef.current[itemId] === token) delete probeInflightRef.current[itemId];
            }
        })();
        probeInflightRef.current[itemId] = job;
        return job;
    }, []);

    const oauth = useMcpOAuth({
        zh,
        // A new grant changes what the server can reach, so the old probe says nothing now.
        onConnected: async (itemId) => {
            clearProbe(itemId);
            noteChange('mcp');
            await refresh(true);
            void runProbe(itemId);
        },
        onDisconnected: async (itemId) => {
            clearProbe(itemId);
            noteChange('mcp');
            await refresh(true);
        },
        onNeedsAttention: setDetailItemId,
    });

    const isCompact = width < 680;
    const items = data?.items ?? [];
    const managedSecrets = data?.managedSecrets ?? [];
    const isAdmin = Boolean(data?.isAdmin);
    const summary = data?.summary;

    const detailItem = React.useMemo(
        () => (detailItemId ? items.find((i) => i.id === detailItemId) ?? null : null),
        [detailItemId, items],
    );
    const versionsItem = versionsItemId ? items.find((item) => item.id === versionsItemId) ?? null : null;
    const startEditing = (item: MarketplaceItemView, offload = false) => setEditing({ source: resolveEditSource(item, items), openedFrom: item.id, offload });
    const audienceItem = audienceItemId ? items.find((item) => item.id === audienceItemId) ?? null : null;

    const visibleItemsAllKinds = React.useMemo(
        () => items.filter((item) => adminMode || (item.policy !== 'disabled' && item.id !== 'nowledge-mem')),
        [items, adminMode],
    );
    // Shared MCPs waiting for review, whatever tab is open; only managers receive them.
    const pendingReviewItems = React.useMemo(() => (isAdmin ? pendingCommunityItems(items) : []), [isAdmin, items]);

    const enabledItems = React.useMemo(() => {
        const list = visibleItemsAllKinds.filter((item) => item.enabled);
        const priority = (item: MarketplaceItemView) => {
            if (item.kind === 'mcp' && item.scope === 'team') return 0;
            if (item.kind === 'mcp' && item.category !== 'core') return 1;
            if (item.kind === 'mcp') return 2;
            if (item.kind === 'workflow') return 3;
            if (item.kind === 'skill' && item.scope === 'team') return 4;
            if (item.kind === 'skill') return 5;
            if (item.kind === 'context' && item.scope === 'team') return 6;
            return 7;
        };
        return [...list].sort((a, b) => priority(a) - priority(b));
    }, [visibleItemsAllKinds]);

    const kindCounts = React.useMemo(() => {
        const counts: Record<KindTab, number> = { mcp: 0, skill: 0, workflow: 0, context: 0 };
        for (const item of visibleItemsAllKinds) {
            counts[item.kind] += 1;
        }
        return counts;
    }, [visibleItemsAllKinds]);

    const activeContextStats = React.useMemo(() => {
        const active = items.filter((i) => i.kind === 'context' && i.enabled && i.policy !== 'disabled');
        const tokens = active.reduce((sum, i) => sum + (i.estimatedTokens ?? estimateContextTokens(i.context?.content)), 0);
        return { count: active.length, tokens: summary?.contextEstimatedTokens ?? tokens };
    }, [items, summary?.contextEstimatedTokens]);

    const contextBudget = React.useMemo(() => resolveContextBudget(summary), [summary]);
    const showBudgetUsage = kindTab === 'context' && contextBudget !== null && contextBudget.nearLimit && contextBudget.limit > 0;
    const stripGap = isCompact ? 8 : 10;
    // The longest context this account could move behind an index, offered only once the budget is felt.
    const offloadCandidate = kindTab === 'context' && (activeContextStats.tokens > 4000 || contextBudget?.nearLimit || contextBudget?.truncated)
        ? items
            .filter((i) => i.enabled && i.policy !== 'disabled' && isLongAlwaysOn(i) && editTarget(i))
            .sort((a, b) => (b.context?.content.length ?? 0) - (a.context?.content.length ?? 0))[0]
        : undefined;

    const kindSummary = React.useMemo(() => {
        const kindItems = visibleItemsAllKinds.filter((i) => i.kind === kindTab);
        const enabledCount = kindItems.filter((i) => i.enabled).length;
        const totalCount = kindItems.length;
        if (kindTab === 'context') {
            return {
                icon: 'gauge' as const,
                warn: activeContextStats.tokens > 4000,
                testID: 'marketplace-context-budget-strip',
                text: zh
                    ? `已开启 ${activeContextStats.count} 项 · 约 ~${activeContextStats.tokens.toLocaleString()} tokens · 修改后下一轮对话自动生效`
                    : `${activeContextStats.count} pinned · ~${activeContextStats.tokens.toLocaleString()} tokens · Changes apply on next turn`,
            };
        }
        if (kindTab === 'mcp') {
            const pendingConfig = kindItems.filter((i) => i.enabled && i.missingRequiredFields.length > 0).length;
            return {
                icon: 'blocks-plus' as const,
                warn: pendingConfig > 0,
                testID: 'marketplace-kind-summary-strip',
                text: pendingConfig > 0
                    ? (zh
                        ? `已开启 ${enabledCount} / ${totalCount} 项 MCP · ${pendingConfig} 项待补全配置`
                        : `${enabledCount} / ${totalCount} MCPs active · ${pendingConfig} need setup`)
                    : (zh
                        ? `已开启 ${enabledCount} / ${totalCount} 项 MCP · 修改后在下一条消息前自动同步`
                        : `${enabledCount} / ${totalCount} MCPs active · Changes sync before next message`),
            };
        }
        if (kindTab === 'skill') {
            return {
                icon: 'sparkles' as const,
                warn: false,
                testID: 'marketplace-kind-summary-strip',
                text: zh
                    ? `已开启 ${enabledCount} / ${totalCount} 项技能 · 修改后下一轮对话自动生效`
                    : `${enabledCount} / ${totalCount} skills active · Changes apply on next turn`,
            };
        }
        return {
            icon: 'zap' as const,
            warn: false,
            testID: 'marketplace-kind-summary-strip',
            text: zh
                ? `已开启 ${enabledCount} / ${totalCount} 项工作流 · 输入 / 触发 · 修改后下一轮对话自动生效`
                : `${enabledCount} / ${totalCount} workflows active · Type / to run · Changes apply on next turn`,
        };
    }, [visibleItemsAllKinds, kindTab, activeContextStats, zh]);

    const hasLockedInCurrentTab = React.useMemo(
        () => visibleItemsAllKinds.some((i) => i.kind === kindTab && i.locked),
        [visibleItemsAllKinds, kindTab],
    );

    const filteredItems = React.useMemo(() => {
        const q = query.trim().toLowerCase();
        const matched = visibleItemsAllKinds.filter((item) => {
            if (item.kind !== kindTab) return false;
            if (filterPill === 'locked' && !item.locked) return false;
            if (filterPill === 'enabled' && !item.enabled) return false;
            if (filterPill === 'available' && (item.enabled || item.locked)) return false;
            if (filterPill === 'community' && item.scope !== 'community') return false;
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
                item.community?.authorName,
                item.community?.authorDepartment,
            ].filter(Boolean).join(' ').toLowerCase();
            return hay.includes(q);
        });
        if (filterPill === 'community') return sortCommunityItems(matched, communitySort);
        // Surface team-curated capabilities first within each tab so newly published
        // company MCPs, Skills, Workflows, and Pinned Contexts are immediately visible.
        return [...matched].sort((a, b) => {
            const aTeam = a.scope === 'team' ? 0 : 1;
            const bTeam = b.scope === 'team' ? 0 : 1;
            return aTeam - bTeam;
        });
    }, [visibleItemsAllKinds, kindTab, filterPill, query, communitySort]);

    const enabledMcpIds = React.useMemo(
        () => visibleItemsAllKinds.filter(canProbeMcp).map((item) => item.id),
        [visibleItemsAllKinds],
    );

    const handleProbeAll = React.useCallback(async () => {
        if (probingAll || enabledMcpIds.length === 0) return;
        const run = probeAllRunRef.current + 1;
        probeAllRunRef.current = run;
        setProbingAll(true);
        const queue = [...enabledMcpIds];
        const worker = async () => {
            while (queue.length > 0 && probeAllRunRef.current === run && mountedRef.current) {
                const id = queue.shift()!;
                await runProbe(id);
            }
        };
        await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, queue.length) }, worker));
        if (probeAllRunRef.current === run && mountedRef.current) setProbingAll(false);
    }, [enabledMcpIds, probingAll, runProbe]);

    const handleToggle = React.useCallback(async (item: MarketplaceItemView, nextEnabled: boolean) => {
        if (item.locked) return;
        // An author's own shared copy, or one still in review, cannot be switched on from here.
        if (item.scope === 'community' && nextEnabled && !canSubscribeCommunityItem(item)) return;
        if (nextEnabled && item.kind === 'mcp' && item.missingRequiredFields.length > 0) {
            setDetailItemId(null);
            setConfigItem(item);
            return;
        }
        setBusyItemId(item.id);
        try {
            await updateMarketplaceSubscription(item.id, { enabled: nextEnabled });
            clearProbe(item.id);
            noteChange(item.kind);
            await refresh(true);
        } catch (err) {
            Modal.alert(zh ? '操作失败' : 'Error', err instanceof Error ? err.message : String(err));
        } finally {
            setBusyItemId(null);
        }
    }, [clearProbe, refresh, zh]);

    const handlePolicyChange = React.useCallback(async (item: MarketplaceItemView, policy: MarketplacePolicy) => {
        setBusyItemId(item.id);
        try {
            await setAdminMarketplacePolicy(item.id, policy);
            clearProbe(item.id);
            noteChange(item.kind);
            await refresh(true);
        } catch (err) {
            Modal.alert(zh ? '策略更新失败' : 'Policy update failed', err instanceof Error ? err.message : String(err));
        } finally {
            setBusyItemId(null);
        }
    }, [clearProbe, refresh, zh]);

    /** Throws on failure: the open dialog shows the reason and keeps the choice. */
    const handleAudienceSave = React.useCallback(async (item: MarketplaceItemView, audience: MarketplaceAudience) => {
        setBusyItemId(item.id);
        try {
            await setAdminMarketplaceAudience(item.id, audience);
            clearProbe(item.id);
            noteChange(item.kind);
            setAudienceItemId(null);
            await refresh(true);
        } finally {
            setBusyItemId(null);
        }
    }, [clearProbe, noteChange, refresh]);

    const handleDeleteCustom = React.useCallback(async (item: MarketplaceItemView) => {
        const confirmed = await Modal.confirm(
            zh ? '删除自定义能力' : 'Delete Custom Capability',
            zh ? `确认删除「${item.name}」？此操作不可撤销。` : `Delete "${item.nameEn}"? This cannot be undone.`,
            { cancelText: zh ? '取消' : 'Cancel', confirmText: zh ? '删除' : 'Delete' },
        );
        if (!confirmed) return;
        setBusyItemId(item.id);
        try {
            if (item.scope === 'team') await deleteAdminMarketplaceItem(item.id);
            else await deletePersonalMarketplaceItem(item.id);
            clearProbe(item.id);
            noteChange(item.kind);
            await refresh(true);
        } catch (err) {
            Modal.alert(zh ? '删除失败' : 'Delete failed', err instanceof Error ? err.message : String(err));
        } finally {
            setBusyItemId(null);
        }
    }, [clearProbe, refresh, zh]);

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

    const storeSnapshot = storage.getState?.();
    const activeSessionId = storeSnapshot?.currentViewingSessionId ?? null;
    const activeSession = activeSessionId ? (storeSnapshot?.sessions?.[activeSessionId] ?? null) : null;
    const configSync = resolveConfigSyncState({ session: activeSession, localChange, revision: data?.revision, mcpRevision });

    const handleRefreshCurrentSession = React.useCallback(async () => {
        if (!activeSessionId || refreshingSession) return;
        setRefreshingSession(true);
        try {
            const { formatSessionRefreshNotice, refreshSessionCli, sessionRefreshNoticeTone } = await import('@/sync/sessionConfiguration');
            const res = await refreshSessionCli(activeSessionId);
            setLocalChange(null);
            const [{ storage }, { showToast }] = await Promise.all([import('@/sync/storage'), import('@/components/lmc/Toast')]);
            onCloseSettings?.();
            showToast(formatSessionRefreshNotice(res?.status, { isBusy: Boolean(storage?.getState?.()?.sessions?.[activeSessionId]?.thinking) }), sessionRefreshNoticeTone(res?.status));
        } catch (err) {
            Modal.alert(
                zh ? '刷新失败' : 'Refresh Failed',
                err instanceof Error ? err.message : t('localFeatures.configFailed'),
            );
        } finally {
            setRefreshingSession(false);
        }
    }, [activeSessionId, onCloseSettings, refreshingSession, zh]);

    const subtlePillBg = theme.dark ? 'rgba(255,255,255,0.06)' : '#F4F5F7';
    const subtleActiveBg = theme.dark ? 'rgba(255,255,255,0.10)' : '#F1F5F9';
    const primaryInkBg = theme.dark ? '#F8FAFC' : '#111827';
    const primaryInkFg = theme.dark ? '#0F172A' : '#FFFFFF';
    const hairlineColor = theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.065)';

    const renderActionButton = (item: MarketplaceItemView) => {
        const busy = busyItemId === item.id;
        const isLocalDiscovered = item.scope === 'local';
        const needsConfig = item.enabled && item.missingRequiredFields.length > 0;
        const canRun = !isLocalDiscovered && item.kind === 'workflow' && item.enabled;

        if (busy) {
            return (
                <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                    <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                </View>
            );
        }

        const outsideAudience = isOutsideAudience(item);
        if (item.lockReason === 'admin_grant_required' || outsideAudience) {
            return (
                <Pressable
                    testID={`marketplace-lock-${item.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={outsideAudience
                        ? (zh ? '当前账号不在生效人群中' : 'Outside your audience scope')
                        : (zh ? '需管理员授权' : 'Requires admin grant')}
                    hitSlop={6}
                    onPress={(e: any) => {
                        e?.stopPropagation?.();
                        setDetailItemId(item.id);
                    }}
                    style={({ pressed }) => ({
                        width: 32,
                        height: 32,
                        borderRadius: 16,
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: pressed ? 0.6 : 1,
                    })}
                >
                    <PersonLockGlyph color={theme.colors.textSecondary} />
                </Pressable>
            );
        }

        if (canRun) {
            return (
                <Pressable
                    testID={`marketplace-run-${item.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={zh ? '运行工作流' : 'Run workflow'}
                    hitSlop={6}
                    onPress={(e: any) => {
                        e?.stopPropagation?.();
                        setRunWorkflowItem(item);
                    }}
                    style={({ pressed }) => ({
                        width: 30,
                        height: 30,
                        borderRadius: 15,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: subtleActiveBg,
                        opacity: pressed ? 0.68 : 1,
                    })}
                >
                    <YulorIcon name="play" size={12.5} color={theme.colors.text} style={{ marginLeft: 1.5 }} />
                </Pressable>
            );
        }

        if (needsConfig) {
            return (
                <Pressable
                    testID={`marketplace-config-${item.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={zh ? '待填写配置' : 'Configure required fields'}
                    hitSlop={6}
                    onPress={(e: any) => {
                        e?.stopPropagation?.();
                        setConfigItem(item);
                    }}
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        paddingHorizontal: 6,
                        height: 30,
                        borderRadius: 15,
                        opacity: pressed ? 0.65 : 1,
                    })}
                >
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: '#F59E0B' }} />
                    <YulorIcon name="chevron-right" size={15} color="#D97706" />
                </Pressable>
            );
        }

        if (isLocalDiscovered) {
            return (
                <View
                    testID={`marketplace-local-badge-${item.id}`}
                    style={{
                        width: 30,
                        height: 30,
                        borderRadius: 15,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: subtleActiveBg,
                    }}
                >
                    <YulorIcon name="check" size={15} strokeWidth={2} color={theme.colors.text} />
                </View>
            );
        }

        if (item.locked) {
            return (
                <View
                    testID={`marketplace-locked-${item.id}`}
                    style={{
                        width: 30,
                        height: 30,
                        borderRadius: 15,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: subtleActiveBg,
                    }}
                >
                    <YulorIcon name="check" size={15} strokeWidth={2} color={theme.colors.text} />
                </View>
            );
        }

        const toggleBlocked = item.policy === 'disabled'
            || (item.scope === 'community' && !item.enabled && !canSubscribeCommunityItem(item));

        return (
            <Pressable
                testID={`marketplace-toggle-${item.id}`}
                accessibilityRole="switch"
                accessibilityState={toggleBlocked ? { checked: item.enabled, disabled: true } : { checked: item.enabled }}
                accessibilityLabel={item.enabled ? (zh ? '停用' : 'Disable') : (zh ? '开启' : 'Enable')}
                disabled={toggleBlocked}
                hitSlop={6}
                onPress={(e: any) => {
                    e?.stopPropagation?.();
                    void handleToggle(item, !item.enabled);
                }}
                style={({ pressed }) => ({
                    width: 30,
                    height: 30,
                    borderRadius: 15,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: item.enabled ? subtleActiveBg : 'transparent',
                    opacity: toggleBlocked ? 0.35 : pressed ? 0.65 : 1,
                })}
            >
                <YulorIcon
                    name={item.enabled ? 'check' : 'plus'}
                    size={item.enabled ? 15 : 17}
                    strokeWidth={item.enabled ? 2 : 1.85}
                    color={item.enabled ? theme.colors.text : theme.colors.textSecondary}
                />
            </Pressable>
        );
    };

    const probeToneStyle = (tone: ProbeTone) => {
        const dark = theme.dark;
        switch (tone) {
            case 'ok':
                return { bg: dark ? 'rgba(52,211,153,0.14)' : 'rgba(16,185,129,0.10)', fg: dark ? '#6EE7B7' : '#047857' };
            case 'warn':
                return { bg: dark ? 'rgba(251,191,36,0.14)' : 'rgba(245,158,11,0.12)', fg: dark ? '#FCD34D' : '#B45309' };
            case 'danger':
                return { bg: dark ? 'rgba(251,113,133,0.15)' : 'rgba(225,29,72,0.09)', fg: dark ? '#FDA4AF' : '#BE123C' };
            default:
                return { bg: subtlePillBg, fg: theme.colors.textSecondary };
        }
    };

    /** Live-probe controls for a server-probable enabled MCP: Test button, result pill, and a fix-it hint. */
    const renderProbeRow = (item: MarketplaceItemView) => {
        const canProbe = canProbeMcp(item);
        const docsUrl = safeExternalDocsUrl(item.docsUrl);
        if (!canProbe && !docsUrl && !describeOAuth(item, undefined, zh)) return null;
        const state = canProbe ? (probes[item.id] ?? { loading: false }) : { loading: false };
        const described = canProbe ? describeProbe(state, zh) : null;
        const hint = canProbe ? probeHintText(state, zh) : null;
        const probeStatus = canProbe ? state.result?.status : undefined;
        const signIn = describeOAuth(item, probeStatus, zh);
        const signInTone = signIn ? probeToneStyle(signIn.tone) : null;
        const refused = probeStatus === 'oauth_required';
        const tone = described ? probeToneStyle(described.tone) : null;
        const indent = isCompact ? 59 : 65;
        return (
            <View testID={`marketplace-probe-row-${item.id}`} style={{ paddingLeft: indent, paddingRight: 4, paddingBottom: 6, gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    {canProbe ? (
                        <Pressable
                            testID={`marketplace-probe-${item.id}`}
                            accessibilityRole="button"
                            accessibilityLabel={zh ? `检测连接：${zh ? item.name : item.nameEn}` : `Test connection: ${item.nameEn}`}
                            disabled={state.loading}
                            {...touchTarget(22, 6)}
                            onPress={(e: any) => {
                                e?.stopPropagation?.();
                                void runProbe(item.id);
                            }}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                height: 22,
                                paddingHorizontal: 8,
                                borderRadius: 11,
                                flexShrink: 0,
                                backgroundColor: subtlePillBg,
                                opacity: pressed ? 0.65 : 1,
                            })}
                        >
                            <BusySlot busy={state.loading} color={theme.colors.textSecondary}><Text
                                numberOfLines={1}
                                style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}
                            >
                                {zh ? '检测连接' : 'Test'}
                            </Text></BusySlot>
                        </Pressable>
                    ) : null}
                    {/* A refusal for lack of sign-in is said once, by the OAuth badge. */}
                    {described && tone && !(refused && signIn) ? (
                        <View
                            testID={`marketplace-probe-pill-${item.id}`}
                            accessibilityLabel={hint ? `${described.label}: ${hint}` : described.label}
                            {...(Platform.OS === 'web' && hint ? ({ title: hint } as any) : {})}
                            style={{ height: 22, paddingHorizontal: 8, borderRadius: 11, justifyContent: 'center', flexShrink: 1, backgroundColor: tone.bg }}
                        >
                            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: tone.fg, ...Typography.default('semiBold') }}>
                                {described.label}
                            </Text>
                        </View>
                    ) : null}
                    {signIn && signInTone ? (
                        <View testID={`marketplace-oauth-badge-${item.id}`} style={{ height: 22, paddingHorizontal: 8, borderRadius: 11, justifyContent: 'center', flexShrink: 1, backgroundColor: signInTone.bg }}>
                            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: signInTone.fg, ...Typography.default('semiBold') }}>{signIn.label}</Text>
                        </View>
                    ) : null}
                    {refused && signIn && canAuthorize(item) ? (
                        <Pressable
                            testID={`marketplace-oauth-authorize-${item.id}`}
                            accessibilityRole="button"
                            accessibilityLabel={signIn.action === 'reconnect' ? (zh ? '重新授权' : 'Authorize again') : (zh ? '去授权' : 'Authorize')}
                            disabled={oauth.busyId !== null}
                            {...touchTarget(22, 6)}
                            onPress={(e: any) => {
                                e?.stopPropagation?.();
                                void oauth.connect(item.id);
                            }}
                            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', height: 22, paddingHorizontal: 10, borderRadius: 11, flexShrink: 0, backgroundColor: colors.brand, opacity: pressed ? 0.75 : 1 })}
                        >
                            <BusySlot busy={oauth.busyId === item.id} color={colors.onBrand}><Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: colors.onBrand, ...Typography.default('semiBold') }}>
                                {signIn.action === 'reconnect' ? (zh ? '重新授权' : 'Authorize again') : (zh ? '去授权' : 'Authorize')}
                            </Text></BusySlot>
                        </Pressable>
                    ) : null}
                    {docsUrl ? (
                        <Pressable
                            testID={`marketplace-docs-${item.id}`}
                            accessibilityRole="link"
                            accessibilityLabel={`${externalDocsLabel(docsUrl, zh)} (${docsUrl})`}
                            tooltip={docsUrl}
                            {...touchTarget(22, 6)}
                            onPress={(e: any) => {
                                e?.stopPropagation?.();
                                openExternalDocsUrl(docsUrl);
                            }}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 3,
                                height: 22,
                                paddingHorizontal: 6,
                                borderRadius: 11,
                                flexShrink: 0,
                                opacity: pressed ? 0.55 : 0.78,
                            })}
                        >
                            <Ionicons name="open-outline" size={11.5} color={theme.colors.textSecondary} />
                            <Text
                                numberOfLines={1}
                                style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}
                            >
                                {externalDocsLabel(docsUrl, zh)}
                            </Text>
                        </Pressable>
                    ) : null}
                </View>
                {hint ? (
                    <Text
                        testID={`marketplace-probe-hint-${item.id}`}
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        {...(Platform.OS === 'web' ? ({ title: hint } as any) : {})}
                        style={{
                            fontSize: 12,
                            lineHeight: 16,
                            color: described?.tone === 'danger' ? probeToneStyle('danger').fg : theme.colors.textSecondary,
                            ...Typography.default(),
                        }}
                    >
                        {hint}
                    </Text>
                ) : null}
            </View>
        );
    };

    const renderItemRow = (item: MarketplaceItemView, index: number, total: number) => {
        const displayTitle = zh ? item.name : item.nameEn;
        const displayDesc = zh ? item.description : item.descriptionEn;
        const contextTokens = item.kind === 'context'
            ? (item.estimatedTokens ?? estimateContextTokens(item.context?.content))
            : 0;
        const offload = offloadStats(item);
        const inlineHint = item.workflow?.slashCommand
            ? `/${item.workflow.slashCommand}`
            : item.kind === 'context' && contextTokens > 0
                ? formatCompactTokens(contextTokens)
                : null;
        const showAdminFooter = isAdmin && adminMode;
        const canInlinePolicy = showAdminFooter && item.scope !== 'personal' && item.scope !== 'local' && !item.coreLocked;
        // The server keeps audiences for these three only.
        const canTargetAudience = canInlinePolicy && (item.scope === 'builtin' || item.scope === 'team' || item.scope === 'host');
        const adminReadonlyLabel = item.coreLocked
            ? (zh ? '核心内置 · 不可更改' : 'Core built-in · Locked')
            : item.scope === 'local'
                ? (zh ? '仅本机发现 · 不参与全员策略' : 'Host local · Not team-scoped')
                : (zh ? '个人自定义 · 仅本人可见' : 'Personal custom · Private');
        const busy = busyItemId === item.id;
        const audience = normalizeMarketplaceAudience(item.audience);
        const targeted = audience.mode === 'targeted';
        const audienceBadge = formatAudienceBadge(audience, audienceOptions.options.data?.departments ?? [], zh);

        return (
            <View
                key={item.id}
                style={{
                    opacity: item.policy === 'disabled' ? 0.5 : 1,
                    justifyContent: 'flex-start',
                }}
            >
                <View testID={`marketplace-card-${item.id}`}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={displayTitle}
                        onPress={() => setDetailItemId(item.id)}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 12,
                            paddingVertical: isCompact ? 12 : 8,
                            paddingHorizontal: isCompact ? 2 : 8,
                            borderRadius: 12,
                            backgroundColor: pressed
                                ? (theme.dark ? 'rgba(255,255,255,0.055)' : 'rgba(15,23,42,0.04)')
                                : 'transparent',
                        })}
                    >
                        <MarketplaceSquircleIcon item={item} size={44} />

                        <View style={{ flex: 1, minWidth: 0, gap: 2.5 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                <Text
                                    numberOfLines={1}
                                    style={{
                                        fontSize: 14,
                                        lineHeight: 20,
                                        color: theme.colors.text,
                                        flexShrink: 1,
                                        ...Typography.default('semiBold'), fontWeight: '500',
                                    }}
                                >
                                    {displayTitle}
                                </Text>
                                <CommunityTitleBadge item={item} zh={zh} />
                                {item.scope === 'team' ? (
                                    <View
                                        testID={`marketplace-team-badge-${item.id}`}
                                        style={{
                                            paddingHorizontal: 5.5,
                                            paddingVertical: 1,
                                            borderRadius: 5,
                                            flexShrink: 0,
                                            backgroundColor: theme.dark ? 'rgba(59,130,246,0.18)' : 'rgba(29,78,216,0.09)',
                                        }}
                                    >
                                        <Text
                                            numberOfLines={1}
                                            style={{
                                                fontSize: 11,
                                                lineHeight: 16,
                                                color: theme.dark ? '#93C5FD' : '#1D4ED8',
                                                ...Typography.default('semiBold'),
                                            }}
                                        >
                                            {zh ? '团队' : 'Team'}
                                        </Text>
                                    </View>
                                ) : null}
                                {hasVersionHistory(item) && item.version >= 2 ? <VersionPill testID={`marketplace-version-pill-${item.id}`} version={item.version} /> : null}
                                {offload ? (
                                    <View testID={`marketplace-context-offload-badge-${item.id}`} style={{ flexShrink: 0, paddingHorizontal: 6, borderRadius: 999, backgroundColor: uiTones(theme).success.bg }}>
                                        <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: uiTones(theme).success.fg, ...Typography.default('semiBold') }}>
                                            {`${width < 390 ? (zh ? '外置' : 'Idx') : (zh ? '索引外置' : 'Indexed')}${offload.saved > 0 ? ` -${offload.saved}%` : ''}`}
                                        </Text>
                                    </View>
                                ) : null}
                                {inlineHint && !offload ? (
                                    <Text
                                        testID={item.kind === 'context' ? `marketplace-context-tokens-${item.id}` : undefined}
                                        numberOfLines={1}
                                        style={{
                                            fontSize: 12,
                                            lineHeight: 16,
                                            color: item.kind === 'context' && contextTokens > 1500
                                                ? uiTones(theme).warning.fg
                                                : colors.tertiary,
                                            flexShrink: 0,
                                            ...Typography.mono(),
                                        }}
                                    >
                                        {inlineHint}
                                    </Text>
                                ) : null}
                            </View>
                            <Text
                                numberOfLines={1}
                                style={{
                                    fontSize: 13,
                                    lineHeight: 18,
                                    color: theme.colors.textSecondary,
                                    ...Typography.default(),
                                }}
                            >
                                {displayDesc}
                            </Text>
                        </View>

                        {renderActionButton(item)}
                    </Pressable>
                </View>

                {renderProbeRow(item)}
                <CommunityCardMeta item={item} zh={zh} indent={isCompact ? 58 : 64} />
                {isAdmin && isOutsideAudience(item) ? (
                    <View testID={`marketplace-audience-missed-${item.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: isCompact ? 58 : 64, paddingRight: 8, paddingBottom: 6 }}>
                        <Ionicons name="people-outline" size={12} color={colors.tertiary} />
                        <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {zh ? '按人群定向 · 当前账号未命中' : 'Targeted · outside your scope'}
                        </Text>
                    </View>
                ) : null}

                {showAdminFooter ? (
                    <View
                        testID={canInlinePolicy ? `marketplace-policy-bar-${item.id}` : `marketplace-policy-readonly-${item.id}`}
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: isCompact ? 8 : 4,
                            // Phones get a two-by-two grid of full-height buttons. Desktop keeps one slim row, and only
                            // moves the audience to a second one where the labels are too long for the card.
                            ...(isCompact
                                ? { flexWrap: 'wrap' as const }
                                : canInlinePolicy ? { flexWrap: 'wrap' as const, minHeight: 28 } : { flexWrap: 'nowrap' as const, height: 28 }),
                            paddingLeft: isCompact ? 59 : 56,
                            paddingRight: 4,
                            paddingBottom: isCompact ? 12 : 4,
                        }}
                    >
                        {canInlinePolicy ? (
                            (['required', 'default_on', 'optional', 'disabled'] as MarketplacePolicy[]).map((p) => {
                                const active = item.policy === p;
                                return (
                                    <Pressable
                                        key={p}
                                        testID={`marketplace-policy-${item.id}-${p}`}
                                        interaction="none"
                                        accessibilityRole="radio"
                                        accessibilityState={{ checked: active, disabled: busy }}
                                        disabled={busy}
                                        onPress={() => void handlePolicyChange(item, p)}
                                        style={{
                                            height: isCompact ? uiHeight.md : uiHeight.xs,
                                            paddingHorizontal: isCompact ? uiSpace.sm : 6,
                                            borderRadius: isCompact ? uiRadius.control : uiRadius.tag,
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            ...(isCompact ? { flexGrow: 1, flexBasis: '40%' as const, minWidth: 0 } : { flexShrink: 0 }),
                                            backgroundColor: active
                                                ? (theme.dark ? 'rgba(255,255,255,0.14)' : '#111827')
                                                : subtlePillBg,
                                        }}
                                    >
                                        <Text
                                            numberOfLines={1}
                                            style={{
                                                ...(isCompact ? uiSettingsFont.meta : uiFont.micro),
                                                color: active ? (theme.dark ? theme.colors.text : primaryInkFg) : theme.colors.textSecondary,
                                                ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : null),
                                                ...Typography.default('semiBold'),
                                            }}
                                        >
                                            {p === 'required'
                                                ? (zh ? '全员强制' : 'Required')
                                                : p === 'default_on'
                                                    ? (zh ? '默认开启' : 'Default On')
                                                    : p === 'optional'
                                                        ? (zh ? '成员可选' : 'Optional')
                                                        : (zh ? '隐藏停用' : 'Disabled')}
                                        </Text>
                                    </Pressable>
                                );
                            })
                        ) : (
                            <View
                                style={{
                                    height: uiHeight.xs,
                                    paddingHorizontal: uiSpace.sm,
                                    borderRadius: uiRadius.tag,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    backgroundColor: subtlePillBg,
                                }}
                            >
                                <Text
                                    numberOfLines={1}
                                    style={{
                                        ...(isCompact ? uiSettingsFont.meta : uiFont.micro),
                                        color: theme.colors.textSecondary,
                                        ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : null),
                                        ...Typography.default(),
                                    }}
                                >
                                    {adminReadonlyLabel}
                                </Text>
                            </View>
                        )}
                        {canTargetAudience ? (
                            <Pressable
                                testID={`marketplace-audience-${item.id}`}
                                accessibilityRole="button"
                                accessibilityLabel={zh ? `生效人群：${audienceBadge}` : `Audience: ${audienceBadge}`}
                                accessibilityState={{ disabled: busy }}
                                disabled={busy}
                                onPress={() => setAudienceItemId(item.id)}
                                style={{
                                    height: isCompact ? uiHeight.md : uiHeight.xs,
                                    paddingHorizontal: isCompact ? uiSpace.sm : 6,
                                    borderRadius: isCompact ? uiRadius.control : uiRadius.tag,
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 4,
                                    // Phones: a full row under the grid.
                                    ...(isCompact ? { flexGrow: 1, flexBasis: '100%' as const, minWidth: 0 } : { flexShrink: 0, maxWidth: '100%' as const }),
                                    backgroundColor: targeted ? colors.brandSoft : subtlePillBg,
                                }}
                            >
                                <Ionicons name={targeted ? 'people' : 'people-outline'} size={isCompact ? 14 : 12} color={targeted ? colors.brandInk : theme.colors.textSecondary} />
                                <Text
                                    numberOfLines={1}
                                    style={{
                                        flexShrink: 1,
                                        minWidth: 0,
                                        ...(isCompact ? uiSettingsFont.meta : uiFont.micro),
                                        color: targeted ? colors.brandInk : theme.colors.textSecondary,
                                        ...Typography.default('semiBold'),
                                    }}
                                >
                                    {audienceBadge}
                                </Text>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}

                {isCompact && index < total - 1 ? (
                    <View
                        style={{
                            height: StyleSheet.hairlineWidth,
                            marginLeft: 59,
                            backgroundColor: hairlineColor,
                        }}
                    />
                ) : null}
            </View>
        );
    };

    const renderListGrid = (list: MarketplaceItemView[]) => {
        if (!isCompact && Platform.OS === 'web') {
            return (
                <View
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        alignItems: 'stretch',
                        columnGap: 20,
                        rowGap: 6,
                    } as any}
                >
                    {list.map((it, i) => renderItemRow(it, i, list.length))}
                </View>
            );
        }
        return (
            <View style={isCompact ? undefined : { gap: 4 }}>
                {list.map((it, i) => renderItemRow(it, i, list.length))}
            </View>
        );
    };

    const maxRailIcons = isCompact ? 5 : 8;
    const railShown = enabledItems.slice(0, maxRailIcons);
    const railOverflow = Math.max(0, enabledItems.length - railShown.length);

    const installedRailNode = !query.trim() && enabledItems.length > 0 ? (
        <View testID="marketplace-installed-rail" style={{ gap: isCompact ? 8 : 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <Pressable
                    testID="marketplace-installed-trigger"
                    accessibilityRole="button"
                    onPress={() => setShowInstalledModal(true)}
                    style={({ pressed }) => ({
                        borderRadius: 6,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 3,
                        opacity: pressed ? 0.65 : 1,
                    })}
                >
                    <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default('semiBold'), fontWeight: '500' }}>
                        {zh ? `已启用 · ${enabledItems.length}` : `Enabled · ${enabledItems.length}`}
                    </Text>
                    <YulorIcon name="chevron-right" size={14} color={colors.tertiary} />
                </Pressable>

                {isCompact ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                        {managedSecrets.length > 0 ? (
                            <Pressable
                                testID="marketplace-managed-secrets-pill"
                                {...touchTarget(uiHeight.md, uiSpace.sm)}
                                accessibilityRole="button"
                                accessibilityLabel={zh ? '管理员托管凭据' : 'Managed Credentials'}
                                onPress={() => setShowSecretsModal(true)}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    height: uiHeight.md,
                                    paddingHorizontal: 8,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    opacity: pressed ? 0.7 : 1,
                                })}
                            >
                                <YulorIcon name="key" size={13} color="#059669" />
                                <Text style={{ ...uiSettingsFont.meta, color: theme.dark ? '#34D399' : '#047857', ...Typography.default('semiBold') }}>
                                    {managedSecrets.length}
                                </Text>
                            </Pressable>
                        ) : null}
                        {isAdmin ? (
                            <Pressable
                                testID="marketplace-admin-mode-toggle"
                                {...touchTarget(uiHeight.md, uiSpace.sm)}
                                accessibilityRole="button"
                                accessibilityLabel={zh ? '策略管理' : 'Admin Policy'}
                                onPress={() => setAdminMode((prev) => !prev)}
                                style={({ pressed }) => ({
                                    width: uiHeight.md,
                                    height: uiHeight.md,
                                    borderRadius: uiRadius.pill,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    borderWidth: 1,
                                    borderColor: adminMode ? theme.colors.text : theme.colors.divider,
                                    backgroundColor: adminMode ? primaryInkBg : 'transparent',
                                    opacity: pressed ? 0.7 : 1,
                                })}
                            >
                                <YulorIcon name="shield-check" size={14} color={adminMode ? primaryInkFg : theme.colors.textSecondary} />
                            </Pressable>
                        ) : null}
                        <Pressable
                            testID="marketplace-add-custom-button"
                                {...touchTarget(uiHeight.md, uiSpace.sm)}
                            accessibilityRole="button"
                            accessibilityLabel={zh ? '自定义添加' : 'Add Custom'}
                            onPress={() => setShowCustomCreator(true)}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 3,
                                height: uiHeight.md,
                                paddingHorizontal: 10,
                                borderRadius: 999,
                                backgroundColor: primaryInkBg,
                                opacity: pressed ? 0.8 : 1,
                            })}
                        >
                            <YulorIcon name="plus" size={14} strokeWidth={2} color={primaryInkFg} />
                            <Text style={{ fontSize: 12, lineHeight: 16, color: primaryInkFg, ...Typography.default('semiBold') }}>
                                {zh ? '添加' : 'Add'}
                            </Text>
                        </Pressable>
                    </View>
                ) : null}
            </View>

            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ flexDirection: 'row', alignItems: 'flex-start', gap: isCompact ? 10 : 12 }}
            >
                {railShown.map((it) => (
                    <Pressable
                        key={it.id}
                        accessibilityRole="button"
                        accessibilityLabel={zh ? it.name : it.nameEn}
                        onPress={() => setDetailItemId(it.id)}
                        style={({ pressed }) => ({
                            borderRadius: 12,
                            alignItems: 'center',
                            gap: 4,
                            opacity: pressed ? 0.72 : 1,
                        })}
                    >
                        <MarketplaceSquircleIcon item={it} size={isCompact ? 46 : 48} />
                        {!isCompact ? (
                            <Text
                                numberOfLines={1}
                                style={{
                                    fontSize: 11,
                                    lineHeight: 16,
                                    color: theme.colors.textSecondary,
                                    maxWidth: 56,
                                    textAlign: 'center',
                                    ...Typography.default(),
                                }}
                            >
                                {compactTileName(it, zh)}
                            </Text>
                        ) : null}
                    </Pressable>
                ))}
                {railOverflow > 0 ? (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={zh ? `查看全部 ${enabledItems.length} 项` : `View all ${enabledItems.length} enabled`}
                        onPress={() => setShowInstalledModal(true)}
                        style={({ pressed }) => ({
                            borderRadius: 12,
                            alignItems: 'center',
                            gap: 4,
                            opacity: pressed ? 0.72 : 1,
                        })}
                    >
                        <View
                            style={{
                                width: isCompact ? 46 : 48,
                                height: isCompact ? 46 : 48,
                                borderRadius: isCompact ? 13 : 13,
                                backgroundColor: subtlePillBg,
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}
                        >
                            <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default('semiBold'), fontWeight: '500' }}>
                                {`+${railOverflow}`}
                            </Text>
                        </View>
                        {!isCompact ? (
                            <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? '全部' : 'All'}
                            </Text>
                        ) : null}
                    </Pressable>
                ) : null}
            </ScrollView>
        </View>
    ) : isCompact ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
            {managedSecrets.length > 0 ? (
                <Pressable
                    testID="marketplace-managed-secrets-pill"
                    onPress={() => setShowSecretsModal(true)}
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        height: 28,
                        paddingHorizontal: 8,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                    }}
                >
                    <YulorIcon name="key" size={12.5} color="#059669" />
                    <Text style={{ fontSize: 12, lineHeight: 16, color: '#059669', ...Typography.default('semiBold') }}>
                        {managedSecrets.length}
                    </Text>
                </Pressable>
            ) : null}
            {isAdmin ? (
                <Pressable
                    testID="marketplace-admin-mode-toggle"
                    onPress={() => setAdminMode((prev) => !prev)}
                    style={{
                        width: 28,
                        height: 28,
                        borderRadius: 14,
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderWidth: 1,
                        borderColor: adminMode ? theme.colors.text : theme.colors.divider,
                        backgroundColor: adminMode ? primaryInkBg : 'transparent',
                    }}
                >
                    <YulorIcon name="shield-check" size={13.5} color={adminMode ? primaryInkFg : theme.colors.textSecondary} />
                </Pressable>
            ) : null}
            <Pressable
                testID="marketplace-add-custom-button"
                onPress={() => setShowCustomCreator(true)}
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 3,
                    height: 28,
                    paddingHorizontal: 10,
                    borderRadius: 999,
                    backgroundColor: primaryInkBg,
                }}
            >
                <YulorIcon name="plus" size={14} strokeWidth={2} color={primaryInkFg} />
                <Text style={{ fontSize: 12, lineHeight: 16, color: primaryInkFg, ...Typography.default('semiBold') }}>
                    {zh ? '添加' : 'Add'}
                </Text>
            </Pressable>
        </View>
    ) : null;

    const filterItems: Array<{ key: FilterPill; label: string }> = [
        { key: 'all', label: zh ? '全部' : 'All' },
        { key: 'enabled', label: zh ? '已开启' : 'Enabled' },
        { key: 'available', label: zh ? '可探索' : 'Explore' },
        { key: 'community', label: zh ? '团队共创' : 'Community' },
        ...(hasLockedInCurrentTab ? [{ key: 'locked' as const, label: zh ? '锁定' : 'Locked' }] : []),
    ];

    const renderFilterTextRow = () => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            {filterItems.map((pill) => {
                const active = filterPill === pill.key;
                return (
                    <Pressable
                        key={pill.key}
                        interaction="none"
                        onPress={() => setFilterPill(pill.key)}
                        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                    >
                        <StableTabLabel
                            label={pill.label}
                            active={active}
                            color={active ? theme.colors.text : colors.tertiary}
                            style={{ fontSize: 12, lineHeight: 16 }}
                        />
                    </Pressable>
                );
            })}
        </View>
    );

    const kindTabLabel = (kind: KindTab) => {
        if (kind === 'mcp') return isCompact ? 'MCP' : (zh ? 'MCP 连接器' : 'MCP');
        if (kind === 'skill') return isCompact ? 'Skills' : (zh ? 'Skills 技能' : 'Skills');
        if (kind === 'workflow') return isCompact ? 'Workflows' : (zh ? 'Workflows 工作流' : 'Workflows');
        return isCompact ? (zh ? '上下文' : 'Contexts') : (zh ? '固定上下文' : 'Contexts');
    };

    const kindTabsNode = (
        <View
            testID="marketplace-kind-tabs"
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
            }}
        >
            <SettingsSegmentedControl<KindTab>
                role="tab"
                scrollable
                testIDPrefix="marketplace-tab"
                value={kindTab}
                onChange={(kind) => {
                    kindTabs.select(kind);
                    if (filterPill === 'locked') setFilterPill('all');
                }}
                options={KIND_ORDER.map((kind) => ({
                    value: kind,
                    label: kindTabLabel(kind),
                    count: isCompact
                        ? undefined
                        : kind === 'context' && activeContextStats.tokens > 0
                            ? `${kindCounts[kind]} · ${formatCompactTokens(activeContextStats.tokens)}`
                            : kindCounts[kind],
                }))}
            />

            {!isCompact ? (
                <View style={{ flexShrink: 0 }}>
                    {renderFilterTextRow()}
                </View>
            ) : null}
        </View>
    );

    const shouldGroupMcp = kindTab === 'mcp' && filterPill === 'all' && !query.trim();
    const coreMcps = shouldGroupMcp ? filteredItems.filter((i) => i.category === 'core') : [];
    const ecosystemMcps = shouldGroupMcp ? filteredItems.filter((i) => i.category !== 'core') : [];

    return (
        <View style={{ flex: 1, minHeight: 0, position: 'relative' }} testID="marketplace-pane">
            {/* Desktop Top Controls Header */}
            {!isCompact ? (
                <View
                    testID="marketplace-sticky-controls"
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingHorizontal: 20,
                        paddingVertical: 10,
                        gap: 10,
                        borderBottomWidth: 1,
                        borderBottomColor: hairlineColor,
                    }}
                >
                    <View
                        style={{
                            flex: 1,
                            maxWidth: 280,
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 8,
                            paddingHorizontal: 12,
                            height: 32,
                            borderRadius: 999,
                            backgroundColor: subtlePillBg,
                            borderWidth: 1,
                            borderColor: hairlineColor,
                        }}
                    >
                        <YulorIcon name="search" size={14} color={colors.tertiary} />
                        <TextInput
                            testID="marketplace-search-input"
                            value={query}
                            onChangeText={setQuery}
                            placeholder={zh ? '搜索能力、/工作流或上下文…' : 'Search MCPs, Skills, /Workflows…'}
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
                                style={{ borderRadius: 6, padding: 2 }}
                            >
                                <YulorIcon name="x-circle" size={14.5} color={colors.tertiary} />
                            </Pressable>
                        ) : null}
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                        <Pressable
                            testID="marketplace-refresh-button"
                            accessibilityRole="button"
                            accessibilityLabel={zh ? '刷新市场目录' : 'Refresh marketplace'}
                            disabled={loading}
                            onPress={() => void refresh(true)}
                            style={({ pressed }) => ({
                                width: 32,
                                height: 32,
                                borderRadius: 16,
                                alignItems: 'center',
                                justifyContent: 'center',
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.surface,
                                opacity: loading ? 0.5 : pressed ? 0.72 : 1,
                            })}
                        >
                            <YulorIcon name="refresh" size={14} color={theme.colors.textSecondary} />
                        </Pressable>
                        {managedSecrets.length > 0 ? (
                            <Pressable
                                testID="marketplace-managed-secrets-pill"
                                accessibilityRole="button"
                                onPress={() => setShowSecretsModal(true)}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    height: 32,
                                    paddingHorizontal: 10,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    backgroundColor: theme.colors.surface,
                                    opacity: pressed ? 0.72 : 1,
                                })}
                            >
                                <YulorIcon name="key" size={13} color="#059669" />
                                <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '凭据' : 'Secrets'}
                                </Text>
                                <View
                                    style={{
                                        paddingHorizontal: 6,
                                        paddingVertical: 1,
                                        borderRadius: 999,
                                        backgroundColor: theme.dark ? 'rgba(16,185,129,0.18)' : 'rgba(16,185,129,0.12)',
                                    }}
                                >
                                    <Text style={{ fontSize: 11, lineHeight: 16, color: '#059669', ...Typography.default('semiBold') }}>
                                        {managedSecrets.length}
                                    </Text>
                                </View>
                            </Pressable>
                        ) : null}

                        {isAdmin ? (
                            <Pressable
                                testID="marketplace-admin-mode-toggle"
                                accessibilityRole="button"
                                onPress={() => setAdminMode((prev) => !prev)}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    height: 32,
                                    paddingHorizontal: 12,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: adminMode ? theme.colors.text : theme.colors.divider,
                                    backgroundColor: adminMode ? primaryInkBg : theme.colors.surface,
                                    opacity: pressed ? 0.75 : 1,
                                })}
                            >
                                <YulorIcon name="shield-check" size={13.5} color={adminMode ? primaryInkFg : theme.colors.textSecondary} />
                                <Text style={{ fontSize: 12, lineHeight: 16, color: adminMode ? primaryInkFg : theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '策略管理' : 'Policy'}
                                </Text>
                            </Pressable>
                        ) : null}

                        <Pressable
                            testID="marketplace-add-custom-button"
                            accessibilityRole="button"
                            onPress={() => setShowCustomCreator(true)}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                height: 32,
                                paddingHorizontal: 12,
                                borderRadius: 999,
                                backgroundColor: primaryInkBg,
                                opacity: pressed ? 0.8 : 1,
                            })}
                        >
                            <YulorIcon name="plus" size={14.5} strokeWidth={2} color={primaryInkFg} />
                            <Text style={{ fontSize: 12, lineHeight: 16, color: primaryInkFg, ...Typography.default('semiBold') }}>
                                {zh ? '添加' : 'Add'}
                            </Text>
                        </Pressable>
                    </View>
                </View>
            ) : null}

            {/* Scrollable Body */}
            <ScrollView
                testID="marketplace-scroll-body"
                style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]}
                contentContainerStyle={{
                    paddingHorizontal: isCompact ? 16 : 20,
                    // On phones the dialog's large title sits right above and brings its own spacing.
                    paddingTop: isCompact ? 8 : 16,
                    paddingBottom: isCompact ? 82 : 20,
                    gap: isCompact ? 12 : 16,
                }}
                keyboardShouldPersistTaps="handled"
            >
                <View testID="marketplace-scroll-controls" style={{ gap: isCompact ? 12 : 16 }}>
                    {configSync ? (
                        <ConfigSyncNote
                            testID="marketplace-refresh-current-session-banner"
                            buttonTestID="marketplace-refresh-current-session-button"
                            state={configSync}
                            syncing={refreshingSession}
                            onSyncNow={() => void handleRefreshCurrentSession()}
                        />
                    ) : null}
                    {installedRailNode}
                    <View style={{ gap: stripGap }}>
                        {kindTabsNode}
                        <View
                            testID={kindSummary.testID}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 8,
                                paddingVertical: 1,
                            }}
                        >
                            <YulorIcon
                                name={kindSummary.icon}
                                size={14}
                                color={kindSummary.warn ? '#D97706' : colors.tertiary}
                            />
                            <Text
                                style={{
                                    fontSize: 12,
                                    lineHeight: 16,
                                    color: kindSummary.warn ? uiTones(theme).warning.fg : theme.colors.textSecondary,
                                    flex: 1,
                                    ...Typography.default(),
                                }}
                            >
                                {kindSummary.text}
                            </Text>
                            {kindTab === 'mcp' && enabledMcpIds.length > 0 ? (
                                <Pressable
                                    testID="marketplace-probe-all-mcps"
                                    accessibilityRole="button"
                                    accessibilityLabel={zh ? '检测全部 MCP' : 'Test all MCPs'}
                                    disabled={probingAll}
                                    hitSlop={4}
                                    onPress={() => void handleProbeAll()}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        height: 24,
                                        paddingHorizontal: 8,
                                        borderRadius: 12,
                                        flexShrink: 0,
                                        backgroundColor: subtlePillBg,
                                        opacity: pressed ? 0.65 : 1,
                                    })}
                                >
                                    <BusySlot busy={probingAll} color={theme.colors.textSecondary}><Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {zh ? '检测全部 MCP' : 'Test MCPs'}
                                    </Text></BusySlot>
                                </Pressable>
                            ) : null}
                        </View>
                        {/* Each reveal carries its own gap, so the strip never jumps as one mounts or unmounts. */}
                        <SmoothCollapsible expanded={showBudgetUsage} unmountWhenCollapsed style={{ marginTop: -stripGap }} contentStyle={{ paddingTop: stripGap }}>
                            {contextBudget ? (
                                <View testID="marketplace-context-budget-usage" style={{ gap: 4 }}>
                                    <Text style={{ fontSize: 12, lineHeight: 16, color: contextBudget.truncated ? uiTones(theme).warning.fg : theme.colors.textSecondary, ...Typography.default() }}>
                                        {t('lmc.contextBudget.usage', { used: formatContextChars(contextBudget.used), limit: formatContextChars(contextBudget.limit) })}
                                    </Text>
                                    <View
                                        accessibilityRole="progressbar"
                                        accessibilityValue={{ min: 0, max: contextBudget.limit, now: Math.min(contextBudget.used, contextBudget.limit) }}
                                        style={{ height: 4, borderRadius: 2, overflow: 'hidden', backgroundColor: uiTones(theme).neutral.bg }}
                                    >
                                        <View
                                            {...(Platform.OS === 'web' ? ({ dataSet: { yulorChecklistFill: 'true' } } as object) : {})}
                                            style={{ width: `${Math.min(100, Math.round(contextBudget.ratio * 100))}%`, height: 4, borderRadius: 2, backgroundColor: contextBudget.truncated ? uiTones(theme).warning.fg : colors.brandInk }}
                                        />
                                    </View>
                                </View>
                            ) : null}
                        </SmoothCollapsible>
                        <SmoothCollapsible expanded={Boolean(offloadCandidate)} unmountWhenCollapsed style={{ marginTop: -stripGap }} contentStyle={{ paddingTop: stripGap }}>
                            {offloadCandidate ? (
                                <ContextOffloadSuggestion
                                    testID="marketplace-budget-offload"
                                    zh={zh}
                                    text={zh ? `「${offloadCandidate.name}」最长，改为索引外置可腾出大部分篇幅。` : `"${offloadCandidate.nameEn}" is the longest. Moving it to the skill index frees most of its space.`}
                                    onPress={() => startEditing(offloadCandidate, true)}
                                />
                            ) : null}
                        </SmoothCollapsible>
                        <SmoothCollapsible expanded={contextBudget?.truncated === true} unmountWhenCollapsed style={{ marginTop: -stripGap }} contentStyle={{ paddingTop: stripGap }}>
                            {contextBudget ? (
                                <View
                                    testID="marketplace-context-truncated-banner"
                                    accessibilityRole="alert"
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'flex-start',
                                        gap: 8,
                                        paddingHorizontal: 12,
                                        paddingVertical: 10,
                                        borderRadius: 10,
                                        borderWidth: 1,
                                        borderColor: uiTones(theme).warning.border,
                                        backgroundColor: uiTones(theme).warning.bg,
                                    }}
                                >
                                    <YulorIcon name="gauge" size={15} color={uiTones(theme).warning.fg} />
                                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                        <Text style={{ fontSize: 13, lineHeight: 18, color: uiTones(theme).warning.fg, ...Typography.default('semiBold') }}>
                                            {t('lmc.contextBudget.truncatedTitle')}
                                        </Text>
                                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                                            {t('lmc.contextBudget.truncatedBody', { limit: formatContextChars(contextBudget.limit || 64_000) })}
                                        </Text>
                                    </View>
                                </View>
                            ) : null}
                        </SmoothCollapsible>
                    </View>
                </View>

                <View key={kindTab} testID="marketplace-tab-panel" {...kindTabs.panelProps}>
                {loading && !loaded ? (
                    <View style={{ paddingVertical: 44, alignItems: 'center', gap: 8 }}>
                        <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
                            {zh ? '正在加载能力市场…' : 'Loading Marketplace…'}
                        </Text>
                    </View>
                ) : error && !loaded ? (
                    <View style={{ paddingVertical: 36, alignItems: 'center', gap: 10 }}>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: '#DC2626' }}>{error}</Text>
                        <Pressable
                            onPress={() => void refresh(true)}
                            style={{ paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: primaryInkBg }}
                        >
                            <Text style={{ fontSize: 13, lineHeight: 18, color: primaryInkFg, ...Typography.default('semiBold') }}>
                                {zh ? '重试' : 'Retry'}
                            </Text>
                        </Pressable>
                    </View>
                ) : filteredItems.length === 0 ? (
                    <View style={{ gap: isCompact ? 8 : 10 }}>
                        <CommunityReviewQueue items={pendingReviewItems} zh={zh} onOpen={(pending) => setDetailItemId(pending.id)} />
                        {isCompact ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                    {kindTabLabel(kindTab)}
                                </Text>
                                {renderFilterTextRow()}
                            </View>
                        ) : null}
                        <View style={{ paddingVertical: 40, alignItems: 'center' }}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
                                {zh ? '没有匹配的能力项，试试切换分类或自定义添加。' : 'No matching capabilities found.'}
                            </Text>
                        </View>
                    </View>
                ) : shouldGroupMcp && coreMcps.length > 0 && ecosystemMcps.length > 0 ? (
                    <View style={{ gap: isCompact ? 16 : 16 }}>
                        <CommunityReviewQueue items={pendingReviewItems} zh={zh} onOpen={(pending) => setDetailItemId(pending.id)} />
                        <View style={{ gap: isCompact ? 4 : 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                    {zh ? '核心内置' : 'Built-in Core'}
                                </Text>
                                {isCompact ? renderFilterTextRow() : (
                                    <Text style={{ fontSize: 12, lineHeight: 16, color: colors.tertiary }}>
                                        {zh ? '默认随会话就绪' : 'Ready in every session'}
                                    </Text>
                                )}
                            </View>
                            {renderListGrid(coreMcps)}
                        </View>

                        <View style={{ gap: isCompact ? 4 : 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                    {zh ? '团队与生态连接器' : 'Team & Ecosystem Connectors'}
                                </Text>
                                {!isCompact ? (
                                    <Text style={{ fontSize: 12, lineHeight: 16, color: colors.tertiary }}>
                                        {zh ? `按成员身份独立隔离凭据 · 共 ${ecosystemMcps.length} 项` : `Per-member isolated credentials · ${ecosystemMcps.length}`}
                                    </Text>
                                ) : null}
                            </View>
                            {renderListGrid(ecosystemMcps)}
                        </View>
                    </View>
                ) : (
                    <View style={{ gap: isCompact ? 4 : 6 }}>
                        {isCompact ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                    {kindTabLabel(kindTab)}
                                </Text>
                                {renderFilterTextRow()}
                            </View>
                        ) : null}
                        <CommunityReviewQueue items={pendingReviewItems} zh={zh} onOpen={(pending) => setDetailItemId(pending.id)} />
                        {filterPill === 'community' ? <CommunitySortRow value={communitySort} onChange={setCommunitySort} zh={zh} /> : null}
                        {renderListGrid(filteredItems)}
                    </View>
                )}
                </View>
            </ScrollView>

            {/* Mobile Floating Liquid-Glass Search Capsule */}
            {isCompact ? (
                <View
                    testID="marketplace-mobile-floating-search"
                    pointerEvents="box-none"
                    style={[
                        {
                            position: 'absolute',
                            left: 0,
                            right: 0,
                            bottom: 0,
                            paddingHorizontal: 16,
                            paddingTop: 16,
                            paddingBottom: 16,
                        },
                        Platform.OS === 'web'
                            ? ({
                                backgroundImage: theme.dark
                                    ? 'linear-gradient(to top, rgba(17,19,24,0.96) 44%, rgba(17,19,24,0.68) 76%, rgba(17,19,24,0) 100%)'
                                    : 'linear-gradient(to top, rgba(255,255,255,0.98) 44%, rgba(255,255,255,0.74) 76%, rgba(255,255,255,0) 100%)',
                            } as any)
                            : undefined,
                    ]}
                >
                    <View
                        style={[
                            {
                                height: 42,
                                borderRadius: 999,
                                paddingHorizontal: 16,
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 8,
                                borderWidth: 1,
                                borderColor: theme.dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.08)',
                                backgroundColor: theme.dark ? 'rgba(28,32,42,0.88)' : 'rgba(255,255,255,0.90)',
                            },
                            Platform.OS === 'web'
                                ? ({
                                    backdropFilter: 'blur(16px)',
                                    WebkitBackdropFilter: 'blur(16px)',
                                    boxShadow: theme.dark
                                        ? '0 8px 24px rgba(0,0,0,0.42)'
                                        : '0 8px 22px rgba(15,23,42,0.09), 0 1px 2px rgba(15,23,42,0.04)',
                                } as any)
                                : undefined,
                        ]}
                    >
                        <YulorIcon name="search" size={15.5} color={colors.tertiary} />
                        <TextInput
                            testID="marketplace-search-input"
                            value={query}
                            onChangeText={setQuery}
                            placeholder={zh ? '搜索能力、/工作流或上下文' : 'Search capabilities, /workflows…'}
                            placeholderTextColor={colors.tertiary}
                            autoCapitalize="none"
                            autoCorrect={false}
                            style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 14,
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
                                style={{ borderRadius: 6, padding: 2 }}
                            >
                                <YulorIcon name="x-circle" size={15.5} color={colors.tertiary} />
                            </Pressable>
                        ) : null}
                    </View>
                </View>
            ) : null}

            <ItemDetailOverlay
                item={detailItem}
                isAdmin={isAdmin}
                adminMode={adminMode}
                busy={Boolean(detailItem && busyItemId === detailItem.id)}
                onClose={() => setDetailItemId(null)}
                onToggle={handleToggle}
                onConfigure={(it) => setConfigItem(it)}
                onPreview={(it) => setPreviewItem(it)}
                onRun={(it) => setRunWorkflowItem(it)}
                onDelete={handleDeleteCustom}
                onPolicyChange={handlePolicyChange}
                onEdit={(it) => startEditing(it)}
                onOffload={(it) => startEditing(it, true)}
                onShowVersions={(it) => setVersionsItemId(it.id)}
                oauth={oauth}
                probeStatus={detailItem ? probes[detailItem.id]?.result?.status : undefined}
            />
            {versionsItem ? (
                <MarketplaceVersionHistoryModal
                    item={versionsItem}
                    isManager={isAdmin}
                    onClose={() => { setVersionsItemId(null); setDetailItemId(versionsItem.id); }}
                    onEdit={() => { setVersionsItemId(null); startEditing(versionsItem); }}
                    onRestored={() => {
                        invalidateAllProbes();
                        noteChange(versionsItem.kind);
                        return refresh(true);
                    }}
                />
            ) : null}
            <ManagedSecretsOverlay
                visible={showSecretsModal}
                managedSecrets={managedSecrets}
                onClose={() => {
                    // Managed secrets feed admin-managed MCPs; earlier results may be stale.
                    invalidateAllProbes();
                    setShowSecretsModal(false);
                }}
            />
            <InstalledOverviewOverlay
                visible={showInstalledModal}
                items={enabledItems}
                onClose={() => setShowInstalledModal(false)}
                onSelectItem={(it) => setDetailItemId(it.id)}
            />
            <ItemConfigOverlay
                item={configItem}
                managedSecrets={managedSecrets}
                onClose={() => setConfigItem(null)}
                onSaved={() => {
                    // Saved config/secrets invalidate any earlier probe result for this item.
                    if (configItem) clearProbe(configItem.id);
                    noteChange(configItem?.kind);
                    return refresh(true);
                }}
            />
            <CustomExtensionOverlay
                visible={showCustomCreator}
                isAdmin={isAdmin}
                defaultKind={kindTab}
                editOffload={editing?.offload}
                editingItem={editing?.source}
                audienceOptions={audienceOptions.options}
                onLoadAudienceOptions={audienceOptions.load}
                onClose={() => {
                    setShowCustomCreator(false);
                    // Back to where the edit began, which then shows the new version.
                    if (editing) { setDetailItemId(editing.openedFrom); setEditing(null); }
                }}
                onCreated={() => {
                    invalidateAllProbes();
                    noteChange(editing?.source.kind ?? kindTab);
                    return refresh(true);
                }}
            />
            <MarketplaceAudienceModal
                visible={audienceItem !== null}
                itemName={audienceItem ? (zh ? audienceItem.name : audienceItem.nameEn) : undefined}
                audience={audienceItem?.audience}
                options={audienceOptions.options}
                onLoadOptions={audienceOptions.load}
                onClose={() => setAudienceItemId(null)}
                onSave={(next) => (audienceItem ? handleAudienceSave(audienceItem, next) : undefined)}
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
