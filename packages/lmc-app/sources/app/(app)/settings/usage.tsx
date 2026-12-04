import * as React from 'react';
import { useRouter } from 'expo-router';
import { openUsage } from '@/components/lmc/UsageDialog';

/**
 * Legacy standalone `/settings/usage` route retired into the workspace modal
 * (`UsageDialog`). Direct visits and bookmarks land cleanly back in the main
 * workspace and open the modal there.
 */
export default function RetiredUsageRoute() {
    const router = useRouter();
    const handled = React.useRef(false);

    React.useEffect(() => {
        if (handled.current) return;
        handled.current = true;
        router.replace('/');
        setTimeout(() => openUsage(), 0);
    }, [router]);

    return null;
}
