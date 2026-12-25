import * as React from 'react';
import { useNavigation, useRouter } from 'expo-router';
import { navigateToSession } from '@/hooks/useNavigateToSession';
import { storage } from '@/sync/storage';
import { resolveLoungeExit } from '@/utils/lmc/briefingsViewModel';
import { useLockedChatsStore } from '@/utils/lmc/lockedChats';

/** Leaves the lounge for where the person came from, else their latest live chat, else a new one. */
export function useLoungeExit(): () => void {
    const router = useRouter();
    const navigation = useNavigation();
    return React.useCallback(() => {
        const { sessions, settings } = storage.getState();
        const exit = resolveLoungeExit({
            history: navigation.getState(),
            sessions: Object.values(sessions),
            lockedSessionIds: settings.lockedSessionIds ?? [],
            lockedUnlocked: useLockedChatsStore.getState().unlocked,
        });
        if (exit.kind === 'back') router.dismiss(exit.count);
        // Replacing takes the lounge out of the history, so going back never lands in it again.
        else if (exit.kind === 'session') navigateToSession(router, exit.sessionId, { replace: true });
        else router.replace('/new');
    }, [navigation, router]);
}
