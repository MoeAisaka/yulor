/** The lounge's own look: paper, ink type and hairlines, shared by the page, reader and publisher. */
import * as React from 'react';
import { Image, Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/ui/tokens';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { isBriefingAssetUrl, resolveBriefingAssetBlobUrl, useBriefingAssetUrl } from '@/sync/apiBriefings';

/** Ink on paper, for what is printed: covers and portraits look the same in both themes. */
export const print = { paper: '#FAFAFA', ink: '#18181B', mute: '#666666', line: '#BBBBBB' };

export const isWeb = Platform.OS === 'web';
export const isZh = () => isChineseLanguage(getCurrentLanguage());

export function useLoungePalette() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const dark = Boolean(theme.dark);
    return {
        dark,
        canvas: dark ? '#18181B' : '#FAFAFA',
        paper: dark ? '#27272A' : '#FFFFFF',
        ink: dark ? '#F5F5F5' : '#18181B',
        sub: dark ? '#BBBBBB' : '#575757',
        mute: dark ? '#A1A1AA' : '#666666',
        line: dark ? 'rgba(255,255,255,0.13)' : 'rgba(24,24,27,0.13)',
        soft: dark ? 'rgba(255,255,255,0.06)' : 'rgba(24,24,27,0.045)',
        /** The production band stays ink in both themes. */
        band: dark ? '#09090B' : '#18181B',
        onBand: '#FAFAFA',
        onBandSub: '#BBBBBB',
        bandLine: 'rgba(255,255,255,0.18)',
        accent: colors.brandInk,
        brand: colors.brand,
        onBrand: colors.onBrand,
        live: dark ? '#4ADE80' : '#15803D',
        theme,
    };
}
export type LoungePalette = ReturnType<typeof useLoungePalette>;

/** Headlines and figures. Didone where the system has one, then the Song faces for Chinese. */
export const serif = Platform.select({
    web: { fontFamily: 'Didot, "Bodoni 72", "LMC Songti", "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", Georgia, serif' },
    ios: { fontFamily: 'Didot' },
    default: { fontFamily: 'serif' },
}) as { fontFamily: string };
export const figures = { ...serif, fontVariant: ['tabular-nums'] as 'tabular-nums'[] };

const STYLE_ID = 'lmc-lounge-style';
export function installLoungeStyle() {
    if (!isWeb || typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
[data-lmc-lounge-lift]{transition:transform 260ms cubic-bezier(.16,1,.3,1)}
@media(hover:hover){[data-lmc-lounge-lift]:hover{transform:translateY(-6px)}}
[data-lmc-lounge-lift]:active{transform:translateY(-2px)}
@keyframes lmc-lounge-breathe{0%,100%{opacity:.5;transform:scale(1)}50%{opacity:0;transform:scale(2.4)}}
[data-lmc-lounge-breathe]{animation:lmc-lounge-breathe 2.6s ease-in-out infinite}
html[data-lmc-motion="off"] [data-lmc-lounge-lift]{transition:none;transform:none}
html[data-lmc-motion="off"] [data-lmc-lounge-breathe]{animation:none;opacity:0}
@media(prefers-reduced-motion:reduce){[data-lmc-lounge-lift]{transition:none!important;transform:none!important}[data-lmc-lounge-breathe]{animation:none!important;opacity:0!important}}
`;
    document.head.appendChild(style);
}

export const webData = (dataSet: Record<string, string>) => (isWeb ? { dataSet } : {}) as object;
export const webStyle = (style: Record<string, unknown>) => (isWeb ? style : {}) as object;

export type BriefingImage = { src: string | null; width: number; height: number; state: 'none' | 'loading' | 'ready' | 'failed' };

/** A signed-in picture with its real size, and a plain answer when it cannot be shown. */
export function useBriefingImage(url: string | null | undefined): BriefingImage {
    const src = useBriefingAssetUrl(url);
    const [size, setSize] = React.useState<{ src: string; width: number; height: number } | null>(null);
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
        if (!src || !url) return;
        let live = true;
        Image.getSize(src, (width, height) => { if (live) setSize({ src, width, height }); }, () => { if (live) setFailedUrl(url); });
        return () => { live = false; };
    }, [src, url]);
    if (!url) return { src: null, width: 0, height: 0, state: 'none' };
    if (failedUrl === url) return { src: null, width: 0, height: 0, state: 'failed' };
    if (src && size?.src === src && size.width > 0) return { src, width: size.width, height: size.height, state: 'ready' };
    return { src: null, width: 0, height: 0, state: 'loading' };
}
