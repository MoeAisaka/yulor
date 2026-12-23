import 'react-native-quick-base64';
import '../theme.css';
import '../interaction.css';
import * as React from 'react';
import * as SplashScreen from 'expo-splash-screen';
import * as Fonts from 'expo-font';
import { FontAwesome, Ionicons, Octicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { AuthCredentials, TokenStorage } from '@/auth/tokenStorage';
import { WebInputProbeRuntime } from '@/components/lmc/WebInputProbeRuntime';
import { PersonalizationRuntime, applyPersonalizationImmediately } from '@/components/lmc/PersonalizationRuntime';
import { AuthProvider } from '@/auth/AuthContext';
import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { initialWindowMetrics, SafeAreaProvider, useSafeAreaInsets, type Metrics } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SidebarNavigator } from '@/components/SidebarNavigator';
import sodium from '@/encryption/libsodium.lib';
import { View, Platform, AppState } from 'react-native';
import { ModalProvider } from '@/modal';
import { tracking } from '@/track/tracking';
import { syncRestore } from '@/sync/sync';
import { useTrackScreens } from '@/track/useTrackScreens';
import { FaviconPermissionIndicator } from '@/components/web/FaviconPermissionIndicator';
import { CommandPaletteProvider } from '@/components/CommandPalette/CommandPaletteProvider';
import { StatusBarProvider } from '@/components/StatusBarProvider';
// import * as SystemUI from 'expo-system-ui';
import { initConsoleLogging, setConsoleOutputEnabled } from '@/utils/consoleLogging';
import { storage, useLocalSetting, useSetting } from '@/sync/storage';
import { codeAssetFont } from '@/sync/personalizationFonts';
import { loadUIFont } from '@/utils/personalizationFontAssets';
import { PlatformNoticePill } from '@/components/lmc/PlatformNoticePill';
import { ensureKatexStylesheet } from '@/components/markdown/MathRenderer';
import { useUnistyles } from 'react-native-unistyles';
import { AsyncLock } from '@/utils/lock';
import { useTauriZoom } from '@/hooks/useTauriZoom';
import { useTauriDrag } from '@/hooks/useTauriDrag';
import { BrowserNavigationShortcuts } from '@/hooks/useBrowserNavigationShortcuts';
import { attachWebPushNavigationListener } from '@/sync/webPush';
import { ensureLanguageLoaded, subscribeLanguageLoaded } from '@/text';

export {
    // Catch any errors thrown by the Layout component.
    ErrorBoundary,
} from 'expo-router';

// Configure splash screen
SplashScreen.setOptions({
    fade: true,
    duration: 300,
})
SplashScreen.preventAutoHideAsync();

// Set window background color - now handled by Unistyles
// SystemUI.setBackgroundColorAsync('white');

// Remote logging to local log server (configured via Dev > Log Server setting)
initConsoleLogging()

// Component to apply horizontal safe area padding
function HorizontalSafeAreaWrapper({ children }: { children: React.ReactNode }) {
    const insets = useSafeAreaInsets();
    return (
        <View style={{
            flex: 1,
            paddingLeft: insets.left,
            paddingRight: insets.right
        }}>
            {children}
        </View>
    );
}

let lock = new AsyncLock();
let loaded = false;

/** Synchronously measure real CSS safe-area insets + viewport on Web so Frame 1 never flashes at inset=0. */
function readWebInitialWindowMetrics(): Metrics | null {
    if (Platform.OS !== 'web' || typeof document === 'undefined' || typeof window === 'undefined' || !document.body) {
        return null;
    }
    try {
        const probe = document.createElement('div');
        probe.style.position = 'fixed';
        probe.style.left = '0';
        probe.style.top = '0';
        probe.style.width = '0';
        probe.style.height = '0';
        probe.style.visibility = 'hidden';
        probe.style.pointerEvents = 'none';
        probe.style.paddingTop = 'env(safe-area-inset-top, 0px)';
        probe.style.paddingRight = 'env(safe-area-inset-right, 0px)';
        probe.style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
        probe.style.paddingLeft = 'env(safe-area-inset-left, 0px)';
        document.body.appendChild(probe);
        const computed = window.getComputedStyle(probe);
        const insets = {
            top: parseInt(computed.paddingTop || '0', 10) || 0,
            right: parseInt(computed.paddingRight || '0', 10) || 0,
            bottom: parseInt(computed.paddingBottom || '0', 10) || 0,
            left: parseInt(computed.paddingLeft || '0', 10) || 0,
        };
        document.body.removeChild(probe);
        return {
            insets,
            frame: {
                x: 0,
                y: 0,
                width: document.documentElement.clientWidth || window.innerWidth || 0,
                height: document.documentElement.clientHeight || window.innerHeight || 0,
            },
        };
    } catch {
        return null;
    }
}

