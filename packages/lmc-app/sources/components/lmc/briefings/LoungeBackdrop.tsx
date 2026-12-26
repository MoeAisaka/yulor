import * as React from 'react';
import { Image, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import type { BriefingBackdrop } from '@/sync/apiBriefings';
import { isWeb, useBriefingImage, useLoungePalette, webData, webStyle } from './loungeTheme';

/** Gone before the left and the lower edge, and never a straight line on the way there. */
const MASK = 'radial-gradient(ellipse 100% 100% at 100% 0%, #000 0%, rgba(0,0,0,.86) 22%, rgba(0,0,0,.56) 46%, rgba(0,0,0,.24) 70%, rgba(0,0,0,.07) 88%, transparent 100%)';

/** A picture like a watermark on letter paper, behind the upper right of the page. It takes no part in anything. */
export const LoungeBackdrop = React.memo(function LoungeBackdrop({ backdrop, width, height, scale = 1, shown = true }: {
    backdrop: Pick<BriefingBackdrop, 'imageUrl' | 'opacity' | 'blurPx'>;
    width: number;
    height: number;
    /** Below 1 for a small copy of the page, so that it looks as soft as the page will. */
    scale?: number;
    /** Steps back once the reader is past the first screen. */
    shown?: boolean;
}) {
    const c = useLoungePalette();
    const image = useBriefingImage(backdrop.imageUrl);
    if (!image.src) return null;
    const blur = backdrop.blurPx * scale;
    // A blurred picture is thin at its own edges: those stay outside the frame.
    const bleed = Math.ceil(blur * 2);
    // Light on a dark page carries further than the same amount of shade on a light one.
    const opacity = backdrop.opacity * (c.dark ? 0.8 : 1);
    const clear = `${c.canvas}00`;
    return (
        <View testID="lounge-backdrop" pointerEvents="none" aria-hidden {...webData({ lmcLoungeWash: String(shown) })}
            style={[{ position: 'absolute', top: 0, right: 0, width, height, overflow: 'hidden', opacity: isWeb || shown ? undefined : 0 }, webStyle({ maskImage: MASK, WebkitMaskImage: MASK })]}>
            <Image testID="lounge-backdrop-image" source={{ uri: image.src }} resizeMode="cover" blurRadius={isWeb ? undefined : blur} accessibilityIgnoresInvertColors
                style={[{ position: 'absolute', top: -bleed, right: -bleed, width: width + bleed * 2, height: height + bleed * 2, opacity }, webStyle({ filter: `blur(${blur}px) saturate(1.15)` })]} />
            {/* No masks outside the browser: the page's own ground closes over the two open edges instead. */}
            {isWeb ? null : (
                <>
                    <LinearGradient colors={[c.canvas, clear]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} />
                    <LinearGradient colors={[clear, c.canvas]} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} />
                </>
            )}
        </View>
    );
});
