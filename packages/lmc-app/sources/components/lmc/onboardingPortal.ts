import type * as React from 'react';

/** Native fallback: render inline inside SidebarNavigator's root overlay. */
export function renderOnboardingOverlayPortal(children: React.ReactNode): React.ReactNode {
    return children;
}
