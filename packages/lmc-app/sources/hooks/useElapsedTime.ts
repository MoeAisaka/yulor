import { useEffect, useState } from 'react';
import { isWebDocumentHidden } from '@/utils/webVisibility';

export function useElapsedTime(date: Date | number | null | undefined): number {
    const [elapsedSeconds, setElapsedSeconds] = useState(0);

    useEffect(() => {
        // Handle null/undefined dates
        if (!date) {
            setElapsedSeconds(0);
            return;
        }

        // Convert to timestamp if Date object
        const timestamp = date instanceof Date ? date.getTime() : date;

        // Update function to calculate elapsed seconds
        const updateElapsed = () => {
            const now = Date.now();
            const elapsed = Math.max(0, Math.floor((now - timestamp) / 1000));
            setElapsedSeconds(elapsed);
        };

        // Initial update
        updateElapsed();

        // Skip background 1s ticks while the web tab is hidden; catch up immediately on return.
        const interval = setInterval(() => {
            if (isWebDocumentHidden()) return;
            updateElapsed();
        }, 1000);
        const onVisibility = () => {
            if (!isWebDocumentHidden()) updateElapsed();
        };
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisibility);
        }

        // Cleanup
        return () => {
            clearInterval(interval);
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onVisibility);
            }
        };
    }, [date]);

    return elapsedSeconds;
}