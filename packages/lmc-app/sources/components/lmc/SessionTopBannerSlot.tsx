import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcElevation, lmcSurfaceBorder, touchTarget, touchTargetBelow, uiFont, uiHeight, uiRadius, uiSpace, uiTones, type UiTone } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useLocalSetting, storage } from '@/sync/storage';
import type { Metadata } from '@/sync/storageTypes';
import { t } from '@/text';
import { isVersionSupported, MINIMUM_CLI_VERSION } from '@/utils/versionUtils';
import { TopNoticeReportContext } from './topNoticeReport';

/**
 * Everything that can ask for attention above the transcript, most urgent
 * first. Someone is waiting on the reader, then something is broken, then
 * something is merely available.
 */
export const SESSION_TOP_NOTICE_PRIORITY = [
    'diagnostic',
    'engine-auth',
    'browser-handoff',
    'terminal-handoff',
    'plan-review',
    'refresh',
    'cli-outdated',
    'worktree',
    'interactive-panel',
    'live-preview',
    'plan',
    'cluster',
] as const;

/** Leaves 4px of touch area on each side, which exactly fills the 8px gap between stacked notices. */
const PILL_HEIGHT = 36;

export type SessionTopNoticeKey = (typeof SESSION_TOP_NOTICE_PRIORITY)[number];

export interface SessionTopNotice {
    key: SessionTopNoticeKey;
    node: React.ReactNode;
    /** Omit for banners that decide for themselves through `useReportTopNotice`. */
    visible?: boolean;
}

/** Order the notices that have something to say; the first one owns the slot. */
export function rankTopNotices(
    notices: readonly Pick<SessionTopNotice, 'key' | 'visible'>[],
    reported: Partial<Record<SessionTopNoticeKey, boolean>>,
): SessionTopNoticeKey[] {
    return notices
        .filter((notice) => notice.visible ?? reported[notice.key] ?? false)
        .map((notice) => notice.key)
        .sort((a, b) => SESSION_TOP_NOTICE_PRIORITY.indexOf(a) - SESSION_TOP_NOTICE_PRIORITY.indexOf(b));
}

function SlotEntry({ id, shown, centered, onReport, children }: {
    id: SessionTopNoticeKey;
    shown: boolean;
    centered: boolean;
    onReport: (id: SessionTopNoticeKey, visible: boolean) => void;
    children: React.ReactNode;
}) {
    const report = React.useCallback((visible: boolean) => onReport(id, visible), [id, onReport]);
    return (
        <TopNoticeReportContext.Provider value={report}>
            {/* Stays mounted while hidden: these banners own recovery checks and timers. */}
            <View
                pointerEvents="box-none"
                testID={`session-top-notice-${id}`}
                style={shown ? { width: '100%', alignItems: centered ? 'center' : 'stretch' } : { display: 'none' }}
            >
                {children}
            </View>
        </TopNoticeReportContext.Provider>
    );
}

/**
 * One notice at a time above the transcript. The rest wait behind a small
 * counter instead of stacking up and covering the conversation.
 */
export function SessionTopBannerSlot({ notices, centered }: { notices: readonly SessionTopNotice[]; centered: boolean }) {
    const { theme } = useUnistyles();
    const [reported, setReported] = React.useState<Partial<Record<SessionTopNoticeKey, boolean>>>({});
    const [expanded, setExpanded] = React.useState(false);
    const onReport = React.useCallback((id: SessionTopNoticeKey, visible: boolean) => {
        setReported((prev) => (Boolean(prev[id]) === visible ? prev : { ...prev, [id]: visible }));
    }, []);

    const live = rankTopNotices(notices, reported);
    const waiting = live.length - 1;
    const showAll = expanded && waiting > 0;
    React.useEffect(() => { if (waiting <= 0) setExpanded(false); }, [waiting]);

    const ordered = [...notices].sort((a, b) => SESSION_TOP_NOTICE_PRIORITY.indexOf(a.key) - SESSION_TOP_NOTICE_PRIORITY.indexOf(b.key));
    return (
        <>
            {ordered.filter((notice) => notice.visible !== false).map((notice) => (
                <SlotEntry
                    key={notice.key}
                    id={notice.key}
                    centered={centered}
                    shown={live[0] === notice.key || (showAll && live.includes(notice.key))}
                    onReport={onReport}
                >
                    {notice.node}
                </SlotEntry>
            ))}
            {waiting > 0 && (
                <Pressable
                    testID="session-top-notice-more"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.usage.showMoreCount', { count: waiting })}
                    accessibilityState={{ expanded: showAll }}
                    {...touchTargetBelow(uiHeight.xs)}
                    onPress={() => setExpanded((value) => !value)}
                    style={[styles.more, { alignSelf: centered ? 'center' : 'flex-start' }]}
                >
                    {!showAll && <Text style={styles.moreText}>{`+${waiting}`}</Text>}
                    <Ionicons name={showAll ? 'chevron-up' : 'chevron-down'} size={12} color={theme.colors.textSecondary} />
                </Pressable>
            )}
        </>
    );
}

