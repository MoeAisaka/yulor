import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useSettingMutable } from '@/sync/storage';
import { getCurrentLanguage } from '@/text';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { lmcColors } from './lmcColors';
import { useWorkspaceBus } from './workspaceBusStore';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';

/** Compact collapsible list of saved mini-apps; hidden while the list is empty. */
export const PinnedMiniAppsShelf = React.memo(function PinnedMiniAppsShelf() {
    const { theme } = useUnistyles();
    const [apps, setApps] = useSettingMutable('pinnedMiniApps');
    const [open, setOpen] = React.useState(true);
    const copy = getV280CopyA(getCurrentLanguage()).miniApps;
    if (!apps || apps.length === 0) return null;

    const openApp = (id: string) => {
        const app = apps.find(item => item.id === id);
        if (app) useWorkspaceBus.getState().pinArtifact({ id: app.id, title: app.title, html: app.html, sessionId: app.sessionId });
    };
    const remove = (id: string) => setApps(apps.filter(item => item.id !== id));

    return (
        <View
            {...(Platform.OS === 'web' ? { dataSet: { lmcSurface: 'panel' } } : {})}
            style={[styles.card, lmcSurfaceBorder(theme), lmcElevation(theme, 1)]}
            testID="pinned-mini-apps-shelf"
        >
            <Pressable dataSet={{ yulorHover: 'inset' }}
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                accessibilityLabel={copy.shelfTitle}
                onPress={() => setOpen(v => !v)}
                style={styles.header}
            >
                <Ionicons name="apps-outline" size={14} color={theme.colors.textSecondary} />
                <Text style={styles.headerText}>{copy.shelfTitle}</Text>
                <Text style={styles.count}>{apps.length}</Text>
                <SmoothChevron expanded={open} mode="down-up" size={14} color={theme.colors.textSecondary} />
            </Pressable>
            <SmoothCollapsible expanded={open} unmountWhenCollapsed>{apps.map(app => (
                <View key={app.id} style={styles.row}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${copy.open}: ${app.title}`}
                        onPress={() => openApp(app.id)}
                        style={styles.openArea}
                        testID="pinned-mini-app-open"
                    >
                        <View style={[styles.dot, { backgroundColor: lmcColors(theme).brand }]} />
                        <Text numberOfLines={1} style={styles.title}>{app.title}</Text>
                    </Pressable>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${copy.remove}: ${app.title}`}
                        onPress={() => remove(app.id)}
                        hitSlop={8}
                        style={styles.remove}
                        testID="pinned-mini-app-remove"
                    >
                        <Ionicons name="close" size={14} color={theme.colors.textSecondary} />
                    </Pressable>
                </View>
            ))}</SmoothCollapsible>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    card: { borderRadius: 12, backgroundColor: theme.colors.surface, paddingVertical: 4, overflow: 'hidden' },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32, paddingHorizontal: 12 },
    headerText: { flex: 1, fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') },
    count: { fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() },
    row: { flexDirection: 'row', alignItems: 'center', minHeight: 32, paddingLeft: 12, paddingRight: 6 },
    openArea: { borderRadius: 6, flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 },
    dot: { width: 6, height: 6, borderRadius: 3 },
    title: { flex: 1, minWidth: 0, fontSize: 13.5, lineHeight: 19, color: theme.colors.text, ...Typography.default() },
    remove: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', borderRadius: 6 },
}));
