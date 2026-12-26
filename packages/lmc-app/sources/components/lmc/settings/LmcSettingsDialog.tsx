import * as React from 'react';
import { Keyboard, Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { YulorIcon, type YulorIconName } from '../YulorIcon';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import GeneralSettingsScreen from '@/app/(app)/settings/general';
import AppearanceSettingsScreen from '@/app/(app)/settings/appearance';
import AgentsSettingsScreen from '@/app/(app)/settings/agents';
import AccountSettings from '@/app/(app)/settings/account';
import {
    LazyChangelogDialog,
    LazyCommunityFeaturesPane,
    LazyDevicesUpgradePane,
    LazyLanSshGuideDialog,
    LazyMachineDialog,
    LazyMarketplacePane,
    LazyMembersDialog,
    LazyMultiAccessPane,
    LazyNotificationsPane,
    LazyResourceSharingDialog,
    LazyResourceSharingList,
    prefetchSettingsSection,
} from './lazySettingsPanes';
import { AboutPane } from './AboutPane';
import { lmcColors } from '../lmcColors';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useSetting } from '@/sync/storage';
import { lmcElevation, lmcSurfaceBorder, touchSlop, uiDialog, uiFont, uiHeight, uiMotion, uiRadius, uiSpace, uiStableGutter, uiSettingsFont } from '@/components/ui/tokens';
import { FlatSettingsContext, PaneFillContext, PaneInsetContext } from './flatSettings';
import {
    SettingsNavigationContext,
    type SettingsNavigationController,
    type SettingsSubpageInput,
} from './settingsNavigation';
import { getCurrentLanguage, isChineseLanguage, SUPPORTED_LANGUAGES, t } from '@/text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type LmcSettingsSection = 'general' | 'appearance' | 'notifications' | 'access' | 'devices' | 'agents' | 'marketplace' | 'community' | 'members' | 'account' | 'about';

const accessCopy = (zh: string, en: string) => (isChineseLanguage(getCurrentLanguage()) ? zh : en);

// Resolve labels when read so account language restoration also reaches the tabs.
/** `conversation` was merged into General; callers that still ask for it land there. */
export type LmcSettingsSectionRequest = LmcSettingsSection | 'conversation';
const resolveSection = (section: LmcSettingsSectionRequest): LmcSettingsSection => section === 'conversation' ? 'general' : section;

/** Locale-pure avatar keywords for visible hints; cross-language search lives in AVATAR_SEARCH_TERMS. */
const avatarKeywords = () => accessCopy('头像 自定义头像 更换头像 上传头像', 'custom avatar change avatar upload avatar profile photo');
const AVATAR_SEARCH_TERMS = ['头像', '自定义头像', '更换头像', '上传头像', 'custom avatar', 'change avatar', 'upload avatar', 'profile photo'];

export const LMC_SETTINGS_SECTIONS: { key: LmcSettingsSection; label: string; icon: YulorIconName; keywords: string }[] = [
    { key: 'general', get label() { return accessCopy('通用与对话', 'General & Chat'); }, icon: 'settings', get keywords() { return `${t('lmc.settings.generalKeywords')} ${t('lmc.settings.conversationKeywords')}`; } },
    { key: 'appearance', get label() { return t('lmc.settings.appearance'); }, icon: 'sparkles', get keywords() { return t('lmc.settings.appearanceKeywords'); } },
    { key: 'notifications', get label() { return accessCopy('通知与提醒', 'Notifications'); }, icon: 'message-circle', get keywords() { return accessCopy('通知 提醒 推送 钉钉 浏览器 声音 审批 测试', 'notifications alerts push DingTalk browser sound approval test'); } },
    { key: 'access', get label() { return accessCopy('多端访问', 'Multi-Device Access'); }, icon: 'globe', get keywords() { return accessCopy('手机 网页 钉钉 机器人 PWA', 'mobile web DingTalk bot PWA'); } },
    { key: 'devices', get label() { return t('lmc.settings.devices'); }, icon: 'laptop', get keywords() { return t('lmc.settings.devicesKeywords'); } },
    { key: 'agents', get label() { return t('lmc.settings.agents'); }, icon: 'sliders', get keywords() { return t('lmc.settings.agentsKeywords'); } },
    { key: 'marketplace', get label() { return t('lmc.settings.marketplace'); }, icon: 'blocks-plus', get keywords() { return t('lmc.settings.marketplaceKeywords'); } },
    { key: 'community', get label() { return accessCopy('社区功能', 'Community'); }, icon: 'shield', get keywords() { return `${accessCopy('社区 荣誉 勋章 成就 头像框 积分 商店 称号 名片 排行榜 节日', 'community honors badges medals achievements avatar frame points shop titles profile card leaderboard holiday')} ${avatarKeywords()}`; } },
    // Admin-only: hidden from every navigation surface for everyone else.
    { key: 'members', get label() { return t('lmc.account.members'); }, icon: 'users', get keywords() { return `${t('lmc.account.membersSubtitle')} members permissions invite roles governance DingTalk`; } },
    { key: 'account', get label() { return t('lmc.settings.account'); }, icon: 'user-circle', get keywords() { return `${t('lmc.settings.accountKeywords')} ${avatarKeywords()}`; } },
    { key: 'about', get label() { return t('lmc.settings.about'); }, icon: 'info', get keywords() { return t('lmc.settings.aboutKeywords'); } },
];

