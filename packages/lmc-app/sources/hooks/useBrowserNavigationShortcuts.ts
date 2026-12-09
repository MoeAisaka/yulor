import { useModal } from '@/modal';
import { useOverlayNav } from '@/-session/sessionOverlayNav';
import {
    canRouteForward,
    canUseRouteBack,
    getNavigatorCanGoBack,
    getKeyboardNavigationDirection,
    getMouseNavigationDirection,
} from '@/navigation/browserNavigation';
import { useBrowserNavigationStore } from '@/navigation/browserNavigationStore';
import { useGlobalSearchParams, usePathname, useRouter } from 'expo-router';
import * as React from 'react';
import { Platform } from 'react-native';

function runRouteBack(router: ReturnType<typeof useRouter>): boolean {
    const nav = useBrowserNavigationStore.getState();
    if (!nav.routeHistory || !canUseRouteBack(nav.routeHistory, getNavigatorCanGoBack(router))) {
        return false;
    }
    nav.markRouteBack();
    router.back();
    return true;
}

function runRouteForward(): boolean {
    const nav = useBrowserNavigationStore.getState();
    if (!nav.routeHistory || !canRouteForward(nav.routeHistory)) {
        return false;
    }
    if (typeof window === 'undefined') {
        return false;
    }
    nav.markRouteForward();
    window.history.forward();
    return true;
}

export function useBrowserNavigationShortcuts() {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useGlobalSearchParams();
    const { dismissTopModal } = useModal();
    const syncRoutePathname = useBrowserNavigationStore((state) => state.syncRoutePathname);
    const mouseNavigationHandledRef = React.useRef(false);
    const routeKey = React.useMemo(() => {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
            return `${window.location.pathname}${window.location.search}`;
        }
        return pathname;
    }, [pathname, searchParams]);

    React.useEffect(() => {
        syncRoutePathname(routeKey);
    }, [routeKey, syncRoutePathname]);

    const runBack = React.useCallback(() => {
        if (dismissTopModal()) return true;
        if (useOverlayNav.getState().back()) return true;
        return runRouteBack(router);
    }, [dismissTopModal, router]);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') {
            return;
        }

        const onKeyDown = (event: KeyboardEvent) => {
            if (getKeyboardNavigationDirection(event) !== 'back') {
                return;
            }
            if (runBack()) {
                event.preventDefault();
                event.stopPropagation();
            }
        };

        const onMouseUp = (event: MouseEvent) => {
            const direction = getMouseNavigationDirection(event);
            if (!direction) {
                return;
            }

            const handled = direction === 'back'
                ? runBack()
                : runRouteForward();
            if (handled) {
                mouseNavigationHandledRef.current = true;
                event.preventDefault();
                event.stopPropagation();
            } else {
                mouseNavigationHandledRef.current = false;
            }
        };

        const onAuxClick = (event: MouseEvent) => {
            if (getMouseNavigationDirection(event) && mouseNavigationHandledRef.current) {
                mouseNavigationHandledRef.current = false;
                event.preventDefault();
                event.stopPropagation();
            }
        };

        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('mouseup', onMouseUp, true);
        window.addEventListener('auxclick', onAuxClick, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('mouseup', onMouseUp, true);
            window.removeEventListener('auxclick', onAuxClick, true);
        };
    }, [runBack]);
}

export function BrowserNavigationShortcuts() {
    useBrowserNavigationShortcuts();
    return null;
}
