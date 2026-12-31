/** Dresses the main chat shell in the equipped skin, and nothing else. */
import * as React from 'react';
import { Image, Platform, View, type LayoutChangeEvent } from 'react-native';
import { usePathname } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { useEquippedShellSkin, useHonorAssetUrl } from '@/sync/useMemberHonors';
import { isMainShellPath, resolveShellSkin, type ResolvedShellSkin } from '@/utils/lmc/shellSkin';
import { MainShellSkinContext, useMainShellSkin } from './shellSkinContext';

/** The skin applies while the chat is the open page; elsewhere, or with a palette that is not readable, the stock look stays. */
export function MainShellSkinProvider({ children }: { children: React.ReactNode }) {
    const { theme } = useUnistyles();
    const config = useEquippedShellSkin();
    const open = isMainShellPath(usePathname());
    const scheme = theme.dark ? 'dark' : 'light';
    const skin = React.useMemo(() => (open ? resolveShellSkin(config, scheme) : null), [open, config, scheme]);
    return <MainShellSkinContext.Provider value={skin}>{children}</MainShellSkinContext.Provider>;
}

const FILL = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const;

/** From the pane's edge to the sticker, and from the sticker to the column with the senders' pictures that hang beside it. */
const STICKER_EDGE = 16;
const STICKER_CLEARANCE = 56;

/**
 * Whether a sticker fits in the margin beside the words. It is a picture of any colour at full strength, so no
 * text may scroll over it: where the margin is too narrow, on every phone among others, it is not drawn at all.
 */
export function stickerFitsGutter(paneWidth: number, contentWidth: number | `${number}%`, size: number): boolean {
    const column = typeof contentWidth === 'number' ? contentWidth : paneWidth * parseFloat(contentWidth) / 100;
    return (paneWidth - column) / 2 >= STICKER_EDGE + size + STICKER_CLEARANCE;
}

interface BackdropProps {
    /** How wide the centred column of text over it may grow. */
    contentWidth: number | `${number}%`;
    topInset?: number;
    bottomInset?: number;
}

/** The ground of the chat: colour, picture, veil and sticker, all behind the words and deaf to the pointer. */
export const MainShellBackdrop = React.memo(function MainShellBackdrop(props: BackdropProps) {
    const skin = useMainShellSkin();
    return skin ? <ShellSkinBackdrop skin={skin} {...props} /> : null;
});

function ShellSkinBackdrop({ skin, contentWidth, topInset = 0, bottomInset = 0 }: BackdropProps & { skin: ResolvedShellSkin }) {
    // Measured, not taken from the window: the sidebar and a split pane both narrow the chat. No sticker until it is known.
    const [width, setWidth] = React.useState(0);
    const measure = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const { background, sticker, tokens } = skin;
    const picture = useHonorAssetUrl(background?.assetUrl);
    const mark = useHonorAssetUrl(sticker?.assetUrl);
    return (
        <View testID="main-shell-backdrop" onLayout={measure} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ ...FILL, overflow: 'hidden', backgroundColor: tokens.canvasBg }}>
            {background && picture ? (
                <>
                    <Image testID="main-shell-picture" source={{ uri: picture }} resizeMode="cover" accessibilityIgnoresInvertColors style={{ ...FILL, ...(Platform.OS === 'web' ? {} : { width: '100%', height: '100%' }), opacity: background.opacity }} />
                    <View testID="main-shell-scrim" style={{ ...FILL, backgroundColor: tokens.canvasBg, opacity: background.scrim }} />
                </>
            ) : null}
            {sticker && mark && stickerFitsGutter(width, contentWidth, sticker.size) ? (
                <View pointerEvents="none" style={{ position: 'absolute', right: STICKER_EDGE, ...(sticker.position === 'top-right' ? { top: topInset + 12 } : { bottom: bottomInset + 12 }) }}>
                    <Image testID="main-shell-sticker" source={{ uri: mark }} resizeMode="contain" accessibilityIgnoresInvertColors style={{ width: sticker.size, height: sticker.size }} />
                </View>
            ) : null}
        </View>
    );
}