function resolveWebAssetUri(asset: unknown): string | null {
    if (typeof asset === 'string' && asset.length > 0) return asset;
    if (asset && typeof asset === 'object') {
        const candidate = (asset as { uri?: unknown; default?: unknown }).uri
            ?? (asset as { default?: unknown }).default;
        if (typeof candidate === 'string' && candidate.length > 0) return candidate;
    }
    return null;
}

function preloadWebChromeImages(): Promise<unknown> {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof window.Image === 'undefined') {
        return Promise.resolve();
    }
    const assets = [
        require('@/assets/images/icon-agy.png'),
        require('@/assets/images/icon-claude.png'),
        require('@/assets/images/icon-gpt.png'),
    ];
    return Promise.all(
        assets.map((asset) => new Promise<void>((resolve) => {
            const uri = resolveWebAssetUri(asset);
            if (!uri) {
                resolve();
                return;
            }
            const img = new window.Image();
            img.decoding = 'sync';
            img.onload = () => {
                if (typeof img.decode === 'function') {
                    void img.decode().catch(() => {}).finally(resolve);
                } else {
                    resolve();
                }
            };
            img.onerror = () => resolve();
            img.src = uri;
        })),
    );
}

async function loadFonts(activeUiFont?: string, activeCodeFont?: string) {
    await lock.inLock(async () => {
        if (loaded) {
            return;
        }
        loaded = true;
        const baseFonts = {
            SpaceMono: require('@/assets/fonts/SpaceMono-Regular.ttf'),
            'IBMPlexSans-Regular': require('@/assets/fonts/IBMPlexSans-Regular.ttf'),
            'IBMPlexSans-Italic': require('@/assets/fonts/IBMPlexSans-Italic.ttf'),
            'IBMPlexSans-SemiBold': require('@/assets/fonts/IBMPlexSans-SemiBold.ttf'),
            'IBMPlexMono-Regular': require('@/assets/fonts/IBMPlexMono-Regular.ttf'),
            'IBMPlexMono-Italic': require('@/assets/fonts/IBMPlexMono-Italic.ttf'),
            'IBMPlexMono-SemiBold': require('@/assets/fonts/IBMPlexMono-SemiBold.ttf'),
            'BricolageGrotesque-Bold': require('@/assets/fonts/BricolageGrotesque-Bold.ttf'),
        };

        if (Platform.OS === 'web') {
            // Attach KaTeX stylesheet eagerly (~5KB brotli, immutable-cached; browsers only
            // fetch math woff2 faces when a formula actually renders).
            ensureKatexStylesheet();

            // Never defer visual fonts/icons past first paint: wait until icon fonts,
            // base typography, active user UI/code fonts (all weights), and chrome icons
            // are decoded so Frame 1 never exhibits FOUT, empty icon circles, or blank logos.
            // Keep only a generous 5s offline safety ceiling so broken networks never deadlock.
            const visualBootTasks: Promise<unknown>[] = [
                Fonts.loadAsync({
                    ...baseFonts,
                    ...Ionicons.font,
                    ...Octicons.font,
                    ...FontAwesome.font,
                }).catch(() => {}),
                preloadWebChromeImages(),
            ];
            if (activeUiFont && activeUiFont !== 'plex' && activeUiFont !== 'system') {
                visualBootTasks.push(loadUIFont(activeUiFont as any).catch(() => {}));
            }
            if (activeCodeFont && activeCodeFont !== 'plex' && activeCodeFont !== 'system' && activeCodeFont !== activeUiFont) {
                visualBootTasks.push(loadUIFont(activeCodeFont as any).catch(() => {}));
            }
            await Promise.race([
                Promise.all(visualBootTasks),
                new Promise<void>((resolve) => setTimeout(resolve, 5000)),
            ]);
            return;
        }

        await Fonts.loadAsync({
            ...baseFonts,
            ...FontAwesome.font,
        });
    });
}

function getDevEnvironmentCredentials(): AuthCredentials | null {
    if (!__DEV__) {
        return null;
    }

    const token = process.env.EXPO_PUBLIC_DEV_TOKEN;
    const secret = process.env.EXPO_PUBLIC_DEV_SECRET;
    if (!token || !secret) {
        return null;
    }

    return { token, secret };
}

function getDevWebQueryCredentials(): AuthCredentials | null {
    if (!__DEV__ || Platform.OS !== 'web' || typeof window === 'undefined') {
        return null;
    }

    const params = new URLSearchParams(window.location.search);
    const token = params.get('dev_token');
    const secret = params.get('dev_secret');
    if (!token || !secret) {
        return null;
    }

    return { token, secret };
}

