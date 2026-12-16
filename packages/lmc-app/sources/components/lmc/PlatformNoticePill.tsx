import * as React from 'react';
import { Platform, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { create } from 'zustand';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { usePageVisible, useTicker } from '@/hooks/useTicker';
import { DESKTOP_HEADER_HEIGHT, MOBILE_GLASS_HEADER_HEIGHT, resolveWebTopSafeAreaInset } from '@/components/navigation/headerMetrics';
import { useIsTablet } from '@/utils/responsive';
import { countAttachmentDrafts } from '@/hooks/useImagePicker';
import { useNewSessionDraft } from '@/hooks/useNewSessionDraft';
import {
    dismissPlatformNotice, platformNoticeNote, resolvePlatformPill, RESTORED_FADE_MS, retryPlatformConnection,
    startPlatformNoticeWatch, usePlatformStatus, type PlatformPill,
} from '@/sync/platformNotice';
import { startWebReleaseWatch, useReleaseNoticeVisible, useWebRelease } from '@/utils/lmc/webRelease';
import { getV21036Copy, type V21036Copy } from '@/utils/lmc/v21036Copy';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { useWorkspaceBus } from './workspaceBusStore';
import { SessionStatusRing } from './SessionStatusRing';
import { lmcColors } from './lmcColors';
import { lmcElevation, lmcSurfaceBorder } from './elevation';

const PILL_HEIGHT = 32;
/** Beyond this the clock time says more than a count of minutes. */
const CLOCK_TIME_AFTER_MINUTES = 10;

/** True while the pill is up, so a page can move its own top notices out from under it. */
const usePillVisible = create<{ visible: boolean }>(() => ({ visible: false }));
export const PLATFORM_PILL_CLEARANCE = PILL_HEIGHT + 8;
export function usePlatformPillClearance(): number {
    return usePillVisible((state) => state.visible) ? PLATFORM_PILL_CLEARANCE : 0;
}

/** m:ss, always whole and never negative. */
export function formatPillClock(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function platformPillText(pill: PlatformPill, copy: V21036Copy['notice'], options: {
    note?: string | null; unsentAttachments?: number; formatTime?: (at: number) => string;
} = {}): string {
    const withNote = (text: string) => options.note ? `${text} · ${options.note}` : text;
    switch (pill.kind) {
        case 'restarting': {
            if (pill.remainingMs === null) return pill.maintenance ? copy.maintaining : copy.restarting;
            const left = formatPillClock(Math.ceil(pill.remainingMs / 1000) * 1000);
            return pill.maintenance ? copy.maintainingEta(left) : copy.restartingEta(left);
        }
        case 'overdue': return copy.overdue(formatPillClock(pill.elapsedMs));
        case 'reconnecting': return copy.reconnecting;
        case 'countdown': {
            const seconds = Math.max(1, Math.ceil(pill.remainingMs / 1000));
            return withNote(pill.maintenance ? copy.maintenanceInSeconds(seconds) : copy.updateInSeconds(seconds));
        }
        case 'restored': return copy.restored;
        case 'new-version': return (options.unsentAttachments ?? 0) > 0
            ? t('lmc.list.newVersionUnsent', { count: options.unsentAttachments! }) : t('lmc.list.newVersion');
        case 'scheduled': {
            if (pill.minutes > CLOCK_TIME_AFTER_MINUTES) {
                const time = (options.formatTime ?? ((at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })))(pill.startsAt);
                return withNote(pill.maintenance ? copy.maintenanceAt(time) : copy.updateAt(time));
            }
            return withNote(pill.maintenance ? copy.maintenanceInMinutes(pill.minutes) : copy.updateInMinutes(pill.minutes));
        }
    }
}

function CountdownRing({ fraction, color, track }: { fraction: number; color: string; track: string }) {
    const radius = 6;
    const length = 2 * Math.PI * radius;
    return (
        <Svg width={14} height={14} viewBox="0 0 14 14">
            <Circle cx={7} cy={7} r={radius} stroke={track} strokeWidth={1.75} fill="none" />
            <Circle cx={7} cy={7} r={radius} stroke={color} strokeWidth={1.75} fill="none" strokeLinecap="round"
                strokeDasharray={[length, length]} strokeDashoffset={length * (1 - Math.max(0, Math.min(1, fraction)))} transform="rotate(-90 7 7)" />
        </Svg>
    );
}

function PillMark({ pill }: { pill: PlatformPill }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    switch (pill.kind) {
        case 'restarting': case 'overdue': case 'reconnecting': return <SessionStatusRing tone="working" size={14} />;
        case 'restored': return <SessionStatusRing tone="done" size={14} />;
        case 'countdown': return <CountdownRing fraction={pill.remainingMs / pill.totalMs} color={colors.working} track={colors.subtle} />;
        default: return <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.working }} />;
    }
}

/**
 * The only status the app shows about the service: an update ahead or under
 * way, a lost connection, being back, or a newer web build. Mounted once above
 * every screen, signed in or not.
 *
 * It never reloads the page by itself: a reload drops unsent attachments, which
 * live only here, so it says how many there are and leaves the moment to the
 * reader. Typed text is a synced draft and survives.
 */
