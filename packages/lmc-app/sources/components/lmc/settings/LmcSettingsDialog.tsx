import * as React from 'react';
import { Keyboard, Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import GeneralSettingsScreen from '@/app/(app)/settings/general';
import ConversationSettingsScreen from '@/app/(app)/settings/conversation';
import AppearanceSettingsScreen from '@/app/(app)/settings/appearance';
import AgentsSettingsScreen from '@/app/(app)/settings/agents';
import AccountSettings from '@/app/(app)/settings/account';
import { ChangelogDialog } from '../ChangelogDialog';
import { MachineDialog } from '../MachineDialog';
import { MembersDialog } from '../MembersDialog';
import { LanSshGuideDialog } from '../LanSshGuideDialog';
import { ResourceSharingDialog, ResourceSharingList } from '../ResourceSharingDialog';
import { DevicesUpgradePane } from './DevicesUpgradePane';
import { MarketplacePane } from './MarketplacePane';
import { AboutPane } from './AboutPane';
import { lmcColors } from '../lmcColors';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useSetting } from '@/sync/storage';
import { lmcElevation, lmcSurfaceBorder } from '../elevation';
import { FlatSettingsContext } from './flatSettings';
import {
    SettingsNavigationContext,
    type SettingsNavigationController,
    type SettingsSubpageInput,
} from './settingsNavigation';
import { getCurrentLanguage, isChineseLanguage, SUPPORTED_LANGUAGES, t } from '@/text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type LmcSettingsSection = 'general' | 'appearance' | 'conversation' | 'devices' | 'agents' | 'marketplace' | 'account' | 'about';

// Resolve labels when read so account language restoration also reaches the tabs.
export const LMC_SETTINGS_SECTIONS: { key: LmcSettingsSection; label: string; icon: keyof typeof Ionicons.glyphMap; keywords: string }[] = [
    { key: 'general', get label() { return t('lmc.settings.general'); }, icon: 'settings-outline', get keywords() { return t('lmc.settings.generalKeywords'); } },
    { key: 'appearance', get label() { return t('lmc.settings.appearance'); }, icon: 'color-palette-outline', get keywords() { return t('lmc.settings.appearanceKeywords'); } },
    { key: 'conversation', get label() { return t('lmc.settings.conversation'); }, icon: 'chatbubbles-outline', get keywords() { return t('lmc.settings.conversationKeywords'); } },
    { key: 'devices', get label() { return t('lmc.settings.devices'); }, icon: 'laptop-outline', get keywords() { return t('lmc.settings.devicesKeywords'); } },
    { key: 'agents', get label() { return t('lmc.settings.agents'); }, icon: 'options-outline', get keywords() { return t('lmc.settings.agentsKeywords'); } },
    { key: 'marketplace', get label() { return t('lmc.settings.marketplace'); }, icon: 'storefront-outline', get keywords() { return t('lmc.settings.marketplaceKeywords'); } },
    { key: 'account', get label() { return t('lmc.settings.account'); }, icon: 'person-circle-outline', get keywords() { return t('lmc.settings.accountKeywords'); } },
    { key: 'about', get label() { return t('lmc.settings.about'); }, icon: 'information-circle-outline', get keywords() { return t('lmc.settings.aboutKeywords'); } },
];

const SETTINGS_GROUPS: Array<{ key: string; sections: LmcSettingsSection[] }> = [
    { key: 'preferences', sections: ['general', 'appearance', 'conversation'] },
    { key: 'workspace', sections: ['devices', 'agents', 'marketplace'] },
    { key: 'account', sections: ['account', 'about'] },
];

