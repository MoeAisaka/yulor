import { openLmcSettings } from '@/components/lmc/settings/LmcSettingsDialog';
import * as React from 'react';
import { View, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { usePathname } from 'expo-router';
import { standalonePageOf } from '@/utils/lmc/standalonePages';
import { openAccountMenu } from './AccountMenu';
import { StyleSheet } from 'react-native-unistyles';
import { useShellTheme } from './shellSkinContext';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useAllMachines, useIsDataReady, useProfile, useSetting, useSharedMachines } from '@/sync/storage';
import { filterVisibleQuotaProviders } from '@/sync/quotaDisplay';
import { getAvatarUrl, getDisplayName } from '@/sync/profile';
import { lmcColors } from './lmcColors';
import { machineAgentVersion } from '@/utils/lmc/deviceEngineGroups';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { useAccountQuota } from '@/sync/useAccountQuota';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useOpenFeedbackCount } from '@/sync/apiFeedback';
import { useCommunityFeatures } from '@/sync/useMemberHonors';
import { uiTones } from '@/components/ui/tokens';
import { useYulorTier } from '@/sync/useYulorTier';
import { getYulorTierCopy } from '@/utils/lmc/yulorTierCopy';
import { MemberQuotaRings, QuotaRings } from './QuotaRings';
import { TierAvatar } from './YulorTierCard';
import { useMemberWeeklyQuota } from './MemberResourceCard';
import { measureUntransformedElementRect } from './PopoverPresence';

/** What the row spends before the name and the rings: its padding, the ringed avatar, the chevron and three gaps. */
const ROW_CHROME = 20 + 36 + 16 + 3 * 10;
/** Room the name and its subtitle keep however many subscriptions there are. */
const NAME_ROOM = 120;

