import { useState, useCallback, useEffect } from 'react';
import { Platform } from 'react-native';
import { MMKV } from 'react-native-mmkv';
import {
    getLastViewedTitle,
    setLastViewedTitle,
    getLatestTitle,
    loadLatestTitle,
} from '@/changelog';

const mmkv = new MMKV();

function computeHasUnread(latestTitle: string): boolean {
    if (!latestTitle) return false;
    const lastViewed = getLastViewedTitle();

    // On first install (no old or new key), mark as read
    // If old version key exists but new title key doesn't, this is a
    // migration — show the banner
    if (!lastViewed) {
        const hadOldKey = mmkv.contains('changelog-last-viewed-version');
        if (!hadOldKey) {
            setLastViewedTitle(latestTitle);
            return false;
        }
        // Migration from old system — treat as unread
        return true;
    }

    return latestTitle !== lastViewed;
}

export function useChangelog() {
    const [latestTitle, setLatestTitle] = useState<string>(() => getLatestTitle());
    const [hasUnread, setHasUnread] = useState<boolean>(() => computeHasUnread(getLatestTitle()));

    useEffect(() => {
        if (latestTitle) return;
        let cancelled = false;
        const load = () => {
            void loadLatestTitle().then((title) => {
                if (cancelled || !title) return;
                setLatestTitle(title);
                setHasUnread(computeHasUnread(title));
            });
        };

        // Defer non-critical changelog badge check on Web until after first paint
        // so the lazy changelog JSON chunk never competes with chat hydration.
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
            if (typeof (window as any).requestIdleCallback === 'function') {
                const handle = (window as any).requestIdleCallback(load, { timeout: 2500 });
                return () => {
                    cancelled = true;
                    (window as any).cancelIdleCallback?.(handle);
                };
            }
            const timer = setTimeout(load, 1500);
            return () => {
                cancelled = true;
                clearTimeout(timer);
            };
        }

        load();
        return () => {
            cancelled = true;
        };
    }, [latestTitle]);

    const markAsRead = useCallback(() => {
        if (latestTitle) {
            setLastViewedTitle(latestTitle);
            setHasUnread(false);
        }
    }, [latestTitle]);

    return {
        hasUnread,
        latestTitle,
        markAsRead
    };
}
