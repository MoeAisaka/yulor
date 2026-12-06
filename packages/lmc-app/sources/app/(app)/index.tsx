import React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { useUnistyles } from 'react-native-unistyles';
import { useAuth } from '@/auth/AuthContext';
import { LmcLogin } from '@/components/LmcLogin';
import { useIsDataReady } from '@/sync/storage';

/**
 * Visiting the root workspace URL (`/`) always opens the clean Create Session
 * screen (`/new`) once workspace data has hydrated, while existing sessions
 * remain immediately reachable in the sidebar (desktop) or floating drawer
 * (mobile) and direct `/session/<id>` URLs stay on their target session.
 */
function LmcHome() {
    const router = useRouter();
    const { theme } = useUnistyles();
    const ready = useIsDataReady();
    const focused = useIsFocused();
    const redirected = React.useRef(false);
    React.useEffect(() => {
        if (!focused) { redirected.current = false; return; }
        if (!ready || redirected.current) return;
        redirected.current = true;
        router.replace('/new');
    }, [focused, ready, router]);
    return (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface }}>
            <ActivityIndicator size="small" color={theme.colors.textSecondary} />
        </View>
    );
}

export default function Home() { return useAuth().isAuthenticated ? <LmcHome /> : <LmcLogin />; }
