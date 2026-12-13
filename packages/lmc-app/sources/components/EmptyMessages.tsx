import { Text } from '@/components/StyledText';
import React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Typography } from '@/constants/Typography';
import { Session } from '@/sync/storageTypes';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { getCurrentLanguage, t } from '@/text';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { lmcColors } from '@/components/lmc/lmcColors';
import { useWorkspaceBus } from '@/components/lmc/workspaceBusStore';
import { YulorTierPill } from '@/components/lmc/YulorTierCard';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { buildWelcomeStarters, shortWorkspaceLabel, welcomeEngineLabel } from '@/utils/lmc/welcomeStarter';
import type { WelcomeStarterId } from '@/utils/lmc/v280CopyA';

interface EmptyMessagesProps {
    session: Session;
}

function getOSIcon(os?: string): keyof typeof Ionicons.glyphMap {
    if (!os) return 'hardware-chip-outline';
    const osLower = os.toLowerCase();
    if (osLower.includes('darwin') || osLower.includes('mac')) return 'laptop-outline';
    if (osLower.includes('win')) return 'desktop-outline';
    if (osLower.includes('linux')) return 'terminal-outline';
    return 'hardware-chip-outline';
}

function formatRelativeTime(timestamp: number): string {
    const diffMinutes = Math.floor((Date.now() - timestamp) / (1000 * 60));
    const diffHours = Math.floor(diffMinutes / 60);
    if (diffMinutes < 1) return t('time.justNow');
    if (diffMinutes < 60) return t('time.minutesAgo', { count: diffMinutes });
    if (diffHours < 24) return t('time.hoursAgo', { count: diffHours });
    return t('sessionHistory.daysAgo', { count: Math.floor(diffHours / 24) });
}

const STARTER_ICONS: Record<WelcomeStarterId, keyof typeof Ionicons.glyphMap> = {
    explore: 'map-outline',
    plan: 'list-outline',
    review: 'checkmark-done-outline',
    debug: 'bug-outline',
    draft: 'document-text-outline',
    research: 'search-outline',
};

function Badge({ icon, label, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; testID?: string }) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.badge} testID={testID}>
            <Ionicons name={icon} size={13} color={theme.colors.textSecondary} />
            <Text numberOfLines={1} style={styles.badgeText}>{label}</Text>
        </View>
    );
}

/** Welcome Stage for a session without messages: context badges and four one-tap starters. */
export function EmptyMessages({ session }: EmptyMessagesProps) {
    const { theme } = useUnistyles();
    const language = getCurrentLanguage();
    const copy = getV280CopyA(language).welcome;
    const metadata = session.metadata;
    const context = { flavor: metadata?.flavor, host: metadata?.host, path: metadata?.path, homeDir: metadata?.homeDir };
    const starters = React.useMemo(() => buildWelcomeStarters(context, language),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [context.flavor, context.path, context.homeDir, language]);
    const engine = welcomeEngineLabel(metadata?.flavor);
    const workspace = shortWorkspaceLabel(metadata?.path, metadata?.homeDir);

    const insert = React.useCallback((prompt: string) => {
        const bus = useWorkspaceBus.getState();
        bus.insertIntoComposer(session.id, prompt);
        bus.requestFocusComposer(session.id);
    }, [session.id]);

    return (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled" testID="welcome-stage">
            <View style={styles.inner}>
                <Text style={styles.title}>{copy.title}</Text>
                <Text style={styles.subtitle}>{copy.subtitle}</Text>

                <View style={styles.badges}>
                    {engine && <Badge icon="sparkles-outline" label={engine} testID="welcome-engine" />}
                    {!!metadata?.host && <Badge icon={getOSIcon(metadata.os)} label={metadata.host} testID="welcome-host" />}
                    <Badge icon="folder-outline" label={workspace ?? copy.noWorkspace} testID="welcome-workspace" />
                    <YulorTierPill />
                </View>

                <Text style={styles.sectionLabel}>{copy.startersLabel}</Text>
                <View style={styles.grid}>
                    {starters.map(starter => (
                        <Pressable
                            key={starter.id}
                            accessibilityRole="button"
                            accessibilityLabel={starter.title}
                            accessibilityHint={starter.prompt}
                            testID={`welcome-starter-${starter.id}`}
                            onPress={() => insert(starter.prompt)}
                            style={({ pressed }: { pressed: boolean }) => [styles.card, pressed && styles.cardPressed]}
                        >
                            <View style={styles.cardIcon}>
                                <Ionicons name={STARTER_ICONS[starter.id]} size={16} color={lmcColors(theme).brandInk} />
                            </View>
                            <View style={styles.cardBody}>
                                <Text numberOfLines={1} style={styles.cardTitle}>{starter.title}</Text>
                                <Text numberOfLines={2} style={styles.cardPrompt}>{starter.prompt}</Text>
                            </View>
                        </Pressable>
                    ))}
                </View>

                <Text style={styles.created}>{copy.created(formatRelativeTime(session.createdAt))}</Text>
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    scroll: { flex: 1 },
    container: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 24 },
    inner: { width: '100%', maxWidth: 640, minWidth: 0 },
    title: { fontSize: 22, lineHeight: 28, color: theme.colors.text, textAlign: 'center', ...Typography.default('semiBold') },
    subtitle: { fontSize: 14, lineHeight: 20, color: theme.colors.textSecondary, textAlign: 'center', marginTop: 6, ...Typography.default() },
    badges: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 16 },
    badge: {
        flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%', minWidth: 0,
        paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999,
        borderWidth: 1, borderColor: lmcColors(theme).border, backgroundColor: theme.colors.surface,
    },
    badgeText: { flexShrink: 1, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() },
    sectionLabel: { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, marginTop: 24, marginBottom: 8, ...Typography.default('semiBold') },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    card: {
        flexGrow: 1, flexBasis: 240, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 10,
        paddingHorizontal: 12, paddingVertical: 11, borderRadius: 12, minHeight: 64,
        borderWidth: 1, borderColor: lmcColors(theme).border, backgroundColor: theme.colors.surface,
    },
    cardPressed: { backgroundColor: theme.colors.surfacePressed },
    cardIcon: {
        width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
        backgroundColor: lmcColors(theme).brandSoft,
    },
    cardBody: { flex: 1, minWidth: 0, gap: 2 },
    cardTitle: { fontSize: 14, lineHeight: 19, color: theme.colors.text, ...Typography.default('semiBold') },
    cardPrompt: { fontSize: 12.5, lineHeight: 17, color: theme.colors.textSecondary, ...Typography.default() },
    created: { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, textAlign: 'center', marginTop: 20, ...Typography.default() },
}));
