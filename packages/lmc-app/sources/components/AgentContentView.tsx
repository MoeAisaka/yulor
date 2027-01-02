import { useHeaderHeight } from '@/utils/responsive';
import * as React from 'react';
import { LayoutChangeEvent, Platform, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { ScrollView } from 'react-native-gesture-handler';
import { useKeyboardState } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMainShellSkin, useShellTheme } from './lmc/shellSkinContext';
import { installWebComposerViewport } from '@/utils/webComposerViewport';

/** Glides with the dock when the sidebar changes the pane's width, so the two never part (`sidebarMotion.web.ts`). */
const PANE_ANCHOR = (Platform.OS === 'web' ? { dataSet: { lmcPaneAnchor: 'dock' } } : {}) as object;

interface AgentContentViewProps {
    input?: React.ReactNode | null;
    content?: React.ReactNode | null;
    placeholder?: React.ReactNode | null;
    /** Keep the composer as an overlay while the chat scrolls beneath it. */
    floatingDock?: boolean;
    /** Measured visual inset that the inverted chat list reserves at its bottom. */
    onDockInsetChange?: (inset: number) => void;
    /** Base inset below the floating dock (safe area + native keyboard offset). */
    onDockBaseInsetChange?: (baseInset: number) => void;
    /** Visible dock height used for the bottom fade veil (excludes faded-out overlays). */
    visibleDockHeight?: number;
    /** Extra top clearance for floating status banners on narrow viewports so empty states never collide. */
    placeholderTopInset?: number;
}