const SETTINGS_GROUPS: Array<{ key: string; sections: LmcSettingsSection[] }> = [
    { key: 'preferences', sections: ['general', 'appearance', 'notifications'] },
    { key: 'workspace', sections: ['access', 'devices', 'agents', 'marketplace', 'community'] },
    { key: 'account', sections: ['members', 'account', 'about'] },
];

const HOLIDAY_FRAME_TERMS = ['节日头像框', '头像框', '节日装扮', '春节', '中秋', '圣诞', 'Holiday Frames', 'Avatar Frame', 'Seasonal'];

const webDialog = Platform.OS === 'web' ? { dataSet: { lmcDialog: 'true' } } : {};
const webGutter = Platform.OS === 'web' ? uiStableGutter : undefined;

const HEADER_ICON_SIZE = 34;
const NAV_PADDING_Y = uiSpace.sm;
const NAV_ITEM_HEIGHT = uiHeight.md;

const styles = StyleSheet.create((theme) => ({
    dialog: { borderRadius: 20, overflow: 'hidden', backgroundColor: theme.colors.surface, ...lmcElevation(theme, 3), ...lmcSurfaceBorder(theme) },
    splitShell: { flex: 1, flexDirection: 'row', minHeight: 0 },
    sidebar: {
        width: 220,
        flexShrink: 0,
        borderRightWidth: StyleSheet.hairlineWidth,
        borderRightColor: theme.colors.divider,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.022)' : 'rgba(15, 23, 42, 0.018)',
        paddingTop: 16,
        paddingBottom: 12,
    },
    sidebarTitle: { fontSize: 16, lineHeight: 24, color: theme.colors.text, paddingHorizontal: 16, paddingBottom: 10, ...Typography.default('semiBold') },
    sidebarSearch: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 10,
        height: 32,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.035)' : theme.colors.surface,
        marginHorizontal: 12,
        marginBottom: 10,
    },
    sidebarSearchInput: { flex: 1, minWidth: 0, height: '100%', fontSize: 13, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}) },
    sidebarNav: { flex: 1, paddingHorizontal: 10 },
    sidebarGroupDivider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.divider, marginVertical: 8, marginHorizontal: 6, opacity: 0.7 },
    sidebarItem: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8, minHeight: 36, borderRadius: 9, marginVertical: 1 },
    sidebarItemLabel: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
    sidebarItemLabelActive: { color: theme.colors.text, ...Typography.default('semiBold') },
    contentCol: { flex: 1, minWidth: 0, minHeight: 0 },
    contentHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        paddingLeft: 20,
        paddingRight: 10,
        minHeight: 52,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.divider,
    },
    contentHeaderTitle: { flex: 1, minWidth: 0, fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16, paddingRight: 10, minHeight: 50 },
    headerScrolled: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider },
    title: { fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') },
    paneLargeTitle: { ...uiSettingsFont.pageLarge, color: theme.colors.text, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4, letterSpacing: -0.3, ...Typography.default('semiBold') },
    close: { width: HEADER_ICON_SIZE, height: HEADER_ICON_SIZE, borderRadius: uiRadius.pill, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    // 16px text keeps iOS Safari from zooming the whole dialog on focus.
    mobileSearchInput: { flex: 1, minWidth: 0, height: HEADER_ICON_SIZE, fontSize: uiFont.title.fontSize, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}) },
    nav: { flexGrow: 0, flexShrink: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider },
    navContent: { position: 'relative', alignItems: 'center', gap: uiSpace.xs, paddingHorizontal: uiSpace.md, paddingVertical: NAV_PADDING_Y },
    navItem: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: uiSpace.md, height: NAV_ITEM_HEIGHT, borderRadius: uiRadius.control },
    navLabel: { fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default() },
    pane: { flex: 1, minWidth: 0, minHeight: 0 },
    scrollPaneContent: { paddingBottom: 16 },
    paneTitle: { fontSize: 16, lineHeight: 24, color: theme.colors.text, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8, ...Typography.default('semiBold') },
    subpageHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8, minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider },
    subpageHeaderInline: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
    backButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingLeft: 8,
        paddingRight: 12,
        paddingVertical: 4,
        minHeight: 32,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.08)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.028)',
    },
    backLabel: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    breadcrumbs: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 },
    breadcrumbButton: { flexShrink: 1, minWidth: 0, paddingHorizontal: 6, paddingVertical: 3, borderRadius: 7 },
    breadcrumbLink: { fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() },
    subpageTitle: { flexShrink: 1, fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') },
    results: { paddingTop: 6, paddingBottom: 20 },
    result: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 12, marginVertical: 2, borderRadius: 10 },
    resultDivider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.divider, opacity: 0.55, marginHorizontal: 12 },
    resultHint: { fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, marginTop: 3, ...Typography.default() },
}));

/** Hover and keyboard focus on desktop, finger-down on touch: each lands before the press does. */
function prefetchOnIntent(section: LmcSettingsSection) {
    const prefetch = () => prefetchSettingsSection(section);
    return { onHoverIn: prefetch, onFocus: prefetch, onPressIn: prefetch };
}

interface TabRect { x: number; y: number; width: number; height: number }

function sameTabRect(a: TabRect | null, b: TabRect): boolean {
    return Boolean(a) && a!.x === b.x && a!.y === b.y && a!.width === b.width && a!.height === b.height;
}

interface MountedSubpage {
    id: number;
    key: string;
    title: string;
    render: () => React.ReactNode;
}