export default function RootLayout() {
    useTauriZoom();
    useTauriDrag();
    const router = useRouter();
    const { theme } = useUnistyles();
    const navigationTheme = React.useMemo(() => {
        if (theme.dark) {
            return {
                ...DarkTheme,
                colors: {
                    ...DarkTheme.colors,
                    background: theme.colors.groupped.background,
                }
            }
        }
        return {
            ...DefaultTheme,
            colors: {
                ...DefaultTheme.colors,
                background: theme.colors.groupped.background,
            }
        };
    }, [theme.dark]);

    //
    // Init sequence
    //
    const [initState, setInitState] = React.useState<{ credentials: AuthCredentials | null } | null>(null);
    const [localeRevision, setLocaleRevision] = React.useState(0);
    const webInitialMetrics = React.useMemo(() => readWebInitialWindowMetrics(), []);
    React.useEffect(() => subscribeLanguageLoaded(() => setLocaleRevision((v) => v + 1)), []);
    React.useEffect(() => {
        (async () => {
            try {
                const [, credentials] = await Promise.all([
                    sodium.ready,
                    TokenStorage.getCredentials(),
                ]);

                if (credentials) {
                    await syncRestore(credentials);
                }

                // Apply the signed-in account's theme, CSS variables, active language,
                // and cached UI/icon fonts BEFORE mounting SidebarNavigator so refreshes
                // never flash a misaligned signed-out-default frame first.
                const bootedSettings = storage.getState().settings;
                applyPersonalizationImmediately(
                    bootedSettings.personalization,
                    bootedSettings.themePreference,
                    bootedSettings.seasonalSkinPreference,
                );
                const activeCodeFont = codeAssetFont(
                    bootedSettings.personalization.codeFont,
                    bootedSettings.personalization.uiFont,
                );
                await Promise.all([
                    ensureLanguageLoaded(bootedSettings.preferredLanguage),
                    loadFonts(bootedSettings.personalization.uiFont, activeCodeFont),
                ]);

                setInitState({ credentials });
            } catch (error) {
                console.error('Error initializing:', error);
            }
        })();
    }, []);

    React.useEffect(() => {
        if (initState) {
            setTimeout(() => {
                SplashScreen.hideAsync();
            }, 100);
        }
    }, [initState]);

    // Track the screens
    useTrackScreens()

    // Sync console output toggle from Dev screen
    const consoleLoggingEnabled = useLocalSetting('consoleLoggingEnabled');
    const preferredLanguage = useSetting('preferredLanguage');
    React.useEffect(() => {
        if (preferredLanguage) {
            void ensureLanguageLoaded(preferredLanguage);
        }
    }, [preferredLanguage]);
    const devModeEnabled = __DEV__ || useLocalSetting('devModeEnabled');
    React.useEffect(() => {
        setConsoleOutputEnabled(consoleLoggingEnabled);
    }, [consoleLoggingEnabled]);

    React.useEffect(() => {
        if (Platform.OS !== 'web') {
            return;
        }
        return attachWebPushNavigationListener((path) => {
            router.push(path as never);
        });
    }, [router]);


    //
    // Not inited
    //

    if (!initState) {
        return null;
    }

    //
    // Boot
    //

    let providers = (
        <SafeAreaProvider initialMetrics={webInitialMetrics ?? initialWindowMetrics}>
            <KeyboardProvider preload={false}>
                {/* The web root used to be transparent, so the page showed
                    through around the centred column — and the page colour is
                    written once at boot, while the tree follows the theme. Left
                    idle across a system light/dark switch the two disagreed and
                    the margins went black under a light app. Painting it from
                    the same theme the cards use makes that impossible. */}
                <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.colors.groupped.background }}>
                    <AuthProvider initialCredentials={initState.credentials}>
                        <ThemeProvider value={navigationTheme}>
                            <StatusBarProvider />
                            <ModalProvider>
                                <BrowserNavigationShortcuts />
                                <CommandPaletteProvider>
                                        <HorizontalSafeAreaWrapper>
                                            <SidebarNavigator key={`${preferredLanguage ?? 'default'}:${localeRevision}`} />
                                        </HorizontalSafeAreaWrapper>
                                        <PlatformNoticePill key={`notice:${preferredLanguage ?? 'default'}:${localeRevision}`} />
                                </CommandPaletteProvider>
                            </ModalProvider>
                        </ThemeProvider>
                    </AuthProvider>
                </GestureHandlerRootView>
            </KeyboardProvider>
        </SafeAreaProvider>
    );


    return (
        <>
            {providers}
            {/* Mount after providers so all mounted useUnistyles() consumers register
                their theme listeners before PersonalizationRuntime runs updateTheme(). */}
            <PersonalizationRuntime />
            <WebInputProbeRuntime />
            <FaviconPermissionIndicator />
        </>
    );
}
