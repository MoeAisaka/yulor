import { APP_NAME, APP_PREVIOUS_NAME, APP_REPOSITORY } from '@/brand';
import { openChangelog } from '@/components/lmc/ChangelogDialog';
import { SponsorOverlay } from '@/components/lmc/SponsorDialog';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { YulorLogo } from '@/components/lmc/YulorLogo';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { usePaneInset } from './flatSettings';
import { Typography } from '@/constants/Typography';
import { Switch } from '@/components/Switch';
import { clearWebInputProbeQuery, setWebInputProbeEnabled, webInputProbeQueryEnabled } from '@/utils/webInputProbeBootstrap';
import { openExternalUrl } from '@/utils/openExternalUrl';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { useLocalSettingMutable, useSetting } from '@/sync/storage';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useMultiClick } from '@/hooks/useMultiClick';
import { Modal } from '@/modal';
import { useSettingsNavigation } from './settingsNavigation';
import { getCurrentLanguage, isChineseLanguage, SUPPORTED_LANGUAGES, t } from '@/text';

export function readLmcReleaseMarker(): string | null {
    if (typeof document === 'undefined') return null;
    return document.querySelector('meta[name="lmc-release"]')?.getAttribute('content')
        ?? document.querySelector('meta[name="lmc-web-release"]')?.getAttribute('content')
        ?? null;
}

const styles = StyleSheet.create((theme) => ({
    heroCard: {
        marginTop: 10,
        marginBottom: 8,
        padding: 16,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.075)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.036)' : 'rgba(15, 23, 42, 0.025)',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    heroBody: {
        flex: 1,
        minWidth: 0,
        gap: 3,
    },
    heroTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
    },
    heroName: {
        fontSize: 16,
        lineHeight: 24,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    versionPill: {
        paddingHorizontal: 8,
        paddingVertical: 1.5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.10)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.04)',
    },
    versionPillText: {
        fontSize: 11,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.mono('semiBold'),
    },
    heroSubtitle: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    githubBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.12)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.06)' : theme.colors.surface,
        flexShrink: 0,
    },
    githubBtnText: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
}));