/**
 * One settings surface on phones and desktop. Only the content pane scrolls
 * vertically; search, categories and the close action remain in reach.
 */
export function LmcSettingsDialog({
    section: initial = 'general',
    onSectionChange,
    onClose,
}: {
    section?: LmcSettingsSectionRequest;
    onSectionChange?: (section: LmcSettingsSection) => void;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const currentAccount = useCurrentLmcAccount();
    const canManageDevices = currentAccount.canManageDevices;
    const preferredLanguage = useSetting('preferredLanguage');
    const activeLanguage = typeof preferredLanguage === 'string' && preferredLanguage in SUPPORTED_LANGUAGES
        ? preferredLanguage
        : getCurrentLanguage();
    const showSponsor = isChineseLanguage(activeLanguage);
    const { width, height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const [requestedSection, setSection] = React.useState<LmcSettingsSection>(resolveSection(initial));
    // Members is admin-only; anyone else (or a not-yet-loaded account) lands on General.
    const section: LmcSettingsSection = requestedSection === 'members' && !currentAccount.isAdmin ? 'general' : requestedSection;
    const isSectionAvailable = (key: LmcSettingsSection) => key !== 'members' || currentAccount.isAdmin === true;
    const [sectionSwitchDir, setSectionSwitchDir] = React.useState<'left' | 'right' | 'up' | null>(null);
    const [query, setQuery] = React.useState('');
    const [mobileSearchOpen, setMobileSearchOpen] = React.useState(false);
    const [subpages, setSubpages] = React.useState<MountedSubpage[]>([]);
    /** The page now on show was uncovered by going back, so it comes in from the left. */
    const [wentBack, setWentBack] = React.useState(false);
    const [paneScrolled, setPaneScrolled] = React.useState(false);
    const [activeHorizontalTabRect, setActiveHorizontalTabRect] = React.useState<TabRect | null>(null);
    const [activeSidebarRect, setActiveSidebarRect] = React.useState<{ y: number; height: number } | null>(null);
    const [tabIndicatorReady, setTabIndicatorReady] = React.useState(false);
    const paneHostRef = React.useRef<View>(null);
    const nextSubpageId = React.useRef(1);
    const nav = React.useRef<ScrollView>(null);
    const tabPositions = React.useRef<Partial<Record<LmcSettingsSection, TabRect>>>({});
    const sidebarPositions = React.useRef<Partial<Record<LmcSettingsSection, { y: number; height: number }>>>({});
    const q = query.trim().toLowerCase();
    // Search the names people see in the panes, as well as category aliases.
    // Results navigate to existing controls instead of mounting every pane
    // (and starting device/account requests) for a search.
    const terms: Record<LmcSettingsSection, string[]> = {
        general: [
            t('settingsLanguage.currentLanguage'),
            t('settingsFeatures.commandPalette'),
            t('settingsAppearance.input'), t('settingsAppearance.alwaysShowContextSize'), t('settingsFeatures.enterToSend'),
            t('settingsAppearance.display'), t('settingsAppearance.groupSessionsByEngine'), t('settingsAppearance.compactToolCalls'),
            t('settingsFeatures.fileDiffsSidebar'), t('settingsFeatures.groupToolCalls'), t('settingsAppearance.showLineNumbersInToolViews'),
            t('lmc.interactive.settingTitle'), t('lmc.interactive.settingSubtitle'),
            t('settingsFeatures.peerAwareness'), '跨会话协同感知', '协同', 'peer session awareness', 'collaboration',
        ],
        notifications: [
            accessCopy('本机浏览器提醒', 'Alerts on this browser'), accessCopy('手机与浏览器推送', 'Phone and browser push'), accessCopy('钉钉主动提醒', 'DingTalk proactive messages'),
            t('localFeatures.webPushSectionTitle'),
            t('localFeatures.webPushRowTitle'),
            t('localFeatures.sessionNotificationTitle'),
            '通知', 'Push', 'Web Push', 'DingTalk', '钉钉',
        ],
        access: [
            accessCopy('电脑网页端', 'PC Web'), accessCopy('手机网页端与推送', 'Mobile Web & Push'), accessCopy('钉钉机器人', 'DingTalk Bot'),
            t('dingtalk.bot.title'),
            t('orgAccess.personalBot.title'),
            'PWA', 'iPhone', 'Safari', 'DingTalk', '钉钉',
        ],
        appearance: [
            t('lmc.settings.appearance'), t('settings.appearance'), t('personalization.title'),
            '记忆', 'Memory', 'Nowledge Mem', 'nmem', '风格', '语气', '自定义指令', 'Tone', 'Custom Instructions',
            t('personalization.chrome'), t('personalization.terminal'),
            t('personalization.readingStyle'), t('personalization.motion'), t('personalization.typography'),
            t('personalization.uiFont'), t('personalization.codeFont'), t('personalization.textSize'), t('personalization.lineHeight'),
            '对话字号', '界面字号', '代码字号', '代码字体大小', '字体大小', 'Font size', 'Code font size', 'px',
            t('personalization.colors'), t('personalization.accent'), t('settingsAppearance.userMessageBubbleColor'),
            t('personalization.layout'), t('personalization.density'), t('personalization.sidebarWidth'),
            t('personalization.contentWidth'), t('personalization.zen'), t('personalization.reset'),
            ...HOLIDAY_FRAME_TERMS,
        ],
        devices: canManageDevices
            ? [t('lmc.menu.devices'), t('lmc.devices.detail'), t('lmc.lanSsh.title'), 'SSH', t('lmc.account.connectDevice'), t('lmc.account.quickConnectTitle'), t('lmc.voice.title'), accessCopy('网络与出口', 'Network & Egress'), accessCopy('平台运维', 'Platform Ops')]
            : [t('lmc.devices.section'), t('lmc.lanSsh.title'), 'SSH'],
        agents: [t('localFeatures.model'), t('localFeatures.effort'), t('localFeatures.permission'), 'Claude Code', 'Codex'],
        marketplace: [t('lmc.settings.marketplace'), 'MCP', 'Skills', 'Workflows', 'DingTalk', '钉钉', '云效', 'Figma', 'GitHub'],
        community: [accessCopy('头像框衣柜', 'Frame wardrobe'), accessCopy('勋章与展示', 'Badges & showcase'), accessCopy('积分商店', 'Points shop'), accessCopy('社区功能开关', 'Community switches'), ...HOLIDAY_FRAME_TERMS, ...AVATAR_SEARCH_TERMS],
        members: [t('lmc.account.members'), t('lmc.account.membersSubtitle'), t('lmc.sharing.inviteMember'), t('lmc.sharing.inviteHistory'), t('lmc.sharing.onboardingTitle')],
        account: [
            t('lmc.profile.section'),
            t('lmc.profile.name'),
            t('lmc.profile.changeAvatar'),
            ...HOLIDAY_FRAME_TERMS,
            ...AVATAR_SEARCH_TERMS,
            t('lmc.account.mySharing'),
            t('lmc.menu.signOut'),
        ],
        about: [
            ...(currentAccount.isAdmin ? [t('lmc.about.developerMode'), t('lmc.about.devTools')] : []),
            t('lmc.about.webVersion'),
            t('lmc.about.changelog'),
            t('lmc.about.githubRepo'),
            t('lmc.about.githubIssues'),
            ...(showSponsor ? [t('lmc.about.sponsor'), '赞赏', '贊賞', '咖啡', 'coffee'] : []),
            'GitHub',
        ],
    };
    const sectionLabel = (item: (typeof LMC_SETTINGS_SECTIONS)[number]) =>
        item.key === 'devices' && !canManageDevices ? t('lmc.devices.section') : item.label;
    const sectionKeywords = (item: (typeof LMC_SETTINGS_SECTIONS)[number]) =>
        item.key === 'devices' && !canManageDevices ? `${t('lmc.lanSsh.title')} SSH` : item.keywords;
    const visible = LMC_SETTINGS_SECTIONS.filter((s) => isSectionAvailable(s.key) && [sectionLabel(s), sectionKeywords(s), ...terms[s.key]].some(text => text.toLowerCase().includes(q)));
    const current = LMC_SETTINGS_SECTIONS.find((s) => s.key === section)!;
    const close = React.useCallback(() => onClose?.(), [onClose]);
    const pushSubpage = React.useCallback((entry: SettingsSubpageInput) => {
        Keyboard.dismiss();
        setWentBack(false);
        setSubpages((prev) => {
            if (prev[prev.length - 1]?.key === entry.key) {
                return prev;
            }
            return [
                ...prev,
                {
                    id: nextSubpageId.current++,
                    key: entry.key,
                    title: entry.title,
                    render: entry.render,
                },
            ];
        });
    }, []);
    const popSubpage = React.useCallback(() => {
        Keyboard.dismiss();
        setWentBack(true);
        setSubpages((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
    }, []);
    const popToIndex = React.useCallback((index: number) => {
        Keyboard.dismiss();
        setWentBack(true);
        setSubpages((prev) => (index < 0 ? [] : prev.slice(0, index + 1)));
    }, []);
    const resetSubpages = React.useCallback(() => {
        Keyboard.dismiss();
        setWentBack(true);
        setSubpages([]);
    }, []);
    const selectRef = React.useRef<(next: LmcSettingsSection) => void>(() => {});
    const settingsNav = React.useMemo<SettingsNavigationController>(() => ({
        isEmbeddedInSettings: true,
        pushSubpage,
        popSubpage,
        popToIndex,
        resetSubpages,
        closeSettings: close,
        openChangelog: () =>
            pushSubpage({
                key: 'changelog',
                title: t('lmc.dialogs.changelog'),
                render: () => <LazyChangelogDialog onClose={popSubpage} />,
            }),
        openMachineDetails: (machineId: string) =>
            pushSubpage({
                key: `machine:${machineId}`,
                title: t('lmc.dialogs.machineDetails'),
                render: () => <LazyMachineDialog machineId={machineId} onClose={popSubpage} />,
            }),
        // Members is a top-level admin pane: jump there instead of nesting a redundant subpage.
        openMembers: () => selectRef.current('members'),
        openMultiAccess: () => selectRef.current('access'),
        openNotifications: () => selectRef.current('notifications'),
        openLanSshGuide: () =>
            pushSubpage({
                key: 'lan-ssh-guide',
                title: t('lmc.lanSsh.title'),
                render: () => <LazyLanSshGuideDialog onClose={popSubpage} />,
            }),
        // Holiday frames live in the community wardrobe, beside the honor and shop frames.
        openHolidayFrames: () => selectRef.current('community'),
        openResourceSharingList: (ownerId?: string, ownerLabel?: string) =>
            pushSubpage({
                key: `sharing-list:${ownerId ?? 'self'}`,
                title: ownerId
                    ? ownerLabel
                        ? `${ownerLabel} · ${t('lmc.sharing.sharedResources')}`
                        : t('lmc.sharing.resourceSharingTitle')
                    : t('lmc.account.mySharing'),
                render: () => <LazyResourceSharingList ownerId={ownerId} onClose={popSubpage} />,
            }),
        openResourceSharing: (kind, id, options) =>
            pushSubpage({
                key: `sharing-item:${kind}:${id}`,
                title: t('lmc.sharing.settingsTitle'),
                render: () => (
                    <LazyResourceSharingDialog
                        kind={kind}
                        id={id}
                        onClose={popSubpage}
                        onSaved={options?.onSaved}
                    />
                ),
            }),
    }), [close, popSubpage, popToIndex, pushSubpage, resetSubpages]);

    const isWide = width >= 680;
    const paneInset = isWide ? 20 : 16;
    const select = React.useCallback((next: LmcSettingsSection) => {
        Keyboard.dismiss();
        setWentBack(false);
        setSubpages([]);
        setSection((prev) => {
            if (prev !== next) {
                const prevIdx = LMC_SETTINGS_SECTIONS.findIndex((s) => s.key === prev);
                const nextIdx = LMC_SETTINGS_SECTIONS.findIndex((s) => s.key === next);
                setSectionSwitchDir(isWide ? 'up' : (nextIdx >= prevIdx ? 'right' : 'left'));
            }
            return next;
        });
        onSectionChange?.(next);
        setQuery('');
        setMobileSearchOpen(false);
    }, [isWide, onSectionChange]);
    selectRef.current = select;
    // The open section's own pages, so drilling in does not wait on the network.
    React.useEffect(() => { prefetchSettingsSection(section); }, [section]);
    React.useEffect(() => {
        const rect = tabPositions.current[section];
        if (rect) {
            setActiveHorizontalTabRect((prev) => (sameTabRect(prev, rect) ? prev : rect));
            nav.current?.scrollTo({ x: Math.max(0, rect.x - 24), animated: tabIndicatorReady });
        }
        const sideRect = sidebarPositions.current[section];
        if (sideRect) {
            setActiveSidebarRect((prev) => (prev && prev.y === sideRect.y && prev.height === sideRect.height ? prev : sideRect));
        }
    }, [section, width, isWide, tabIndicatorReady]);
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        if (typeof requestAnimationFrame !== 'function') {
            setTabIndicatorReady(true);
            return;
        }
        const id = requestAnimationFrame(() => setTabIndicatorReady(true));
        return () => cancelAnimationFrame(id);
    }, [isWide]);
    const toggleMobileSearch = React.useCallback(() => {
        Keyboard.dismiss();
        setQuery('');
        setMobileSearchOpen((open) => !open);
    }, []);
    const availableHeight = Math.max(0, height - insets.top - insets.bottom);
    const tabLabel = (item: typeof current) => item.key === 'devices' ? t('settings.machines')
        : item.key === 'account' ? t('settings.account') : item.label;
    const activeSubpage = subpages[subpages.length - 1];

    const pane = section === 'general' ? <GeneralSettingsScreen />
        : section === 'appearance' ? <AppearanceSettingsScreen onCloseSettings={close} />
        : section === 'access' ? <LazyMultiAccessPane />
        : section === 'notifications' ? <LazyNotificationsPane />
        : section === 'agents' ? <AgentsSettingsScreen onNavigate={close} />
        : section === 'marketplace' ? <LazyMarketplacePane layout="settings" initialTab="discover" onCloseSettings={close} />
        : section === 'community' ? <LazyCommunityFeaturesPane />
        : section === 'members' ? <LazyMembersDialog />
        : section === 'account' ? <AccountSettings onNavigate={close} />
        : section === 'devices' ? <ScrollView style={webGutter} contentContainerStyle={styles.scrollPaneContent}><LazyDevicesUpgradePane onNavigate={close} /></ScrollView>
        : <ScrollView style={webGutter} contentContainerStyle={styles.scrollPaneContent}><AboutPane onNavigate={close} /></ScrollView>;

    const subpageHeaderInner = activeSubpage ? (
        <>
            <Pressable
                testID="settings-back-button"
                accessibilityRole="button"
                accessibilityLabel={t('common.back')}
                onPress={popSubpage}
                style={({ pressed }) => [styles.backButton, pressed && { backgroundColor: colors.rowSelected }]}
            >
                <YulorIcon name="chevron-left" size={16} color={theme.colors.textLink ?? colors.brand} />
                <Text style={[styles.backLabel, { color: theme.colors.textLink ?? colors.brand }]}>{t('common.back')}</Text>
            </Pressable>
            <View style={styles.breadcrumbs}>
                <Pressable
                    accessibilityRole="button"
                    onPress={resetSubpages}
                    style={({ pressed }) => [styles.breadcrumbButton, pressed && { opacity: 0.6 }]}
                >
                    <Text numberOfLines={1} style={styles.breadcrumbLink}>{tabLabel(current)}</Text>
                </Pressable>
                {subpages.slice(0, -1).map((entry, idx) => (
                    <React.Fragment key={entry.id}>
                        <YulorIcon name="chevron-right" size={14} color={colors.tertiary} />
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => popToIndex(idx)}
                            style={({ pressed }) => [styles.breadcrumbButton, pressed && { opacity: 0.6 }]}
                        >
                            <Text numberOfLines={1} style={styles.breadcrumbLink}>{entry.title}</Text>
                        </Pressable>
                    </React.Fragment>
                ))}
                <YulorIcon name="chevron-right" size={14} color={colors.tertiary} />
                <Text accessibilityRole="header" numberOfLines={1} style={styles.subpageTitle}>{activeSubpage.title}</Text>
            </View>
        </>
    ) : null;

    const searchResultsNode = (
        <ScrollView style={webGutter} contentContainerStyle={[styles.results, { paddingHorizontal: paneInset }]} keyboardShouldPersistTaps="handled">
            {visible.map((item, idx) => <React.Fragment key={item.key}>
                <Pressable accessibilityRole="button" onPress={() => select(item.key)} style={({ pressed }) => [styles.result, Platform.OS !== 'web' && pressed && { opacity: 0.6 }]}>
                    <YulorIcon name={item.icon} size={18} color={theme.colors.text} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.navLabel}>{sectionLabel(item)}</Text>
                        <Text style={styles.resultHint}>{terms[item.key].filter(text => text.toLowerCase().includes(q)).join(' · ') || sectionKeywords(item)}</Text>
                    </View>
                    <YulorIcon name="chevron-right" size={15} color={theme.colors.textSecondary} />
                </Pressable>
                {idx < visible.length - 1 && <View style={styles.resultDivider} />}
            </React.Fragment>)}
            {visible.length === 0 && <Text style={[styles.resultHint, { paddingHorizontal: 12, paddingVertical: 20 }]}>{t('lmc.list.noMatches')}</Text>}
        </ScrollView>
    );

    const mountedPaneNode = (
        <SettingsNavigationContext.Provider value={settingsNav}>
            <FlatSettingsContext.Provider value={true}>
            <PaneFillContext.Provider value={true}>
            <PaneInsetContext.Provider value={paneInset}>
                <View
                    key={section}
                    testID="settings-root-pane"
                    {...(Platform.OS === 'web' && (wentBack || sectionSwitchDir)
                        ? ({ dataSet: { yulorTabPanel: 'true', dir: wentBack ? 'left' : sectionSwitchDir } } as any)
                        : {})}
                    pointerEvents={subpages.length === 0 ? 'auto' : 'none'}
                    style={[styles.pane, subpages.length > 0 && { display: 'none' }]}
                >
                    {pane}
                </View>
                {subpages.map((entry, idx) => {
                    const isTop = idx === subpages.length - 1;
                    return (
                        <View
                            key={entry.id}
                            testID={isTop ? 'settings-active-subpage' : `settings-hidden-subpage-${idx}`}
                            {...(Platform.OS === 'web' && isTop
                                ? ({ dataSet: { yulorTabPanel: 'true', dir: wentBack ? 'left' : 'right' } } as any)
                                : {})}
                            pointerEvents={isTop ? 'auto' : 'none'}
                            style={[styles.pane, !isTop && { display: 'none' }]}
                        >
                            {entry.render()}
                        </View>
                    );
                })}
            </PaneInsetContext.Provider>
            </PaneFillContext.Provider>
            </FlatSettingsContext.Provider>
        </SettingsNavigationContext.Provider>
    );

    React.useEffect(() => {
        setPaneScrolled(false);
    }, [section, subpages.length, q]);

    // Observe nested pane scroll on Web to smoothly collapse the large section
    // title into the top bar without wrapping every child ScrollView.
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const host = paneHostRef.current as unknown as HTMLElement | null;
        if (!host || typeof host.addEventListener !== 'function') return;
        const onScroll = (event: Event) => {
            const target = event.target as HTMLElement | null;
            if (!target || typeof target.scrollTop !== 'number') return;
            const next = target.scrollTop > 22;
            setPaneScrolled((prev) => (prev === next ? prev : next));
        };
        host.addEventListener('scroll', onScroll, true);
        return () => host.removeEventListener('scroll', onScroll, true);
    }, [section, subpages.length, q]);

    const closeButtonNode = (
        <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.settings.close')} hitSlop={touchSlop(HEADER_ICON_SIZE)} dataSet={{ yulorHit: 'icon' }} onPress={close} style={({ pressed }) => [styles.close, pressed && { backgroundColor: colors.rowSelected }]}>
            <YulorIcon name="x" size={18} color={theme.colors.text} />
        </Pressable>
    );

    if (isWide) {
        return (
            <View testID="lmc-settings-dialog" {...webDialog} style={[styles.dialog, { width: Math.min(uiDialog.workspaceWidth, width - insets.left - insets.right - 24), height: Math.min(uiDialog.workspaceHeight, availableHeight * 0.88) }]}>
                <View style={styles.splitShell}>
                    <View style={styles.sidebar}>
                        <Text accessibilityRole="header" style={styles.sidebarTitle}>{t('settings.title')}</Text>
                        <View {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={styles.sidebarSearch}>
                            <YulorIcon name="search" size={14} color={colors.tertiary} />
                            <TextInput
                                accessibilityLabel={t('lmc.settings.search')}
                                placeholder={t('lmc.settings.search')}
                                placeholderTextColor={colors.tertiary}
                                value={query}
                                onChangeText={setQuery}
                                autoCorrect={false}
                                autoCapitalize="none"
                                style={styles.sidebarSearchInput}
                            />
                        </View>
                        <ScrollView style={[styles.sidebarNav, webGutter]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                            <View style={{ position: 'relative' }}>
                                {Platform.OS === 'web' && !q && activeSidebarRect && (
                                    <div
                                        aria-hidden="true"
                                        data-testid="settings-sidebar-active-indicator"
                                        style={{
                                            position: 'absolute',
                                            left: 0,
                                            right: 0,
                                            top: 0,
                                            height: activeSidebarRect.height,
                                            borderRadius: 9,
                                            backgroundColor: colors.rowSelected,
                                            pointerEvents: 'none',
                                            transform: `translate3d(0, ${activeSidebarRect.y}px, 0)`,
                                            transition: tabIndicatorReady
                                                ? 'transform var(--lmc-motion-duration, 210ms) cubic-bezier(.22, 1, .36, 1), height var(--lmc-motion-duration, 180ms) ease'
                                                : 'none',
                                            willChange: 'transform',
                                        }}
                                    />
                                )}
                                {SETTINGS_GROUPS.map((group, groupIdx) => (
                                    <React.Fragment key={group.key}>
                                        {groupIdx > 0 && <View style={styles.sidebarGroupDivider} />}
                                        {group.sections.filter(isSectionAvailable).map((sectionKey) => {
                                            const item = LMC_SETTINGS_SECTIONS.find((s) => s.key === sectionKey)!;
                                            const isSelected = !q && item.key === section;
                                            const useFloatingIndicator = Platform.OS === 'web' && !q && Boolean(activeSidebarRect);
                                            return (
                                                <Pressable
                                                    key={item.key}
                                                    testID={`settings-tab-${item.key}`}
                                                    {...(Platform.OS === 'web' && item.key === 'devices' ? { dataSet: { lmcTourAnchor: 'settings-tab-devices' } } : {})}
                                                    accessibilityRole="tab"
                                                    accessibilityState={{ selected: isSelected }}
                                                    onLayout={(event) => {
                                                        const { y, height: h } = event.nativeEvent.layout;
                                                        sidebarPositions.current[item.key] = { y, height: h };
                                                        if (item.key === section) {
                                                            setActiveSidebarRect((prev) => (prev && prev.y === y && prev.height === h ? prev : { y, height: h }));
                                                        }
                                                    }}
                                                    {...prefetchOnIntent(item.key)}
                                                    onPress={() => select(item.key)}
                                                    style={({ pressed }) => [
                                                        styles.sidebarItem,
                                                        { zIndex: 1 },
                                                        isSelected && !useFloatingIndicator && { backgroundColor: colors.rowSelected },
                                                        pressed && !isSelected && { opacity: 0.72 },
                                                    ]}
                                                >
                                                    <YulorIcon
                                                        name={item.icon}
                                                        size={16.5}
                                                        color={isSelected ? theme.colors.text : theme.colors.textSecondary}
                                                    />
                                                    <Text
                                                        numberOfLines={1}
                                                        style={[
                                                            styles.sidebarItemLabel,
                                                            isSelected && styles.sidebarItemLabelActive,
                                                        ]}
                                                    >
                                                        {tabLabel(item)}
                                                    </Text>
                                                </Pressable>
                                            );
                                        })}
                                    </React.Fragment>
                                ))}
                            </View>
                        </ScrollView>
                    </View>
                    <View style={styles.contentCol}>
                        <View style={[styles.contentHeader, paneScrolled && { borderBottomColor: theme.colors.divider }]}>
                            {!q && activeSubpage ? (
                                <View testID="settings-subpage-header" style={styles.subpageHeaderInline}>
                                    {subpageHeaderInner}
                                </View>
                            ) : (
                                <Text accessibilityRole="header" numberOfLines={1} style={styles.contentHeaderTitle}>
                                    {q ? t('lmc.settings.search') : sectionLabel(current)}
                                </Text>
                            )}
                            {closeButtonNode}
                        </View>
                        <View ref={paneHostRef} style={styles.pane} testID="settings-pane">
                            {q ? searchResultsNode : mountedPaneNode}
                        </View>
                    </View>
                </View>
            </View>
        );
    }

    return (
        <View testID="lmc-settings-dialog" {...webDialog} style={[styles.dialog, { width: Math.min(820, width - insets.left - insets.right - 16), height: Math.min(780, availableHeight * 0.92), borderRadius: 22 }]}>
            <View style={[styles.header, paneScrolled && styles.headerScrolled]}>
                {mobileSearchOpen ? (
                    // Takes the title's place, so opening search never moves the tabs or the pane.
                    <TextInput
                        testID="settings-mobile-search-input"
                        accessibilityLabel={t('lmc.settings.search')}
                        placeholder={t('lmc.settings.search')}
                        placeholderTextColor={colors.tertiary}
                        value={query}
                        onChangeText={setQuery}
                        autoFocus
                        autoCorrect={false}
                        autoCapitalize="none"
                        returnKeyType="search"
                        style={styles.mobileSearchInput}
                    />
                ) : (
                    <Text testID="settings-mobile-title" accessibilityRole="header" numberOfLines={1} style={[styles.title, { flex: 1, minWidth: 0 }]}>
                        {paneScrolled && !activeSubpage ? sectionLabel(current) : t('settings.title')}
                    </Text>
                )}
                {/* The gap is exactly both touch margins, so the two hit areas meet and never overlap. */}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: touchSlop(HEADER_ICON_SIZE) * 2, flexShrink: 0 }}>
                    <Pressable
                        testID="settings-mobile-search-toggle"
                        accessibilityRole="button"
                        accessibilityLabel={mobileSearchOpen ? t('lmc.list.closeSearch') : t('lmc.settings.search')}
                        accessibilityState={{ expanded: mobileSearchOpen }}
                        hitSlop={touchSlop(HEADER_ICON_SIZE)}
                        dataSet={{ yulorHit: 'icon' }}
                        onPress={toggleMobileSearch}
                        style={({ pressed }) => [styles.close, (pressed || mobileSearchOpen) && { backgroundColor: colors.rowSelected }]}
                    >
                        <YulorIcon name="search" size={18} color={theme.colors.text} />
                    </Pressable>
                    {closeButtonNode}
                </View>
            </View>
            <ScrollView ref={nav} horizontal showsHorizontalScrollIndicator={false} style={styles.nav} contentContainerStyle={styles.navContent} keyboardShouldPersistTaps="handled">
                {Platform.OS === 'web' && !q && activeHorizontalTabRect && (
                    <div
                        aria-hidden="true"
                        data-testid="settings-mobile-tab-indicator"
                        style={{
                            position: 'absolute',
                            left: 0,
                            top: activeHorizontalTabRect.y,
                            height: activeHorizontalTabRect.height,
                            width: activeHorizontalTabRect.width,
                            borderRadius: uiRadius.control,
                            backgroundColor: colors.rowSelected,
                            pointerEvents: 'none',
                            transform: `translate3d(${activeHorizontalTabRect.x}px, 0, 0)`,
                            transition: tabIndicatorReady
                                ? `transform var(--lmc-motion-duration, ${uiMotion.base.duration}ms) ${uiMotion.base.easing}, width var(--lmc-motion-duration, ${uiMotion.base.duration}ms) ${uiMotion.base.easing}`
                                : 'none',
                            willChange: 'transform, width',
                        }}
                    />
                )}
                {LMC_SETTINGS_SECTIONS.filter((item) => isSectionAvailable(item.key)).map((item) => {
                    const isSelected = !q && item.key === section;
                    const useFloatingIndicator = Platform.OS === 'web' && !q && Boolean(activeHorizontalTabRect);
                    return (
                        <Pressable
                            key={item.key}
                            testID={`settings-tab-${item.key}`}
                            {...(Platform.OS === 'web' && item.key === 'devices' ? { dataSet: { lmcTourAnchor: 'settings-tab-devices' } } : {})}
                            accessibilityRole="tab"
                            accessibilityState={{ selected: isSelected }}
                            onLayout={(event) => {
                                const { x, y, width: tabWidth, height: tabHeight } = event.nativeEvent.layout;
                                const rect: TabRect = { x, y: y ?? NAV_PADDING_Y, width: tabWidth, height: tabHeight ?? NAV_ITEM_HEIGHT };
                                tabPositions.current[item.key] = rect;
                                if (item.key === section) {
                                    setActiveHorizontalTabRect((prev) => (sameTabRect(prev, rect) ? prev : rect));
                                    nav.current?.scrollTo({ x: Math.max(0, x - 24), animated: false });
                                }
                            }}
                            {...prefetchOnIntent(item.key)}
                            onPress={() => select(item.key)}
                            style={({ pressed }) => [
                                styles.navItem,
                                { zIndex: 1 },
                                isSelected && !useFloatingIndicator && { backgroundColor: colors.rowSelected },
                                pressed && { opacity: 0.7 },
                            ]}
                        >
                            <YulorIcon name={item.icon} size={16.5} color={theme.colors.text} />
                            <Text numberOfLines={1} style={styles.navLabel}>{tabLabel(item)}</Text>
                        </Pressable>
                    );
                })}
            </ScrollView>
            <View ref={paneHostRef} style={styles.pane} testID="settings-pane">
                {q ? searchResultsNode : <>
                    {activeSubpage ? (
                        <View testID="settings-subpage-header" style={styles.subpageHeader}>
                            {subpageHeaderInner}
                        </View>
                    ) : (
                        <View
                            style={[
                                Platform.OS === 'web'
                                    ? ({
                                        transition: 'opacity var(--lmc-motion-duration, 180ms) ease, max-height var(--lmc-motion-duration, 200ms) ease, transform var(--lmc-motion-duration, 200ms) ease',
                                        overflow: 'hidden',
                                        maxHeight: paneScrolled ? 0 : 48,
                                        opacity: paneScrolled ? 0 : 1,
                                        transform: paneScrolled ? 'translate3d(0, -6px, 0)' : 'translate3d(0, 0, 0)',
                                    } as any)
                                    : (paneScrolled ? { height: 0, overflow: 'hidden', opacity: 0 } : undefined),
                            ]}
                        >
                            <Text testID="settings-mobile-large-title" accessibilityRole="header" style={styles.paneLargeTitle}>{sectionLabel(current)}</Text>
                        </View>
                    )}
                    {mountedPaneNode}
                </>}
            </View>
        </View>
    );
}

export function openLmcSettings(requested: LmcSettingsSectionRequest = 'general') {
    const props = {
        section: resolveSection(requested),
        onSectionChange: (next: LmcSettingsSection) => { props.section = next; },
    };
    Modal.show({ component: LmcSettingsDialog, props, blurBackdrop: true, animateExit: true });
}