const styles = StyleSheet.create((theme) => ({
    row: {
        width: '100%',
        alignSelf: 'stretch',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 12,
        overflow: 'visible',
    },
    rowPressed: { backgroundColor: theme.colors.surfacePressed },
    name: { fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') },
    sub: { fontSize: 11, lineHeight: 14, color: theme.colors.textSecondary, ...Typography.default() },
}));

/**
 * The single account + settings entry at the bottom of the session list.
 * The user asked for settings to live behind the avatar row instead of a
 * separate item, so the subtitle says what is behind it.
 */
export const AccountSettingsRow = React.memo(({ onNavigate, menuCardRef, menuPanelRef }: {
    onNavigate?: () => void;
    menuCardRef?: React.RefObject<View | null>;
    menuPanelRef?: React.RefObject<View | null>;
}) => {
    const theme = useShellTheme('sidebar');
    const colors = lmcColors(theme);
    // One of the pages its menu leads to is open.
    const active = standalonePageOf(usePathname()) !== null;
    const rowRef = React.useRef<View>(null);
    const profile = useProfile();
    const machines = useAllMachines({ includeOffline: true });
    const sharedMachines = useSharedMachines({ includeOffline: true });
    const isDataReady = useIsDataReady();
    const currentAccount = useCurrentLmcAccount();
    const showQuota = currentAccount.showQuota;
    const isAdminView = currentAccount.isAdmin === true || currentAccount.role === 'co_admin' || showQuota;
    const quota = useAccountQuota({ enabled: showQuota });
    // Admins and co-admins get a quiet dot when product feedback is waiting for triage.
    const community = useCommunityFeatures(currentAccount.accountId !== null);
    const openFeedbackCount = useOpenFeedbackCount(isAdminView && community.feedbackBoardEnabled);
    // Non-admin members see sanitized weekly quota rings (and tight-dot fallback when rings aren't loaded)
    // whenever the team community switch `memberWeeklyQuotaEnabled` is ON.
    const memberWeeklyQuotaEligible = !showQuota
        && (currentAccount.role === 'member' || currentAccount.role === 'executive' || currentAccount.role === 'co_admin')
        && community.memberWeeklyQuotaEnabled === true;
    const memberWeeklyQuota = useMemberWeeklyQuota(currentAccount.accountId, memberWeeklyQuotaEligible);
    const hasMemberRings = memberWeeklyQuotaEligible && Boolean(memberWeeklyQuota && memberWeeklyQuota.engines.length > 0);
    const weeklyQuotaTight = memberWeeklyQuotaEligible && !hasMemberRings && memberWeeklyQuota?.overallStatus === 'tight';
    const tones = uiTones(theme);
    const zh = isChineseLanguage();
    const tierState = useYulorTier();
    const tierCopy = getYulorTierCopy(getCurrentLanguage());
    const hiddenQuotaProviders = useSetting('hiddenQuotaProviders');
    const [rowWidth, setRowWidth] = React.useState(0);
    const ownIds = new Set(machines.map((m) => m.id));
    const onlineOwn = machines.filter((m) => m.active);
    const onlineShared = sharedMachines.filter((m) => m.active && !ownIds.has(m.id));
    const onlineCount = onlineOwn.length + onlineShared.length;
    const profileDisplayName = getDisplayName(profile);
    const displayName = profileDisplayName || currentAccount.username || 'Yulor';
    const avatarUrl = getAvatarUrl(profile);
    const versions = new Set(onlineOwn.map(machineAgentVersion).filter(Boolean) as string[]);
    const versionText = versions.size === 1 ? `Agent ${[...versions][0]}` : versions.size > 1 ? t('lmc.menu.agentVersionMismatch') : null;
    // "0 devices online" during hydration reads as a failure; say nothing yet.
    // With the quota rings in the row there is room only for what cannot be
    // read elsewhere: the device count, and a version mismatch if there is one.
    const withRings = showQuota && filterVisibleQuotaProviders(quota.snapshot?.providers, hiddenQuotaProviders).length > 0;
    const onlineLabel = t('lmc.menu.devicesOnline', { count: onlineCount });
    const memberDeviceLabel = tierState.loaded
        ? (tierState.summary.boundDeviceCount > 0
            ? tierCopy.statusPlus(tierState.summary.boundDeviceCount)
            : tierCopy.statusBasic)
        : null;
    const handleLabel = currentAccount.username && displayName !== currentAccount.username
        ? `@${currentAccount.username}`
        : (!showQuota && currentAccount.role === 'member'
            ? t('lmc.sharing.roleMember')
            : (!showQuota && currentAccount.role === 'executive'
                ? t('lmc.sharing.roleExecutive')
                : (!showQuota && currentAccount.role === 'co_admin' ? t('lmc.sharing.roleCoAdmin') : null)));
    const subtitle = isAdminView
        ? (isDataReady
            ? (withRings
                ? [versions.size > 1 ? versionText : null, onlineLabel]
                : showQuota
                    ? [t('lmc.menu.settings'), versionText, onlineLabel]
                    : [handleLabel, onlineLabel]).filter(Boolean).join(' · ')
            : (handleLabel || t('lmc.menu.settings')))
        : (memberDeviceLabel
            ? [handleLabel, memberDeviceLabel].filter(Boolean).join(' · ')
            : (handleLabel || t('lmc.menu.settings')));
    const resolvedTier = tierState.loaded ? tierState.summary.tier : null;
    const hasCompanionUpdate = tierState.loaded && tierState.summary.outdatedCompanionCount > 0;
    const memberQuotaA11y = hasMemberRings && memberWeeklyQuota
        ? memberWeeklyQuota.engines
            .map((e) => `${e.engine === 'claude' ? 'Claude' : e.engine === 'gemini' ? 'Antigravity' : 'Codex'} ${Math.round(Math.max(0, Math.min(100, e.remainingPct)))}%`)
            .join(' · ')
        : null;
    const rowA11yLabel = [
        t('lmc.list.accountAndSettings'),
        resolvedTier ? tierCopy.tiers[resolvedTier].title : null,
        memberQuotaA11y,
    ].filter(Boolean).join(' · ');

    return (
        <Pressable
            testID="account-settings-row-trigger"
            {...(Platform.OS === 'web' ? { dataSet: { accountMenuTrigger: 'true' } } : {})}
            interaction="control"
            accessibilityRole="button"
            accessibilityLabel={rowA11yLabel}
            ref={rowRef}
            onPress={() => {
                // The same quota menu is available from the phone drawer and desktop sidebar.
                if (Platform.OS === 'web') {
                    const anchorNode = menuCardRef?.current ?? rowRef.current;
                    if (menuPanelRef?.current) {
                        // Use the phone drawer's settled (untransformed) horizontal bounds so
                        // tapping during its slide-in animation never clamps left to 8px.
                        const panelBounds = measureUntransformedElementRect(menuPanelRef.current);
                        if (panelBounds) {
                            const rowEl = anchorNode as unknown as Partial<HTMLElement> | null;
                            if (rowEl && typeof rowEl.getBoundingClientRect === 'function') {
                                const rowRect = rowEl.getBoundingClientRect();
                                openAccountMenu({
                                    x: panelBounds.x,
                                    y: rowRect.top,
                                    width: panelBounds.width,
                                    panelTop: panelBounds.y,
                                    cardRadius: 24,
                                    onNavigate,
                                });
                                return;
                            }
                            anchorNode?.measureInWindow((_x, y) => {
                                openAccountMenu({
                                    x: panelBounds.x,
                                    y,
                                    width: panelBounds.width,
                                    panelTop: panelBounds.y,
                                    cardRadius: 24,
                                    onNavigate,
                                });
                            });
                            return;
                        }
                    }
                    anchorNode?.measureInWindow((x, y, width) => {
                        if (menuPanelRef?.current) {
                            // Match the phone drawer's top and horizontal bounds,
                            // keeping the original account entry visible below it.
                            menuPanelRef.current.measureInWindow((panelX, panelY, panelWidth) => {
                                openAccountMenu({ x: panelX, y, width: panelWidth, panelTop: panelY, cardRadius: 24, onNavigate });
                            });
                        } else {
                            openAccountMenu({ x, y, width, cardRadius: menuCardRef?.current ? 16 : 12, onNavigate });
                        }
                    });
                    return;
                }
                onNavigate?.(); openLmcSettings();
            }}
            aria-current={active ? 'page' : undefined}
            onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}
            style={({ pressed }) => [
                styles.row,
                Platform.OS === 'web' && ({ cursor: 'pointer', userSelect: 'none' } as any),
                active && { backgroundColor: colors.rowSelected },
                Platform.OS !== 'web' && pressed && styles.rowPressed,
            ]}
        >
            <View pointerEvents="none" style={{ flexShrink: 0, overflow: 'visible', zIndex: 2 }}>
                <TierAvatar
                    size={30}
                    avatarUrl={avatarUrl}
                    fallbackInitial={displayName.trim().charAt(0).toUpperCase()}
                    fallbackBg={colors.brand}
                    tier={resolvedTier}
                    hasCompanionUpdate={hasCompanionUpdate}
                    testID="account-row-avatar"
                />
            </View>
            <View pointerEvents="none" style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.name}>{displayName}</Text>
                <Text numberOfLines={1} style={styles.sub}>{subtitle}</Text>
            </View>
            {/* The name keeps its room first; the rings add their figures only with what is left (D23).
                Admins see live per-engine rings; members see sanitized merged weekly rings when enabled. */}
            {showQuota ? (
                <QuotaRings snapshot={quota.snapshot} now={quota.now} availableWidth={Math.max(0, rowWidth - ROW_CHROME - NAME_ROOM)} hiddenProviders={hiddenQuotaProviders} />
            ) : hasMemberRings ? (
                <MemberQuotaRings summary={memberWeeklyQuota} availableWidth={Math.max(0, rowWidth - ROW_CHROME - NAME_ROOM)} />
            ) : null}
            <View pointerEvents="none" style={{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                {!hasMemberRings && weeklyQuotaTight ? (
                    <View
                        testID="account-row-quota-tight-dot"
                        accessibilityLabel={zh ? 'Yulor 本周额度偏紧，建议错峰' : 'Yulor weekly quota is tight'}
                        style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tones.warning?.fg ?? colors.brandInk }}
                    />
                ) : null}
                {openFeedbackCount > 0 ? (
                    <View
                        testID="account-row-feedback-dot"
                        accessibilityLabel={t('lmc.feedback.openBadgeLabel', { count: openFeedbackCount })}
                        style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tones.danger.fg }}
                    />
                ) : null}
                <Ionicons name="chevron-forward" size={16} color={theme.colors.textSecondary} />
            </View>
        </Pressable>
    );
});