export function AboutPane({ onNavigate }: { onNavigate?: () => void }) {
    const inset = usePaneInset();
    const { theme } = useUnistyles();
    const router = useRouter();
    const settingsNav = useSettingsNavigation();
    const currentAccount = useCurrentLmcAccount();
    const preferredLanguage = useSetting('preferredLanguage');
    const activeLanguage = typeof preferredLanguage === 'string' && preferredLanguage in SUPPORTED_LANGUAGES
        ? preferredLanguage
        : getCurrentLanguage();
    const showSponsor = isChineseLanguage(activeLanguage);
    const [sponsorOpen, setSponsorOpen] = React.useState(false);
    const appVersion = Constants.expoConfig?.version || '1.0.0';
    const marker = readLmcReleaseMarker();
    const [devModeEnabled, setDevModeEnabled] = useLocalSettingMutable('devModeEnabled');
    const [queryEnabled, setQueryEnabled] = React.useState(() => Platform.OS === 'web' && webInputProbeQueryEnabled());
    const enabled = devModeEnabled || queryEnabled;
    const showDeveloperControls = currentAccount.isAdmin || enabled;

    const changeDeveloperMode = (next: boolean) => {
        if (Platform.OS === 'web') {
            clearWebInputProbeQuery();
            setQueryEnabled(false);
            setWebInputProbeEnabled(next);
        }
        setDevModeEnabled(next);
    };
    const tapVersion = useMultiClick(() => {
        if (!currentAccount.isAdmin && !enabled) return;
        const next = !enabled;
        changeDeveloperMode(next);
        Modal.alert(next ? t('lmc.about.devModeOn') : t('lmc.about.devModeOff'));
    }, { requiredClicks: 7 });

    const openGithubRepo = React.useCallback(() => {
        void openExternalUrl(APP_REPOSITORY);
    }, []);
    const openGithubIssues = React.useCallback(() => {
        void openExternalUrl(`${APP_REPOSITORY}/issues`);
    }, []);

    return (
        <View>
            <View style={[styles.heroCard, { marginHorizontal: inset }]} testID="about-brand-hero">
                <YulorLogo
                    size={42}
                    borderRadius={11}
                    accessibilityLabel={APP_NAME}
                    style={{ flexShrink: 0 }}
                />
                <View style={styles.heroBody}>
                    <View style={styles.heroTitleRow}>
                        <Text style={styles.heroName}>{APP_NAME}</Text>
                        <View style={styles.versionPill}>
                            <Text style={styles.versionPillText}>{`v${appVersion}`}</Text>
                        </View>
                    </View>
                    <Text numberOfLines={2} style={styles.heroSubtitle}>
                        {t('lmc.about.heroTagline', { previousName: APP_PREVIOUS_NAME })}
                    </Text>
                </View>
                <Pressable
                    testID="about-github-hero-button"
                    accessibilityRole="link"
                    accessibilityLabel={t('lmc.about.githubRepo')}
                    onPress={openGithubRepo}
                    style={({ pressed }) => [styles.githubBtn, pressed && { opacity: 0.72 }]}
                >
                    <Ionicons name="logo-github" size={15} color={theme.colors.text} />
                    <Text style={styles.githubBtnText}>GitHub</Text>
                    <Ionicons name="open-outline" size={13} color={theme.colors.textSecondary} />
                </Pressable>
            </View>

            <ItemGroup footer={t('lmc.settings.selfHostBlurb')}>
                <Item
                    title={t('lmc.about.changelog')}
                    subtitle={t('lmc.about.changelogSubtitle')}
                    leftElement={<Ionicons name="newspaper-outline" size={18} color={theme.colors.textSecondary} />}
                    onPress={() => (settingsNav ? settingsNav.openChangelog() : openChangelog())}
                />
                <Item
                    title={t('lmc.about.githubIssues')}
                    subtitle={t('lmc.about.githubIssuesSubtitle')}
                    leftElement={<Ionicons name="chatbubble-ellipses-outline" size={18} color={theme.colors.textSecondary} />}
                    rightElement={<Ionicons name="open-outline" size={16} color={theme.colors.textSecondary} />}
                    showChevron={false}
                    onPress={openGithubIssues}
                />
                {showSponsor && (
                    <Item
                        title={t('lmc.about.sponsor')}
                        subtitle={t('lmc.about.sponsorSubtitle')}
                        leftElement={<Ionicons name="cafe-outline" size={18} color={theme.dark ? '#FBBF24' : '#B45309'} />}
                        onPress={() => setSponsorOpen(true)}
                    />
                )}
                <Item
                    title={t('lmc.about.webVersion')}
                    subtitle={marker ?? t('lmc.about.localBuild')}
                    detail={appVersion}
                    leftElement={<Ionicons name="code-slash-outline" size={18} color={theme.colors.textSecondary} />}
                    showChevron={false}
                    showDivider={showDeveloperControls}
                    onPress={tapVersion}
                />
                {showDeveloperControls && (
                    <Item
                        title={t('lmc.about.developerMode')}
                        subtitle={t('lmc.about.developerModeSubtitle')}
                        rightElement={<Switch value={enabled} onValueChange={changeDeveloperMode} />}
                        showChevron={false}
                        showDivider={enabled}
                    />
                )}
                {showDeveloperControls && enabled && (
                    <Item
                        title={t('lmc.about.devTools')}
                        showDivider={false}
                        onPress={() => { onNavigate?.(); router.push('/dev'); }}
                    />
                )}
            </ItemGroup>
            {showSponsor && (
                <SponsorOverlay visible={sponsorOpen} onClose={() => setSponsorOpen(false)} />
            )}
        </View>
    );
}
