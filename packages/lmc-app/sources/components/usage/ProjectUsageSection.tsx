import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { DashboardCard } from './DashboardCard';
import { useUnistyles } from 'react-native-unistyles';
import { usageTotal, type UsageRecord } from 'lmc-wire';
import { decodeBase64 } from '@/encryption/base64';
import {
    buildProjectUsageRollup,
    deriveProjectKey,
    normalizeProjectPathForHmac,
    projectUsageCsv,
    type ProjectUsageSessionLike,
} from '@/utils/lmc/projectKeyClient';
import { t } from '@/text';

export interface ProjectUsagePinnedItem {
    id: string;
    name?: string;
    path: string;
}

interface ProjectUsageSectionProps {
    records: readonly UsageRecord[];
    sessions?: Readonly<Record<string, ProjectUsageSessionLike>>;
    pinnedProjects?: readonly ProjectUsagePinnedItem[];
    secretBase64?: string | null;
    style?: StyleProp<ViewStyle>;
}

/** Opaque client-side aggregation: only HMAC project keys ever reach the server; names resolve strictly locally from decrypted session metadata & pinned projects. */
export function ProjectUsageSection({
    records,
    sessions = {},
    pinnedProjects = [],
    secretBase64 = null,
    style,
}: ProjectUsageSectionProps) {
    const { theme } = useUnistyles();
    const [hmacLookup, setHmacLookup] = React.useState<Record<string, string>>({});

    // Derive browser-side HMAC lookup for pinned projects & older sessions that have not persisted metadata.projectKey yet.
    React.useEffect(() => {
        let cancelled = false;
        if (!secretBase64) return;
        let secretBytes: Uint8Array;
        try {
            secretBytes = decodeBase64(secretBase64, 'base64url');
        } catch {
            return;
        }
        const paths = new Set<string>();
        for (const p of pinnedProjects) paths.add(p.path);
        for (const s of Object.values(sessions)) {
            const p = s?.metadata?.canonicalProjectPath || s?.metadata?.path;
            if (p) paths.add(p);
        }
        if (paths.size === 0) return;
        (async () => {
            const next: Record<string, string> = {};
            for (const p of paths) {
                if (cancelled) return;
                try {
                    const key = await deriveProjectKey(p, secretBytes);
                    next[p] = key;
                    next[normalizeProjectPathForHmac(p)] = key;
                } catch {
                    // WebCrypto may be unavailable in non-secure test contexts.
                }
            }
            for (const project of pinnedProjects) {
                const key = next[project.path] ?? next[normalizeProjectPathForHmac(project.path)];
                if (key) next[project.id] = key;
            }
            if (!cancelled && Object.keys(next).length > 0) {
                setHmacLookup(next);
            }
        })();
        return () => { cancelled = true; };
    }, [sessions, pinnedProjects, secretBase64]);

    const rows = React.useMemo(
        () => buildProjectUsageRollup(records, sessions as Record<string, ProjectUsageSessionLike>, pinnedProjects, hmacLookup),
        [records, sessions, pinnedProjects, hmacLookup],
    );

    const download = React.useCallback(() => {
        if (Platform.OS !== 'web' || typeof document === 'undefined') return;
        const url = URL.createObjectURL(new Blob([projectUsageCsv(rows)], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = 'project-usage.csv';
        a.click();
        URL.revokeObjectURL(url);
    }, [rows]);

    return (
        <DashboardCard
            testID="usage-project-card"
            {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})}
            style={[{ borderRadius: 14, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surface, padding: 16, gap: 10 }, style]}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: theme.colors.text }}>
                    {t('lmc.usage.projects')}
                </Text>
                {Platform.OS === 'web' && rows.length > 0 && (
                    <Pressable
                        testID="usage-project-export-csv"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.usage.exportCsv')}
                        onPress={download}
                        style={{ paddingVertical: 4, paddingHorizontal: 8, borderRadius: 6 }}
                    >
                        <Text style={{ color: theme.colors.textLink, fontSize: 12 }}>
                            {t('lmc.usage.exportCsv')}
                        </Text>
                    </Pressable>
                )}
            </View>
            {rows.length === 0 ? (
                <Text style={{ color: theme.colors.textSecondary, fontSize: 12 }}>
                    {t('lmc.usage.noProjectRecords')}
                </Text>
            ) : (
                rows.map(row => (
                    <View key={row.projectKey} style={{ gap: 3, paddingVertical: 5, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                            <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.text, fontWeight: '500' }}>
                                {row.name}
                            </Text>
                            <Text style={{ color: theme.colors.text, fontVariant: ['tabular-nums'] }}>
                                {usageTotal(row.tokens).toLocaleString()}
                            </Text>
                        </View>
                        <Text style={{ color: theme.colors.textSecondary, fontSize: 11 }}>
                            {t('lmc.usage.projectRequests', { count: row.requests })} · {t('lmc.usage.projectSessions', { count: row.sessions })} · {t('lmc.usage.projectMain', { count: row.mainTokens.toLocaleString() })} · {t('lmc.usage.projectWorkers', { count: row.workerTokens.toLocaleString() })}
                        </Text>
                    </View>
                ))
            )}
        </DashboardCard>
    );
}
