import * as React from 'react';
import { Platform, View } from 'react-native';
import { DESKTOP_LOGO_LEFT, DESKTOP_LOGO_SIZE, useInert } from './desktopShell';
import { YulorLogoEasterEgg } from './YulorLogoEasterEgg';

/**
 * The one logo of the desktop page. It stands above both the rail and the open sidebar and is never
 * swapped for another, so collapsing and expanding have nothing to line up and nothing to blink.
 * Open, it takes its own clicks; collapsed, they go through it to the rail's expand button, whose
 * hover turns it into the panel icon (see `sidebarMotion.web.ts`).
 * `top` is one number for both states, in the Mac shell too: there both cards start below the window buttons.
 */
export const DesktopBrandLogo = React.memo(function DesktopBrandLogo({ collapsed, top }: { collapsed: boolean; top: number }) {
    const ref = React.useRef<View>(null);
    useInert(ref, collapsed);
    return (
        <View
            ref={ref}
            testID="desktop-brand-logo"
            aria-hidden={collapsed}
            pointerEvents={collapsed ? 'none' : 'box-none'}
            {...(Platform.OS === 'web' ? ({ dataSet: { lmcDesktopLogo: collapsed ? 'rail' : 'sidebar' } } as object) : {})}
            style={{ position: 'absolute', left: DESKTOP_LOGO_LEFT, top, width: DESKTOP_LOGO_SIZE, height: DESKTOP_LOGO_SIZE, zIndex: 21, overflow: 'visible' }}
        >
            <YulorLogoEasterEgg size={DESKTOP_LOGO_SIZE} borderRadius={8} />
        </View>
    );
});
