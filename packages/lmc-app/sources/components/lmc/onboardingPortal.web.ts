import type * as React from 'react';
import { createPortal } from 'react-dom';

/**
 * Mount the floating coach bubble onto `document.body` so its z-index (10500)
 * always sits above React Native Web `<Modal>` portals (z-index 9999),
 * AccountMenuLayer (3000), and FloatingSessionDrawer (2000).
 */
export function renderOnboardingOverlayPortal(children: React.ReactNode): React.ReactNode {
    if (typeof document === 'undefined' || !document.body) {
        return children;
    }
    return createPortal(children, document.body);
}