export const AgentContentView: React.FC<AgentContentViewProps> = React.memo(({
    input,
    content,
    placeholder,
    floatingDock = false,
    onDockInsetChange,
    onDockBaseInsetChange,
    visibleDockHeight,
    placeholderTopInset = 0,
}) => {
    const theme = useShellTheme('canvas');
    const skinGround = useMainShellSkin()?.tokens.canvasBg;
    // Fade into the chat surface instead of painting black bands over the
    // desktop's graphite background. Native retains its black surface.
    const darkFadeRgb = Platform.OS === 'web' ? '33, 33, 33' : '0, 0, 0';
    const safeArea = useSafeAreaInsets();
    const headerHeight = useHeaderHeight();
    const state = useKeyboardState();
    const keyboardInset = state.isVisible ? Math.max(0, state.height - safeArea.bottom) : 0;
    const [dockHeight, setDockHeight] = React.useState(0);
    const containerRef = React.useRef<View>(null);
    const webDock = Platform.OS === 'web' && floatingDock;
    React.useEffect(() => {
        if (webDock && containerRef.current) {
            return installWebComposerViewport(containerRef.current as unknown as HTMLElement);
        }
    }, [webDock]);
    const dockBottom = (extra: number) => webDock
        ? `calc(var(--lmc-keyboard-inset, 0px) + ${extra}px)` as unknown as number
        : keyboardInset + extra;
    // The compact card stays where its field is anchored (owner's choice,
    // v300): iOS WebKit insists on the caret sitting above the keyboard by a
    // browser-specific strip, so the card may end that far above the keyboard.

    const handleDockLayout = React.useCallback((event: LayoutChangeEvent) => {
        const nextHeight = Math.ceil(event.nativeEvent.layout.height);
        setDockHeight((currentHeight) => (
            Math.abs(currentHeight - nextHeight) < 1 ? currentHeight : nextHeight
        ));
    }, []);

    React.useEffect(() => {
        const baseInset = floatingDock ? keyboardInset + safeArea.bottom : 0;
        onDockBaseInsetChange?.(baseInset);
        onDockInsetChange?.(floatingDock ? dockHeight + baseInset : 0);
    }, [dockHeight, floatingDock, keyboardInset, onDockBaseInsetChange, onDockInsetChange, safeArea.bottom]);

    const fadeDockHeight = visibleDockHeight != null && visibleDockHeight > 0 ? visibleDockHeight : dockHeight;

    if (floatingDock) {
        return (
            <View ref={containerRef} style={{ flexBasis: 0, flexGrow: 1 }}>
                {content && (
                    <View {...PANE_ANCHOR} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: webDock ? dockBottom(0) : 0 }}>
                        {content}
                    </View>
                )}
                {placeholder && (
                    <ScrollView
                        {...PANE_ANCHOR}
                        style={{
                            position: 'absolute',
                            top: safeArea.top + headerHeight + placeholderTopInset,
                            left: 0,
                            right: 0,
                            bottom: dockBottom(dockHeight + safeArea.bottom),
                        }}
                        contentContainerStyle={{ alignItems: 'center', justifyContent: 'center', flexGrow: 1, paddingVertical: 16 }}
                        keyboardShouldPersistTaps="handled"
                        alwaysBounceVertical={false}
                    >
                        {placeholder}
                    </ScrollView>
                )}
                {fadeDockHeight > 0 && (
                    <View
                        {...(webDock ? {dataSet: {lmcChromeFade: 'true', lmcComposerFade: 'true'}} : {})}
                        pointerEvents="none"
                        style={{
                            position: 'absolute',
                            left: 0,
                            right: 0,
                            bottom: dockBottom(0),
                            height: fadeDockHeight + safeArea.bottom + 28,
                            zIndex: 1,
                        }}
                    >
                        <LinearGradient
                            colors={skinGround ? [`${skinGround}00`, `${skinGround}2E`, `${skinGround}${webDock ? 'E0' : 'BD'}`] : theme.dark
                                ? [`rgba(${darkFadeRgb}, 0)`, `rgba(${darkFadeRgb}, 0.20)`, `rgba(${darkFadeRgb}, ${webDock ? 0.84 : 0.66})`]
                                : ['rgba(255, 255, 255, 0)', 'rgba(255, 255, 255, 0.18)', `rgba(255, 255, 255, ${webDock ? 0.88 : 0.74})`]}
                            locations={[0, 0.42, 1]}
                            start={{ x: 0.5, y: 0 }}
                            end={{ x: 0.5, y: 1 }}
                            style={{ flex: 1 }}
                        />
                    </View>
                )}
                <View
                    {...(Platform.OS === 'web' ? { dataSet: { lmcBottomDock: 'true', lmcPaneAnchor: 'center' } } : {})}
                    onLayout={handleDockLayout}
                    pointerEvents="box-none"
                    style={{
                        position: 'absolute',
                        left: 0,
                        right: 0,
                        bottom: dockBottom(safeArea.bottom),
                        zIndex: 2,
                    }}
                >
                    {input}
                </View>
                {webDock && (
                    // iOS WebKit can pan the page past the document end while
                    // revealing the caret. The dock keeps its document position
                    // (moving it back down provokes the next reveal); this
                    // backdrop covers the exposed strip below the body instead.
                    <View
                        {...({ dataSet: { lmcDockBackdrop: 'true' } } as object)}
                        pointerEvents="none"
                        style={{
                            position: 'absolute',
                            left: 0,
                            right: 0,
                            top: '100%',
                            height: 'var(--lmc-dock-extension, 0px)' as unknown as number,
                            backgroundColor: theme.colors.surface,
                            zIndex: 1,
                        }}
                    />
                )}
            </View>
        );
    }

    return (
        <View style={{ flexBasis:0, flexGrow:1, paddingBottom: keyboardInset }}>
            <View {...PANE_ANCHOR} style={{ flexBasis:0, flexGrow:1 }}>
                {content && (
                    <View style={[{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }]}>
                        {content}
                    </View>
                )}
                {placeholder && (
                    <ScrollView
                        style={[{ position: 'absolute', top: safeArea.top + headerHeight + placeholderTopInset, left: 0, right: 0, bottom: 0 }]}
                        contentContainerStyle={{ alignItems: 'center', justifyContent: 'center', flexGrow: 1, paddingVertical: 16 }}
                        keyboardShouldPersistTaps="handled"
                        alwaysBounceVertical={false}
                    >
                        {placeholder}
                    </ScrollView>
                )}
            </View>
            <View
                {...(Platform.OS === 'web' ? { dataSet: { lmcBottomDock: 'true', lmcPaneAnchor: 'center' } } : {})}
                style={{ zIndex: 20 }}
            >
                {input}
            </View>
        </View>
    );
});

// const FallbackKeyboardAvoidingView: React.FC<AgentContentViewProps> = React.memo(({
//     children,
// }) => {
    
// });
