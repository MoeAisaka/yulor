import { lmcLogout, rememberPendingSignOut } from './lmcAuth';
import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { TokenStorage, AuthCredentials } from '@/auth/tokenStorage';
import { syncCreate } from '@/sync/sync';
import * as Updates from 'expo-updates';
import { clearPersistence } from '@/sync/persistence';
import { Platform } from 'react-native';
import { trackLogout } from '@/track';
import { apiSocket } from '@/sync/apiSocket';
import { broadcastAccountChange, watchAccountChanges } from './accountBroadcast';
import { currentInvitation } from './invitation';
import { forgetReturnPath } from './returnPath';
import { isSafeExternalLogoutUrl } from '@/sync/apiOidc';
import { resetLoungeQuickAsk } from '@/components/lmc/briefings/loungeQuickAskStore';

interface AuthContextType {
    isAuthenticated: boolean;
    credentials: AuthCredentials | null;
    login: (token: string, secret: string) => Promise<void>;
    logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children, initialCredentials }: { children: ReactNode; initialCredentials: AuthCredentials | null }) {
    const [isAuthenticated, setIsAuthenticated] = useState(!!initialCredentials);
    const [credentials, setCredentials] = useState<AuthCredentials | null>(initialCredentials);
    useEffect(() => watchAccountChanges(() => {
        apiSocket.disconnect();
        forgetReturnPath();
        resetLoungeQuickAsk();
        setCredentials(null); setIsAuthenticated(false); setCurrentAuth(null);
        window.location.replace('/');
    }), []);

    // Update global auth state when local state changes
    useEffect(() => {
        setCurrentAuth(credentials ? { isAuthenticated, credentials, login, logout } : null);
    }, [isAuthenticated, credentials]);

    const login = async (token: string, secret: string) => {
        const newCredentials: AuthCredentials = { token, secret };
        const success = await TokenStorage.setCredentials(newCredentials);
        if (success) {
            broadcastAccountChange();
            await syncCreate(newCredentials);
            setCredentials(newCredentials);
            setIsAuthenticated(true);
        } else {
            throw new Error('Failed to save credentials');
        }
    };

    const logout = async () => {
        let logoutUrl: string | undefined;
        let told = true;
        if (Platform.OS === 'web') {
            try { ({ logoutUrl } = await lmcLogout()); } catch { told = false; }
        }
        // Whoever signs out leaves nothing here, whether the server answers or not and whatever fails on the way.
        for (const clean of [() => apiSocket.disconnect(), broadcastAccountChange, trackLogout, clearPersistence, forgetReturnPath, resetLoungeQuickAsk, () => TokenStorage.removeCredentials()]) {
            try { await clean(); } catch (error) { console.warn('Sign-out step failed:', error); }
        }
        if (!told) rememberPendingSignOut();

        // Update React state to ensure UI consistency
        setCredentials(null);
        setIsAuthenticated(false);
        
        if (Platform.OS === 'web') {
            const invite = currentInvitation();
            // Single sign-on: end the provider session too, unless an invitation is waiting to be accepted.
            if (!invite && isSafeExternalLogoutUrl(logoutUrl)) {
                window.location.replace(logoutUrl);
                return;
            }
            window.location.replace(invite ? '/#lmc-invite=' + invite : '/');
        } else {
            try {
                await Updates.reloadAsync();
            } catch (error) {
                // In dev mode, reloadAsync will throw ERR_UPDATES_DISABLED
                console.log('Reload failed (expected in dev mode):', error);
            }
        }
    };

    return (
        <AuthContext.Provider
            value={{
                isAuthenticated,
                credentials,
                login,
                logout,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
}

export function useOptionalAuth(): AuthContextType | null {
    return useContext(AuthContext) ?? null;
}

// Helper to get current auth state for non-React contexts
let currentAuthState: AuthContextType | null = null;

export function setCurrentAuth(auth: AuthContextType | null) {
    currentAuthState = auth;
}

export function getCurrentAuth(): AuthContextType | null {
    return currentAuthState;
}
