import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { uiRadius, uiSettingsFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { fetchAdminServerHealth, type ControlPlaneServerHealth, type ServerHealthStatus } from '@/sync/adminOpsApi';
import { getDateLocale, t } from '@/text';
import { usePaneInset } from './flatSettings';
import { SettingsBadge, SettingsButton, SettingsCard, SettingsRowIcon, useSettingsTokens } from './settingsPrimitives';

export const SERVER_HEALTH_POLL_MS = 30_000;

type Tone = 'success' | 'warning' | 'danger';
const STATUS_TONE: Record<ServerHealthStatus, Tone> = { ok: 'success', busy: 'warning', tight: 'danger' };
const PLATFORM_LABEL: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

const statusLabel = (status: ServerHealthStatus): string =>
    status === 'ok' ? t('lmc.serverHealth.statusOk') : status === 'busy' ? t('lmc.serverHealth.statusBusy') : t('lmc.serverHealth.statusTight');

/** The two largest units that say something: "12d 4h", "4h 9m", "9m". */
export function formatServerUptime(seconds: number): string {
    const minutes = Math.max(0, Math.floor((Number.isFinite(seconds) ? seconds : 0) / 60));
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    if (days > 0) return t('lmc.serverHealth.uptimeDays', { days, hours: hours % 24 });
    if (hours > 0) return t('lmc.serverHealth.uptimeHours', { hours, minutes: minutes % 60 });
    return t('lmc.serverHealth.uptimeMinutes', { minutes });
}

/** The server's own thresholds, applied per block so the one behind a warning stands out. */
export const cpuTone = (loadPct: number): Tone => (loadPct >= 85 ? 'warning' : 'success');
export const memoryTone = (availablePct: number): Tone => (availablePct < 12 ? 'danger' : availablePct < 25 ? 'warning' : 'success');
export const diskTone = (usedPct: number): Tone => (usedPct >= 90 ? 'danger' : usedPct >= 80 ? 'warning' : 'success');

/**
 * Loads once, then every 30 seconds while mounted. "Nothing to show" (older server, no longer an
 * administrator) ends the polling; a failed refresh keeps the last reading and tries again.
 */
function useServerHealth() {
    const [health, setHealth] = React.useState<ControlPlaneServerHealth | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [loading, setLoading] = React.useState(false);
    const alive = React.useRef(true);
    const running = React.useRef(false);
    const unsupported = React.useRef(false);

    const load = React.useCallback(async (manual: boolean) => {
        if (running.current || unsupported.current) return;
        running.current = true;
        if (manual) setLoading(true);
        try {
            const next = await fetchAdminServerHealth();
            if (!alive.current) return;
            unsupported.current = next === null;
            setHealth(next);
            setFailed(false);
        } catch {
            if (alive.current) setFailed(true);
        } finally {
            running.current = false;
            if (alive.current) setLoading(false);
        }
    }, []);

    React.useEffect(() => {
        alive.current = true;
        void load(false);
        const timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            void load(false);
        }, SERVER_HEALTH_POLL_MS);
        return () => {
            alive.current = false;
            clearInterval(timer);
        };
    }, [load]);

    return { health, failed, loading, refresh: React.useCallback(() => void load(true), [load]) };
}

/**
 * Read-only health of the server the control plane runs on, for administrators and
 * co-administrators. Draws nothing where the server does not offer it.
 */
