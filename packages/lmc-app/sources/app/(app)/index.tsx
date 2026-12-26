import React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { useUnistyles } from 'react-native-unistyles';
import { useAuth } from '@/auth/AuthContext';
import { takeReturnPath } from '@/auth/returnPath';
import { LmcLogin } from '@/components/LmcLogin';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useIsDataReady } from '@/sync/storage';
import { resolveLandingRoute } from '@/utils/lmc/briefingsViewModel';

/** How long to wait for the account before opening the ordinary page, e.g. on a poor connection. */
const ACCOUNT_WAIT_MS = 5000;

/**
 * Visiting the root workspace URL (`/`) opens the clean Create Session screen
 * (`/new`), or the executive lounge (`/briefings`) for accounts an admin gave it
 * to, once workspace data and the account have loaded. Existing sessions
 * remain immediately reachable in the sidebar (desktop) or floating drawer
 * (mobile) and direct `/session/<id>` URLs stay on their target session.
 * A page that was asked for before signing in comes first, once.
 */
function LmcHome() {
    const router = useRouter();
    const { theme } = useUnistyles();
    const ready = useIsDataReady();
    const focused = useIsFocused();
    const { loaded, executiveBriefing } = useCurrentLmcAccount();
    const [waitedOut, setWaitedOut] = React.useState(false);
    React.useEffect(() => {
        if (!ready || loaded) return;
        const timer = setTimeout(() => setWaitedOut(true), ACCOUNT_WAIT_MS);
        return () => clearTimeout(timer);
    }, [ready, loaded]);
    const target = resolveLandingRoute({ ready, accountLoaded: loaded, executiveBriefing, waitedOut });
    const redirected = React.useRef(false);
    React.useEffect(() => {
        if (!focused) { redirected.current = false; return; }
        if (redirected.current) return;
        const asked = takeReturnPath();
        if (asked) {
            redirected.current = true;
            router.replace(asked as Href);
            return;
        }
        if (!target) return;
        redirected.current = true;
        router.replace(target);
    }, [focused, target, router]);
    return (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface }}>
            <ActivityIndicator size="small" color={theme.colors.textSecondary} />
        </View>
    );
}

export default function Home() { return useAuth().isAuthenticated ? <LmcHome /> : <LmcLogin />; }