export const PlatformNoticePill = React.memo(function PlatformNoticePill() {
    const { theme } = useUnistyles();
    const safeArea = useSafeAreaInsets();
    const isTablet = useIsTablet();
    const status = usePlatformStatus();
    const newVersion = useReleaseNoticeVisible() && Platform.OS === 'web';
    const searchOpen = useWorkspaceBus((state) => state.inChatSearchSessionId !== null);
    const [, tick] = React.useReducer((n: number) => n + 1, 0);
    React.useEffect(() => { startPlatformNoticeWatch(); startWebReleaseWatch(); }, []);

    const { pill, nextInMs } = resolvePlatformPill(status, newVersion, Date.now());
    // One timer, only while time alone can change what is shown and someone can see it.
    const pageVisible = usePageVisible();
    React.useEffect(() => {
        if (nextInMs === null || !pageVisible) return;
        const timer = setTimeout(tick, nextInMs);
        return () => clearTimeout(timer);
    });

    const [unsent, setUnsent] = React.useState(0);
    const showsVersion = pill?.kind === 'new-version';
    const draftCheck = useTicker(showsVersion ? 2000 : null);
    React.useEffect(() => {
        if (showsVersion) setUnsent(countAttachmentDrafts() + useNewSessionDraft.getState().attachments.length);
    }, [showsVersion, draftCheck]);

    const visible = pill !== null;
    React.useEffect(() => {
        usePillVisible.setState({ visible });
        return () => usePillVisible.setState({ visible: false });
    }, [visible]);

    if (!pill) return null;
    const colors = lmcColors(theme);
    const copy = getV21036Copy().notice;
    const text = platformPillText(pill, copy, {
        note: platformNoticeNote(status.notice?.note, isChineseLanguage(getCurrentLanguage())), unsentAttachments: unsent,
    });
    const top = (Platform.OS === 'web' ? resolveWebTopSafeAreaInset(safeArea.top) : safeArea.top)
        + (isTablet ? DESKTOP_HEADER_HEIGHT : MOBILE_GLASS_HEADER_HEIGHT) + 8 + (searchOpen && !isTablet ? 56 : 0);
    const action = pill.kind === 'new-version'
        ? { testID: 'new-version-refresh', label: t('lmc.list.newVersionRefresh'), onPress: () => window.location.reload() }
        : (pill.kind === 'overdue' || pill.kind === 'reconnecting') && pill.canRetry
            ? { testID: 'platform-notice-retry', label: copy.retry, onPress: retryPlatformConnection } : null;
    const dismiss = pill.kind === 'new-version'
        ? { testID: 'new-version-later', label: t('lmc.list.newVersionLater'), onPress: () => useWebRelease.getState().snooze(Date.now()) }
        : pill.kind === 'scheduled' ? { testID: 'platform-notice-dismiss', label: copy.dismiss, onPress: dismissPlatformNotice } : null;
    // A live region that changes every second would talk without stopping.
    const ticking = pill.kind === 'countdown' || pill.kind === 'overdue' || (pill.kind === 'restarting' && pill.remainingMs !== null);

    return (
        <View pointerEvents="box-none" style={{ position: 'absolute', zIndex: 1070, top, left: 0, right: 0, alignItems: 'center', paddingHorizontal: 12 }}>
            <View
                testID="platform-notice-pill"
                accessibilityLiveRegion={ticking ? 'none' : 'polite'}
                {...(Platform.OS === 'web' ? ({ dataSet: { lmcPaneEnter: 'true' } } as object) : {})}
                style={[{
                    flexDirection: 'row', alignItems: 'center', gap: 8, height: PILL_HEIGHT, maxWidth: '100%', borderRadius: 999,
                    paddingLeft: 12, paddingRight: action || dismiss ? 4 : 14, backgroundColor: theme.colors.surface,
                    opacity: pill.kind === 'restored' && pill.fading ? 0 : 1,
                    ...(Platform.OS === 'web' ? ({ transition: `opacity ${RESTORED_FADE_MS}ms ease-in` } as object) : {}),
                }, lmcSurfaceBorder(theme), lmcElevation(theme, 3)]}
            >
                <PillMark pill={pill} />
                <Text testID="platform-notice-text" numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 13, lineHeight: 20, fontVariant: ['tabular-nums'], color: theme.colors.text, ...Typography.default() }}>
                    {text}
                </Text>
                {action && (
                    <Pressable testID={action.testID} accessibilityRole="button" accessibilityLabel={action.label} hitSlop={8} onPress={action.onPress}
                        style={({ pressed }) => ({ height: 24, justifyContent: 'center', borderRadius: 999, paddingHorizontal: 10, backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 })}>
                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: colors.onBrand, ...Typography.default('semiBold') }}>{action.label}</Text>
                    </Pressable>
                )}
                {dismiss && (
                    <Pressable testID={dismiss.testID} accessibilityRole="button" accessibilityLabel={dismiss.label} hitSlop={10} onPress={dismiss.onPress}
                        style={({ pressed }) => ({ width: 24, height: 24, borderRadius: 999, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
                        <Ionicons name="close" size={14} color={theme.colors.textSecondary} />
                    </Pressable>
                )}
            </View>
        </View>
    );
});
