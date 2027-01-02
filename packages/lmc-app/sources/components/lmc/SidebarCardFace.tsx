import * as React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { DESKTOP_SIDEBAR_RADIUS } from './desktopShell';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { useShellTheme } from './shellSkinContext';

/** More than any card's shadow reaches. */
const SHADOW_ROOM = 80;

/**
 * The open sidebar's card, with nothing on it. On the web it is drawn twice, and a window shows one part of
 * each: the left edge with its two corners, which stays, and everything right of it, which slides to the left
 * when the sidebar collapses (`sidebarMotion.web.ts`). The windows meet where the corners end, so at rest the
 * two are one card, no border or shadow is drawn twice, and all four corners stay round at any width on the way.
 */
export const SidebarCardFace = React.memo(function SidebarCardFace() {
    const theme = useShellTheme('sidebar');
    const card = [styles.card, { backgroundColor: theme.colors.surface }, lmcSurfaceBorder(theme), lmcElevation(theme, 2)];
    if (Platform.OS !== 'web') return <View pointerEvents="none" testID="sidebar-surface" style={[card, styles.whole]} />;
    return (
        <View pointerEvents="none" testID="sidebar-surface" style={styles.whole} {...web({ lmcSidebarFace: 'true' })}>
            <View style={styles.edgeWindow}>
                <View testID="sidebar-surface-edge" {...web({ lmcSurface: 'panel', lmcSidebarEdge: 'true' })} style={[card, styles.edge]} />
            </View>
            <View style={styles.bodyWindow}>
                <View testID="sidebar-surface-body" {...web({ lmcSurface: 'panel', lmcSidebarSurface: 'true' })} style={[card, styles.body]} />
            </View>
        </View>
    );
});

const web = (dataSet: Record<string, string>) => ({ dataSet }) as object;

const styles = StyleSheet.create({
    card: { position: 'absolute', borderRadius: DESKTOP_SIDEBAR_RADIUS },
    whole: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    edgeWindow: { position: 'absolute', top: -SHADOW_ROOM, bottom: -SHADOW_ROOM, left: -SHADOW_ROOM, width: SHADOW_ROOM + DESKTOP_SIDEBAR_RADIUS, overflow: 'hidden' },
    // Its right end only has to be out of sight, shadow and all.
    edge: { top: SHADOW_ROOM, bottom: SHADOW_ROOM, left: SHADOW_ROOM, width: DESKTOP_SIDEBAR_RADIUS + SHADOW_ROOM * 2 },
    bodyWindow: { position: 'absolute', top: -SHADOW_ROOM, bottom: -SHADOW_ROOM, left: DESKTOP_SIDEBAR_RADIUS, right: -SHADOW_ROOM, overflow: 'hidden' },
    body: { top: SHADOW_ROOM, bottom: SHADOW_ROOM, left: -DESKTOP_SIDEBAR_RADIUS, right: SHADOW_ROOM },
});