export const ServerHealthCard = React.memo(function ServerHealthCard() {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const inset = usePaneInset();
    const { health, failed, loading, refresh } = useServerHealth();
    if (!health && !failed) return null;

    const number = (value: number, digits = 1) => value.toLocaleString(getDateLocale(), { maximumFractionDigits: digits });
    const gb = (value: number) => `${number(value)} GB`;
    const percent = (value: number) => `${number(value)}%`;
    const note = { ...uiSettingsFont.meta, color: theme.colors.textSecondary };
    const status = health && STATUS_TONE[health.status] ? health.status : null;

    return (
        <SettingsCard
            testID="server-health-card"
            style={{ marginHorizontal: inset, marginTop: 10, marginBottom: 4, paddingVertical: 12, paddingHorizontal: 14, gap: 10 }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <SettingsRowIcon name="server-outline" tone={status ? STATUS_TONE[status] : 'neutral'} />
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <Text style={{ ...uiSettingsFont.item, flexShrink: 1, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {t('lmc.serverHealth.title')}
                        </Text>
                        {status ? <SettingsBadge testID="server-health-status" label={statusLabel(status)} tone={STATUS_TONE[status]} /> : null}
                    </View>
                    {health ? (
                        <Text testID="server-health-host" style={note}>
                            {[health.hostname, `${PLATFORM_LABEL[health.platform] ?? health.platform} ${health.arch}`, `Node ${health.nodeVersion}`].filter(Boolean).join(' · ')}
                        </Text>
                    ) : null}
                </View>
                <SettingsButton
                    testID="server-health-refresh"
                    size="sm"
                    icon="refresh-outline"
                    label={t('lmc.serverHealth.refresh')}
                    loading={loading}
                    disabled={loading}
                    onPress={refresh}
                />
            </View>

            {failed ? (
                <Text testID="server-health-error" accessibilityLiveRegion="polite" style={{ ...note, color: tokens.tones.danger.fg }}>
                    {health ? t('lmc.serverHealth.refreshFailed') : t('lmc.serverHealth.loadFailed')}
                </Text>
            ) : null}

            {health ? (
                <>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <Metric
                            testID="server-health-cpu"
                            label={t('lmc.serverHealth.cpu')}
                            value={percent(health.cpu.loadPct)}
                            fill={health.cpu.loadPct}
                            tone={cpuTone(health.cpu.loadPct)}
                            details={[t('lmc.serverHealth.cpuDetail', { value: number(health.cpu.load1m, 2), count: health.cpu.cores })]}
                        />
                        <Metric
                            testID="server-health-memory"
                            label={t('lmc.serverHealth.memory')}
                            value={`${number(health.memory.usedGb)} / ${gb(health.memory.totalGb)}`}
                            fill={100 - health.memory.availablePct}
                            tone={memoryTone(health.memory.availablePct)}
                            details={[
                                t('lmc.serverHealth.freeWithPercent', { value: gb(health.memory.availableGb), percent: percent(health.memory.availablePct) }),
                                t('lmc.serverHealth.processMemory', { value: `${number(health.memory.processRssMb, 0)} MB` }),
                                health.memory.swapTotalGb > 0
                                    ? t('lmc.serverHealth.swap', { value: `${number(health.memory.swapUsedGb)} / ${gb(health.memory.swapTotalGb)}` })
                                    : null,
                            ]}
                        />
                        {health.disk ? (
                            <Metric
                                testID="server-health-disk"
                                label={t('lmc.serverHealth.disk')}
                                value={`${number(health.disk.usedGb)} / ${gb(health.disk.totalGb)}`}
                                fill={health.disk.usedPct}
                                tone={diskTone(health.disk.usedPct)}
                                details={[
                                    t('lmc.serverHealth.used', { percent: percent(health.disk.usedPct) }),
                                    t('lmc.serverHealth.free', { value: gb(health.disk.availableGb) }),
                                ]}
                            />
                        ) : null}
                        <Metric
                            testID="server-health-database"
                            label={t('lmc.serverHealth.database')}
                            value={health.database.ok
                                ? [t('lmc.serverHealth.databaseOk'), health.database.latencyMs === null ? null : `${number(health.database.latencyMs, 0)} ms`].filter(Boolean).join(' · ')
                                : t('lmc.serverHealth.databaseDown')}
                            tone={health.database.ok ? 'success' : 'danger'}
                            details={[]}
                        />
                    </View>
                    <Text testID="server-health-uptime" style={note}>
                        {[
                            t('lmc.serverHealth.hostUptime', { value: formatServerUptime(health.hostUptimeSeconds) }),
                            t('lmc.serverHealth.processUptime', { value: formatServerUptime(health.processUptimeSeconds) }),
                        ].join(' · ')}
                    </Text>
                </>
            ) : null}
        </SettingsCard>
    );
});

/** One figure with an optional bar. The figure takes a tone only when it needs attention. */
function Metric({ testID, label, value, fill, tone, details }: {
    testID: string;
    label: string;
    value: string;
    /** 0..100; omit for a figure that has no scale. */
    fill?: number;
    tone: Tone;
    details: ReadonlyArray<string | null>;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const lines = details.filter((line): line is string => Boolean(line));
    const note = { ...uiSettingsFont.meta, color: theme.colors.textSecondary, fontVariant: ['tabular-nums' as const] };
    return (
        <View
            testID={testID}
            accessible
            accessibilityLabel={[`${label}: ${value}`, ...lines].join(', ')}
            style={{
                flexGrow: 1, flexShrink: 1, flexBasis: 130, minWidth: 0, gap: 4, padding: 10,
                borderRadius: uiRadius.control, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.cardElevatedBg,
            }}
        >
            <Text style={{ ...uiSettingsFont.meta, color: theme.colors.textSecondary }}>{label}</Text>
            <Text
                testID={`${testID}-value`}
                style={{ ...uiSettingsFont.item, color: tone === 'success' ? theme.colors.text : tokens.tones[tone].fg, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}
            >
                {value}
            </Text>
            {fill === undefined ? null : (
                <View style={{ height: 4, borderRadius: uiRadius.pill, overflow: 'hidden', backgroundColor: tokens.divider }}>
                    <View testID={`${testID}-bar`} style={{ height: 4, borderRadius: uiRadius.pill, width: `${Math.min(100, Math.max(0, fill))}%`, backgroundColor: tokens.tones[tone].fg }} />
                </View>
            )}
            {lines.map((line) => <Text key={line} style={note}>{line}</Text>)}
        </View>
    );
}