/** The one-line form every optional notice shares. */
export function SessionTopPill({ icon, label, tone = 'neutral', onPress, testID, trailing = 'chevron-forward' }: {
    icon: keyof typeof Ionicons.glyphMap;
    label: string;
    /** `warning` means someone is waiting on the reader; everything else stays calm. */
    tone?: Extract<UiTone, 'neutral' | 'accent' | 'warning'>;
    onPress: () => void;
    testID?: string;
    trailing?: 'chevron-forward' | 'close';
}) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    const palette = tones[tone];
    const tinted = tone === 'warning';
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            {...touchTarget(PILL_HEIGHT)}
            onPress={onPress}
            style={[styles.pill, tone !== 'neutral' && { borderColor: palette.border }]}
        >
            {/* The tint sits on an opaque surface, so transcript text never shows through. */}
            {tinted && <View pointerEvents="none" style={[styles.tint, { backgroundColor: palette.bg }]} />}
            <Ionicons name={icon} size={14} color={tinted ? palette.fg : tones.accent.fg} />
            <Text numberOfLines={1} style={[styles.pillText, tinted && trailing === 'close' && { color: palette.fg }]}>{label}</Text>
            <Ionicons name={trailing} size={14} color={tinted ? palette.fg : theme.colors.textSecondary} />
        </Pressable>
    );
}

/** Whether this session's agent is too old, unless the reader already waved it away. */
export function useCliOutdated(metadata: Metadata | null | undefined) {
    const acknowledged = useLocalSetting('acknowledgedCliVersions');
    const version = metadata?.version;
    const machineId = metadata?.machineId;
    const outdated = Boolean(version && !isVersionSupported(version, MINIMUM_CLI_VERSION)
        && !(machineId && acknowledged[machineId] === version));
    const dismiss = React.useCallback(() => {
        if (!machineId || !version) return;
        const state = storage.getState();
        state.applyLocalSettings({
            acknowledgedCliVersions: { ...state.localSettings.acknowledgedCliVersions, [machineId]: version },
        });
    }, [machineId, version]);
    return { outdated, dismiss };
}

export function CliOutdatedNotice({ onDismiss }: { onDismiss: () => void }) {
    return (
        <SessionTopPill
            testID="session-cli-outdated-notice"
            tone="warning"
            icon="warning-outline"
            label={t('sessionInfo.cliVersionOutdated')}
            trailing="close"
            onPress={onDismiss}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    pill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: uiSpace.sm,
        minHeight: PILL_HEIGHT,
        maxWidth: '100%',
        minWidth: 0,
        paddingHorizontal: uiSpace.md,
        borderRadius: uiRadius.card,
        backgroundColor: theme.colors.surface,
        ...lmcSurfaceBorder(theme),
        ...lmcElevation(theme, 1),
    },
    tint: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        borderRadius: uiRadius.card - 1,
    },
    pillText: {
        flexShrink: 1,
        flexGrow: 1,
        minWidth: 0,
        ...uiFont.caption,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    more: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: uiSpace.xs,
        height: uiHeight.xs,
        paddingHorizontal: uiSpace.sm,
        borderRadius: uiRadius.pill,
        backgroundColor: theme.colors.surface,
        ...lmcSurfaceBorder(theme),
        ...Platform.select({ web: { userSelect: 'none' } as any, default: {} }),
    },
    moreText: {
        ...uiFont.micro,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
}));
