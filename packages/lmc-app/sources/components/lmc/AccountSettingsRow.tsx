import { openLmcSettings } from '@/components/lmc/settings/LmcSettingsDialog';
import * as React from 'react';
import { View, Image, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { openAccountMenu } from './AccountMenu';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useAllMachines, useIsDataReady, useProfile, useSetting, useSharedMachines } from '@/sync/storage';
import { filterVisibleQuotaProviders } from '@/sync/quotaDisplay';
import { getAvatarUrl, getDisplayName } from '@/sync/profile';
import { lmcColors } from './lmcColors';
import { machineAgentVersion } from '@/utils/lmc/deviceEngineGroups';
import { t } from '@/text';
import { useAccountQuota } from '@/sync/useAccountQuota';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { QuotaRings } from './QuotaRings';
import { YulorTierPill } from './YulorTierCard';
import { measureUntransformedElementRect } from './PopoverPresence';

/** What the row spends before the name and the rings: its padding, the avatar, the chevron and three gaps. */
const ROW_CHROME = 20 + 30 + 16 + 3 * 10;
/** Room the name and its subtitle keep however many subscriptions there are. */
const NAME_ROOM = 120;

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12 },
    rowPressed: { backgroundColor: theme.colors.surfacePressed },
    avatar: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    avatarText: { fontSize: 13, color: '#fff', ...Typography.default('semiBold') },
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
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const router = useRouter();
    const rowRef = React.useRef<View>(null);
    const profile = useProfile();
    const machines = useAllMachines({ includeOffline: true });
    const sharedMachines = useSharedMachines({ includeOffline: true });
    const isDataReady = useIsDataReady();
    const currentAccount = useCurrentLmcAccount();
    const showQuota = currentAccount.showQuota;
    const quota = useAccountQuota({ enabled: showQuota });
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
    const handleLabel = currentAccount.username && displayName !== currentAccount.username
        ? `@${currentAccount.username}`
        : (!showQuota && currentAccount.role === 'member'
            ? t('lmc.sharing.roleMember')
            : (!showQuota && currentAccount.role === 'co_admin' ? t('lmc.sharing.roleCoAdmin') : null));
    const subtitle = isDataReady
        ? (withRings
            ? [versions.size > 1 ? versionText : null, onlineLabel]
            : showQuota
                ? [t('lmc.menu.settings'), versionText, onlineLabel]
                : [handleLabel, onlineLabel]).filter(Boolean).join(' · ')
        : (handleLabel || t('lmc.menu.settings'));

    return (
        <Pressable
            interaction="control"
            accessibilityRole="button"
            accessibilityLabel={t('lmc.list.accountAndSettings')}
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
            onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}
            style={({ pressed }) => [styles.row, Platform.OS !== 'web' && pressed && styles.rowPressed]}
        >
            <View style={[styles.avatar, { backgroundColor: colors.brand }]}>
                {avatarUrl
                    ? <Image source={{ uri: avatarUrl }} style={{ width: 30, height: 30 }} />
                    : <Text style={styles.avatarText}>{displayName.trim().charAt(0).toUpperCase()}</Text>}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.name}>{displayName}</Text>
                <Text numberOfLines={1} style={styles.sub}>{subtitle}</Text>
            </View>
            {/* The name keeps its room first; the rings add their figures only with what is left (D23).
                Non-admin members never see quota cards/rings. */}
            {showQuota && (
                <QuotaRings snapshot={quota.snapshot} now={quota.now} availableWidth={Math.max(0, rowWidth - ROW_CHROME - NAME_ROOM)} hiddenProviders={hiddenQuotaProviders} />
            )}
            {/* Quota rows keep their whole width for the rings (D23); the menu still shows the tier. */}
            {currentAccount.loaded !== false && !showQuota && <YulorTierPill />}
            <Ionicons name="chevron-forward" size={16} color={theme.colors.textSecondary} />
        </Pressable>
    );
});
