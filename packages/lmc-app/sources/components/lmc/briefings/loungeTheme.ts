/** The lounge's own look: paper, ink type and hairlines, shared by the page, reader and publisher. */
import * as React from 'react';
import { Image, Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/ui/tokens';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { LOUNGE_CANVAS, customRoomTones } from '../shellCanvas';
import { isBriefingAssetUrl, resolveBriefingAssetBlobUrl, useBriefingAssetUrl } from '@/sync/apiBriefings';
import { loadUIFont } from '@/utils/personalizationFontAssets';

/** Ink on paper, for what is printed: covers and portraits look the same in both themes. */
export const print = { paper: '#FAFAFA', ink: '#18181B', mute: '#666666', line: '#BBBBBB' };

/** Shared top bar height across Reading Room and Issue Reader so the hairline divider never jumps. */
export const LOUNGE_MASTHEAD_HEIGHT = 68;

export const isWeb = Platform.OS === 'web';
export const isZh = () => isChineseLanguage(getCurrentLanguage());

export function useLoungePalette() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const dark = Boolean(theme.dark);
    // The user's own background, when there is one; the printed parts and the band stay as they are.
    const own = customRoomTones(theme);
    const live = dark ? '#4ADE80' : '#15803D';
    const caution = dark ? '#FBBF24' : '#B45309';
    const danger = dark ? '#F87171' : '#B91C1C';
    // Long working days on the usage chart.
    const ember = dark ? '#FB923C' : '#C2410C';
    return {
        dark,
        canvas: own?.canvas ?? LOUNGE_CANVAS[dark ? 'dark' : 'light'],
        paper: own?.paper ?? (dark ? '#27272A' : '#FFFFFF'),
        ink: own?.ink ?? (dark ? '#F5F5F5' : '#18181B'),
        sub: own?.sub ?? (dark ? '#BBBBBB' : '#575757'),
        mute: own?.mute ?? (dark ? '#A1A1AA' : '#666666'),
        line: own?.line ?? (dark ? 'rgba(255,255,255,0.13)' : 'rgba(24,24,27,0.13)'),
        soft: own?.fill ?? (dark ? 'rgba(255,255,255,0.06)' : 'rgba(24,24,27,0.045)'),
        /** The production band stays ink in both themes. */
        band: dark ? '#09090B' : '#18181B',
        onBand: '#FAFAFA',
        onBandSub: '#BBBBBB',
        bandLine: 'rgba(255,255,255,0.18)',
        accent: own ? own.readable(colors.brandInk) : colors.brandInk,
        brand: colors.brand,
        onBrand: colors.onBrand,
        live: own ? own.readable(live) : live,
        caution: own ? own.readable(caution) : caution,
        danger: own ? own.readable(danger) : danger,
        ember: own ? own.readable(ember) : ember,
        theme,
    };
}
export type LoungePalette = ReturnType<typeof useLoungePalette>;

/**
 * Headlines and figures. Didone for Latin, Songti SC where macOS provides it, and self-hosted
 * LMC Songti (Noto Serif SC) so iOS/Android/Windows match the same editorial Songti feel as PC.
 */
export const serif = Platform.select({
    web: { fontFamily: 'Didot, "Bodoni 72", "Songti SC", "LMC Songti", "Noto Serif CJK SC", "Source Han Serif SC", Georgia, serif' },
    ios: { fontFamily: 'Didot' },
    default: { fontFamily: 'serif' },
}) as { fontFamily: string };
export const figures = { ...serif, fontVariant: ['tabular-nums'] as 'tabular-nums'[] };

/** Load the self-hosted Songti webfont on demand inside the Reading Room so mobile browsers render editorial serif headlines like PC. */
export function useLoungeSerifFont(): void {
    React.useEffect(() => {
        if (!isWeb || typeof document === 'undefined') return;
        void loadUIFont('songti');
    }, []);
}

export const webData = (dataSet: Record<string, string>) => (isWeb ? { dataSet } : {}) as object;
export const webStyle = (style: Record<string, unknown>) => (isWeb ? style : {}) as object;

export type BriefingImage = { src: string | null; width: number; height: number; state: 'none' | 'loading' | 'ready' | 'failed' };

/** Sizes already measured, so a cover that comes back is there at once instead of behind a spinner. */
const measured = new Map<string, { url: string; width: number; height: number }>();

/** A signed-in picture with its real size, and a plain answer when it cannot be shown. */
export function useBriefingImage(url: string | null | undefined): BriefingImage {
    const src = useBriefingAssetUrl(url);
    const [, setMeasured] = React.useState(0);
    const [failedUrl, setFailedUrl] = React.useState<string | null>(null);
    React.useEffect(() => {
        if (!url || src || /^(?:data|blob|https?):/.test(url)) return;
        let live = true;
        // The same request the hook above is waiting for; asked again only to learn that it failed.
        void (isBriefingAssetUrl(url) ? resolveBriefingAssetBlobUrl(url) : Promise.resolve(null)).then((found) => {
            if (live && !found) setFailedUrl(url);
        });
        return () => { live = false; };
    }, [url, src]);
    React.useEffect(() => {
        if (!src || !url || measured.has(src)) return;
        let live = true;
        Image.getSize(src, (width, height) => {
            if (!live) return;
            measured.set(src, { url, width, height });
            setMeasured((count) => count + 1);
        }, () => { if (live) setFailedUrl(url); });
        return () => { live = false; };
    }, [src, url]);
    if (!url) return { src: null, width: 0, height: 0, state: 'none' };
    if (failedUrl === url) return { src: null, width: 0, height: 0, state: 'failed' };
    const size = src ? measured.get(src) : undefined;
    // For one render after a change of picture the hook still holds the previous one.
    if (src && size && size.url === url && size.width > 0) return { src, width: size.width, height: size.height, state: 'ready' };
    return { src: null, width: 0, height: 0, state: 'loading' };
}