const styles = StyleSheet.create((theme) => ({
    dialog: { borderRadius: 16, overflow: 'hidden', backgroundColor: theme.colors.surface, ...lmcElevation(theme, 3), ...lmcSurfaceBorder(theme) },
    splitShell: { flex: 1, flexDirection: 'row', minHeight: 0 },
    sidebar: {
        width: 214,
        flexShrink: 0,
        borderRightWidth: StyleSheet.hairlineWidth,
        borderRightColor: theme.colors.divider,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.022)' : 'rgba(15, 23, 42, 0.018)',
        paddingTop: 14,
        paddingBottom: 12,
    },
    sidebarTitle: { fontSize: 17, lineHeight: 24, color: theme.colors.text, paddingHorizontal: 16, paddingBottom: 10, ...Typography.default('semiBold') },
    sidebarSearch: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        paddingHorizontal: 10,
        height: 32,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.035)' : theme.colors.surface,
        marginHorizontal: 12,
        marginBottom: 10,
    },
    sidebarSearchInput: { flex: 1, minWidth: 0, height: '100%', fontSize: 13.5, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}) },
    sidebarNav: { flex: 1, paddingHorizontal: 10 },
    sidebarGroupDivider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.divider, marginVertical: 8, marginHorizontal: 6, opacity: 0.7 },
    sidebarItem: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 10, paddingVertical: 8, minHeight: 36, borderRadius: 9, marginVertical: 1 },
    sidebarItemLabel: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
    sidebarItemLabelActive: { color: theme.colors.text, ...Typography.default('semiBold') },
    contentCol: { flex: 1, minWidth: 0, minHeight: 0 },
    contentHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        paddingLeft: 18,
        paddingRight: 10,
        minHeight: 52,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.divider,
    },
    contentHeaderTitle: { flex: 1, minWidth: 0, fontSize: 16.5, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16, paddingRight: 10, minHeight: 50 },
    headerScrolled: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider },
    title: { fontSize: 17, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') },
    paneLargeTitle: { fontSize: 23, lineHeight: 30, color: theme.colors.text, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 4, letterSpacing: -0.3, ...Typography.default('semiBold') },
    close: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    search: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, height: 34, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider, marginHorizontal: 12, marginTop: 7, marginBottom: 6 },
    searchInput: { flex: 1, minWidth: 0, height: '100%', fontSize: 14.5, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}) },
    nav: { flexGrow: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider },
    navContent: { gap: 4, paddingHorizontal: 12, paddingBottom: 6 },
    navItem: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, paddingVertical: 6, minHeight: 34, borderRadius: 9 },
    navLabel: { fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default() },
    pane: { flex: 1, minWidth: 0, minHeight: 0 },
    paneTitle: { fontSize: 17, lineHeight: 24, color: theme.colors.text, paddingHorizontal: 18, paddingTop: 14, paddingBottom: 8, ...Typography.default('semiBold') },
    subpageHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 8, minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider },
    subpageHeaderInline: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
    backButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingLeft: 8,
        paddingRight: 12,
        paddingVertical: 5,
        minHeight: 32,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.08)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.028)',
    },
    backLabel: { fontSize: 13.5, lineHeight: 19, ...Typography.default('semiBold') },
    breadcrumbs: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 },
    breadcrumbButton: { flexShrink: 1, minWidth: 0, paddingHorizontal: 6, paddingVertical: 3, borderRadius: 7 },
    breadcrumbLink: { fontSize: 13.5, lineHeight: 19, color: theme.colors.textSecondary, ...Typography.default() },
    subpageTitle: { flexShrink: 1, fontSize: 14.5, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') },
    results: { paddingHorizontal: 10, paddingTop: 6, paddingBottom: 20 },
    result: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 12, marginVertical: 2, borderRadius: 10 },
    resultDivider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.divider, opacity: 0.55, marginHorizontal: 12 },
    resultHint: { fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary, marginTop: 3, ...Typography.default() },
}));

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
    section?: LmcSettingsSection;
    onSectionChange?: (section: LmcSettingsSection) => void;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const currentAccount = useCurrentLmcAccount();
    const preferredLanguage = useSetting('preferredLanguage');
    const activeLanguage = typeof preferredLanguage === 'string' && preferredLanguage in SUPPORTED_LANGUAGES
        ? preferredLanguage
        : getCurrentLanguage();
    const showSponsor = isChineseLanguage(activeLanguage);
    const { width, height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const [section, setSection] = React.useState<LmcSettingsSection>(initial);
    const [query, setQuery] = React.useState('');
    const [subpages, setSubpages] = React.useState<MountedSubpage[]>([]);
    const [paneScrolled, setPaneScrolled] = React.useState(false);
    const paneHostRef = React.useRef<View>(null);
    const nextSubpageId = React.useRef(1);
    const nav = React.useRef<ScrollView>(null);
    const tabPositions = React.useRef<Partial<Record<LmcSettingsSection, number>>>({});
    const q = query.trim().toLowerCase();
    // Search the names people see in the panes, as well as category aliases.
    // Results navigate to existing controls instead of mounting every pane
    // (and starting device/account requests) for a search.
    const terms: Record<LmcSettingsSection, string[]> = {
        general: [t('settingsLanguage.currentLanguage'), t('settingsFeatures.commandPalette')],
        appearance: [
            t('settings.appearance'), t('personalization.title'), t('personalization.chrome'), t('personalization.terminal'),
            t('personalization.readingStyle'), t('personalization.motion'), t('personalization.typography'),
            t('personalization.uiFont'), t('personalization.codeFont'), t('personalization.textSize'), t('personalization.lineHeight'),
            t('personalization.colors'), t('personalization.accent'), t('settingsAppearance.userMessageBubbleColor'),
            t('personalization.layout'), t('personalization.density'), t('personalization.sidebarWidth'),
            t('personalization.contentWidth'), t('personalization.zen'), t('personalization.reset'),
        ],
        conversation: [
            t('settingsAppearance.input'), t('settingsAppearance.alwaysShowContextSize'), t('settingsFeatures.enterToSend'),
            t('settingsAppearance.display'), t('settingsAppearance.groupSessionsByEngine'), t('settingsAppearance.compactToolCalls'),
            t('settingsFeatures.fileDiffsSidebar'), t('settingsFeatures.groupToolCalls'), t('settingsAppearance.showLineNumbersInToolViews'),
            t('lmc.interactive.settingTitle'), t('lmc.interactive.settingSubtitle'),
        ],
        devices: [t('lmc.menu.devices'), t('lmc.devices.detail'), t('lmc.lanSsh.title'), 'SSH'],
        agents: [t('localFeatures.model'), t('localFeatures.effort'), t('localFeatures.permission'), 'Claude Code', 'Codex'],
        marketplace: [t('lmc.settings.marketplace'), 'MCP', 'Skills', 'Workflows', 'Nowledge Mem', 'nmem', 'DingTalk', '钉钉', '云效', 'Figma', 'GitHub'],
        account: [
            t('lmc.profile.section'),
            t('lmc.profile.name'),
            t('lmc.profile.changeAvatar'),
            t('lmc.account.mySharing'),
            ...(currentAccount.isAdmin ? [t('lmc.account.members')] : []),
            t('lmc.account.connectDevice'),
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
    const visible = LMC_SETTINGS_SECTIONS.filter((s) => [s.label, s.keywords, ...terms[s.key]].some(text => text.toLowerCase().includes(q)));
    const current = LMC_SETTINGS_SECTIONS.find((s) => s.key === section)!;
    const close = React.useCallback(() => onClose?.(), [onClose]);
    const pushSubpage = React.useCallback((entry: SettingsSubpageInput) => {
        Keyboard.dismiss();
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
        setSubpages((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
    }, []);
    const popToIndex = React.useCallback((index: number) => {
        Keyboard.dismiss();
        setSubpages((prev) => (index < 0 ? [] : prev.slice(0, index + 1)));
    }, []);
    const resetSubpages = React.useCallback(() => {
        Keyboard.dismiss();
        setSubpages([]);
    }, []);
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
                render: () => <ChangelogDialog onClose={popSubpage} />,
            }),
        openMachineDetails: (machineId: string) =>
            pushSubpage({
                key: `machine:${machineId}`,
                title: t('lmc.dialogs.machineDetails'),
                render: () => <MachineDialog machineId={machineId} onClose={popSubpage} />,
            }),
        openMembers: () =>
            pushSubpage({
                key: 'members',
                title: t('lmc.sharing.membersTitle'),
                render: () => <MembersDialog onClose={popSubpage} />,
            }),
        openLanSshGuide: () =>
            pushSubpage({
                key: 'lan-ssh-guide',
                title: t('lmc.lanSsh.title'),
                render: () => <LanSshGuideDialog onClose={popSubpage} />,
            }),
        openResourceSharingList: (ownerId?: string, ownerLabel?: string) =>
            pushSubpage({
                key: `sharing-list:${ownerId ?? 'self'}`,
                title: ownerId
                    ? ownerLabel
                        ? `${ownerLabel} · ${t('lmc.sharing.sharedResources')}`
                        : t('lmc.sharing.resourceSharingTitle')
                    : t('lmc.account.mySharing'),
                render: () => <ResourceSharingList ownerId={ownerId} onClose={popSubpage} />,
            }),
        openResourceSharing: (kind, id, options) =>
            pushSubpage({
                key: `sharing-item:${kind}:${id}`,
                title: t('lmc.sharing.settingsTitle'),
                render: () => (
                    <ResourceSharingDialog
                        kind={kind}
                        id={id}
                        onClose={popSubpage}
                        onSaved={options?.onSaved}
                    />
                ),
            }),
    }), [close, popSubpage, popToIndex, pushSubpage, resetSubpages]);

    const select = React.useCallback((next: LmcSettingsSection) => {
        Keyboard.dismiss();
        setSubpages([]);
        setSection(next);
        onSectionChange?.(next);
        setQuery('');
    }, [onSectionChange]);
    React.useEffect(() => {
        nav.current?.scrollTo({ x: Math.max(0, (tabPositions.current[section] ?? 0) - 12), animated: false });
    }, [section, width]);
    const availableHeight = Math.max(0, height - insets.top - insets.bottom);
    const isWide = width >= 680;
    const tabLabel = (item: typeof current) => item.key === 'devices' ? t('settings.machines')
        : item.key === 'account' ? t('settings.account') : item.label;
    const activeSubpage = subpages[subpages.length - 1];

    const pane = section === 'general' ? <GeneralSettingsScreen />
        : section === 'appearance' ? <AppearanceSettingsScreen />
        : section === 'conversation' ? <ConversationSettingsScreen />
        : section === 'agents' ? <AgentsSettingsScreen onNavigate={close} />
        : section === 'marketplace' ? <MarketplacePane onCloseSettings={close} />
        : section === 'account' ? <AccountSettings onNavigate={close} />
        : section === 'devices' ? <ScrollView><DevicesUpgradePane onNavigate={close} /></ScrollView>
        : <ScrollView><AboutPane onNavigate={close} /></ScrollView>;

    const subpageHeaderInner = activeSubpage ? (
        <>
            <Pressable
                testID="settings-back-button"
                accessibilityRole="button"
                accessibilityLabel={t('common.back')}
                onPress={popSubpage}
                style={({ pressed }) => [styles.backButton, pressed && { backgroundColor: colors.rowSelected }]}
            >
                <Ionicons name="chevron-back" size={17} color={theme.colors.textLink ?? colors.brand} />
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
                        <Ionicons name="chevron-forward" size={14} color={colors.tertiary} />
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => popToIndex(idx)}
                            style={({ pressed }) => [styles.breadcrumbButton, pressed && { opacity: 0.6 }]}
                        >
                            <Text numberOfLines={1} style={styles.breadcrumbLink}>{entry.title}</Text>
                        </Pressable>
                    </React.Fragment>
                ))}
                <Ionicons name="chevron-forward" size={14} color={colors.tertiary} />
                <Text accessibilityRole="header" numberOfLines={1} style={styles.subpageTitle}>{activeSubpage.title}</Text>
            </View>
        </>
    ) : null;

    const searchResultsNode = (
        <ScrollView contentContainerStyle={styles.results} keyboardShouldPersistTaps="handled">
            {visible.map((item, idx) => <React.Fragment key={item.key}>
                <Pressable accessibilityRole="button" onPress={() => select(item.key)} style={({ pressed }) => [styles.result, Platform.OS !== 'web' && pressed && { opacity: 0.6 }]}>
                    <Ionicons name={item.icon} size={19} color={theme.colors.text} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.navLabel}>{item.label}</Text>
                        <Text style={styles.resultHint}>{terms[item.key].filter(text => text.toLowerCase().includes(q)).join(' · ') || item.keywords}</Text>
                    </View>
                    <Ionicons name="chevron-forward" size={16} color={theme.colors.textSecondary} />
                </Pressable>
                {idx < visible.length - 1 && <View style={styles.resultDivider} />}
            </React.Fragment>)}
            {visible.length === 0 && <Text style={[styles.resultHint, { paddingHorizontal: 12, paddingVertical: 20 }]}>{t('lmc.list.noMatches')}</Text>}
        </ScrollView>
    );

    const mountedPaneNode = (
        <SettingsNavigationContext.Provider value={settingsNav}>
            <FlatSettingsContext.Provider value={true}>
                <View
                    key={section}
                    testID="settings-root-pane"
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
                            pointerEvents={isTop ? 'auto' : 'none'}
                            style={[styles.pane, !isTop && { display: 'none' }]}
                        >
                            {entry.render()}
                        </View>
                    );
                })}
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
        <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.settings.close')} onPress={close} style={({ pressed }) => [styles.close, pressed && { backgroundColor: colors.rowSelected }]}>
            <Ionicons name="close" size={20} color={theme.colors.text} />
        </Pressable>
    );

    if (isWide) {
        return (
            <View testID="lmc-settings-dialog" style={[styles.dialog, { width: Math.min(880, width - insets.left - insets.right - 24), height: Math.min(720, availableHeight * 0.86) }]}>
                <View style={styles.splitShell}>
                    <View style={styles.sidebar}>
                        <Text accessibilityRole="header" style={styles.sidebarTitle}>{t('settings.title')}</Text>
                        <View {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={styles.sidebarSearch}>
                            <Ionicons name="search-outline" size={15} color={colors.tertiary} />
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
                        <ScrollView style={styles.sidebarNav} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                            {SETTINGS_GROUPS.map((group, groupIdx) => (
                                <React.Fragment key={group.key}>
                                    {groupIdx > 0 && <View style={styles.sidebarGroupDivider} />}
                                    {group.sections.map((sectionKey) => {
                                        const item = LMC_SETTINGS_SECTIONS.find((s) => s.key === sectionKey)!;
                                        const isSelected = !q && item.key === section;
                                        return (
                                            <Pressable
                                                key={item.key}
                                                testID={`settings-tab-${item.key}`}
                                                {...(Platform.OS === 'web' && item.key === 'devices' ? { dataSet: { lmcTourAnchor: 'settings-tab-devices' } } : {})}
                                                accessibilityRole="tab"
                                                accessibilityState={{ selected: isSelected }}
                                                onPress={() => select(item.key)}
                                                style={({ pressed }) => [
                                                    styles.sidebarItem,
                                                    isSelected && { backgroundColor: colors.rowSelected },
                                                    pressed && !isSelected && { opacity: 0.72 },
                                                ]}
                                            >
                                                <Ionicons
                                                    name={item.icon}
                                                    size={17}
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
                        </ScrollView>
                    </View>
                    <View style={styles.contentCol}>
                        <View style={styles.contentHeader}>
                            {!q && activeSubpage ? (
                                <View testID="settings-subpage-header" style={styles.subpageHeaderInline}>
                                    {subpageHeaderInner}
                                </View>
                            ) : (
                                <Text accessibilityRole="header" numberOfLines={1} style={styles.contentHeaderTitle}>
                                    {q ? t('lmc.settings.search') : current.label}
                                </Text>
                            )}
                            {closeButtonNode}
                        </View>
                        <View style={styles.pane} testID="settings-pane">
                            {q ? searchResultsNode : mountedPaneNode}
                        </View>
                    </View>
                </View>
            </View>
        );
    }

    return (
        <View testID="lmc-settings-dialog" style={[styles.dialog, { width: Math.min(820, width - insets.left - insets.right - 16), height: Math.min(780, availableHeight * 0.92), borderRadius: 22 }]}>
            <View style={[styles.header, paneScrolled && styles.headerScrolled]}>
                <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
                        {paneScrolled && !q && !activeSubpage && section !== 'marketplace' ? current.label : t('settings.title')}
                    </Text>
                </View>
                {closeButtonNode}
            </View>
            <View {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={styles.search}>
                <Ionicons name="search-outline" size={18} color={colors.tertiary} />
                <TextInput accessibilityLabel={t('lmc.settings.search')} placeholder={t('lmc.settings.search')} placeholderTextColor={colors.tertiary} value={query} onChangeText={setQuery} autoCorrect={false} autoCapitalize="none" style={styles.searchInput} />
            </View>
            <ScrollView ref={nav} horizontal showsHorizontalScrollIndicator={false} style={styles.nav} contentContainerStyle={styles.navContent} keyboardShouldPersistTaps="handled">
                {LMC_SETTINGS_SECTIONS.map((item) => (
                    <Pressable
                        key={item.key}
                        testID={`settings-tab-${item.key}`}
                        {...(Platform.OS === 'web' && item.key === 'devices' ? { dataSet: { lmcTourAnchor: 'settings-tab-devices' } } : {})}
                        accessibilityRole="tab"
                        accessibilityState={{ selected: !q && item.key === section }}
                        onLayout={(event) => {
                            const x = event.nativeEvent.layout.x;
                            tabPositions.current[item.key] = x;
                            if (item.key === section) nav.current?.scrollTo({ x: Math.max(0, x - 12), animated: false });
                        }}
                        onPress={() => select(item.key)}
                        style={({ pressed }) => [styles.navItem, !q && item.key === section && { backgroundColor: colors.rowSelected }, pressed && { opacity: 0.7 }]}
                    >
                        <Ionicons name={item.icon} size={17} color={theme.colors.text} />
                        <Text numberOfLines={1} style={styles.navLabel}>{tabLabel(item)}</Text>
                    </Pressable>
                ))}
            </ScrollView>
            <View ref={paneHostRef} style={styles.pane} testID="settings-pane">
                {q ? searchResultsNode : <>
                    {activeSubpage ? (
                        <View testID="settings-subpage-header" style={styles.subpageHeader}>
                            {subpageHeaderInner}
                        </View>
                    ) : section !== 'marketplace' ? (
                        <View
                            style={[
                                Platform.OS === 'web'
                                    ? ({
                                        transition: 'opacity 180ms ease, max-height 200ms ease, transform 200ms ease',
                                        overflow: 'hidden',
                                        maxHeight: paneScrolled ? 0 : 48,
                                        opacity: paneScrolled ? 0 : 1,
                                        transform: paneScrolled ? 'translate3d(0, -6px, 0)' : 'translate3d(0, 0, 0)',
                                    } as any)
                                    : (paneScrolled ? { height: 0, overflow: 'hidden', opacity: 0 } : undefined),
                            ]}
                        >
                            <Text accessibilityRole="header" style={styles.paneLargeTitle}>{current.label}</Text>
                        </View>
                    ) : null}
                    {mountedPaneNode}
                </>}
            </View>
        </View>
    );
}

export function openLmcSettings(section: LmcSettingsSection = 'general') {
    const props = {
        section,
        onSectionChange: (next: LmcSettingsSection) => { props.section = next; },
    };
    Modal.show({ component: LmcSettingsDialog, props, blurBackdrop: true, animateExit: true });
}
