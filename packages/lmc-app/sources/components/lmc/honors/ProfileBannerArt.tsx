import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { ShopBannerId } from '@/sync/apiHonors';
import { resolveSvgFactory, type SvgFactory } from '../christmasSkinArt';
import { BANNER_PALETTES, type BannerPalette } from './honorFramePalettes';

const W = 360;
const H = 96;

function art(h: SvgFactory, id: ShopBannerId, c: BannerPalette): Array<React.ReactElement | null> {
    if (id === 'banner:shop_aurora') {
        return [
            h('path', { key: 'a', d: 'M0 62C60 20 120 78 190 40S300 14 360 34V96H0Z', fill: c.shapeA, opacity: 0.35 }),
            h('path', { key: 'b', d: 'M0 80C80 48 150 92 230 58S320 44 360 62V96H0Z', fill: c.shapeB, opacity: 0.32 }),
            h('path', { key: 'c', d: 'M0 50C60 10 120 64 190 28S300 4 360 22', fill: 'none', stroke: c.line, strokeWidth: 1.2, opacity: 0.45 }),
        ];
    }
    if (id === 'banner:shop_cyber_grid') {
        return [
            h('circle', { key: 'sun', cx: 270, cy: 52, r: 28, fill: c.shapeB, opacity: 0.4 }),
            ...[58, 68, 80, 94].map((y) => h('path', { key: `h${y}`, d: `M0 ${y}H360`, stroke: c.shapeA, strokeWidth: 1, opacity: 0.55, fill: 'none' })),
            ...[-4, -3, -2, -1, 0, 1, 2, 3, 4].map((i) => h('path', { key: `v${i}`, d: `M${180 + i * 18} 54L${180 + i * 74} 96`, stroke: c.shapeA, strokeWidth: 1, opacity: 0.45, fill: 'none' })),
            h('path', { key: 'edge', d: 'M0 54H360', stroke: c.line, strokeWidth: 1.2, opacity: 0.6, fill: 'none' }),
        ];
    }
    if (id === 'banner:shop_ink_mountain') {
        return [
            h('circle', { key: 'sun', cx: 292, cy: 26, r: 12, fill: c.shapeB, opacity: 0.28 }),
            h('path', { key: 'far', d: 'M0 74L54 38L86 58L138 22L196 68L240 46L300 76L360 52V96H0Z', fill: c.shapeA, opacity: 0.4 }),
            h('path', { key: 'near', d: 'M0 90L70 62L116 80L176 54L252 86L310 68L360 84V96H0Z', fill: c.shapeB, opacity: 0.45 }),
            h('path', { key: 'mist', d: 'M20 70H150M190 80H330', stroke: c.line, strokeWidth: 1, strokeLinecap: 'round', opacity: 0.3, fill: 'none' }),
        ];
    }
    return [
        h('circle', { key: 'sun', cx: 250, cy: 68, r: 34, fill: c.shapeA, opacity: 0.55 }),
        h('path', { key: 'a', d: 'M0 70C90 56 160 84 250 70S330 62 360 66V96H0Z', fill: c.shapeB, opacity: 0.3 }),
        ...[78, 86].map((y, i) => h('path', { key: `l${i}`, d: `M${200 + i * 14} ${y}H${300 - i * 14}`, stroke: c.line, strokeWidth: 1.4, strokeLinecap: 'round', opacity: 0.45, fill: 'none' })),
    ];
}

/** Header backdrop for the four shop banners. Fills its parent's width at `height`. */
export const ProfileBannerArt = React.memo(function ProfileBannerArt({
    bannerId,
    height = H,
    testID = 'profile-banner',
}: {
    bannerId: ShopBannerId;
    height?: number;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const rawId = React.useId();
    const palette = BANNER_PALETTES[bannerId][theme.dark ? 'dark' : 'light'];
    const h = resolveSvgFactory();
    const gradient = `banner-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    return (
        <View testID={testID} style={{ height, width: '100%', overflow: 'hidden', backgroundColor: palette.from }}>
            {h ? h(
                'svg',
                {
                    viewBox: `0 0 ${W} ${H}`,
                    width: '100%',
                    height: '100%',
                    preserveAspectRatio: 'xMidYMid slice',
                    ...(Platform.OS === 'web' ? { 'aria-hidden': true, focusable: 'false', style: { display: 'block' } } : {}),
                },
                h('defs', { key: 'defs' },
                    h('linearGradient', { id: gradient, x1: '0', y1: '0', x2: '1', y2: '1' },
                        h('stop', { offset: '0%', stopColor: palette.from }),
                        h('stop', { offset: '100%', stopColor: palette.to }),
                    ),
                ),
                h('rect', { key: 'bg', width: W, height: H, fill: `url(#${gradient})` }),
                ...art(h, bannerId, palette),
            ) : null}
        </View>
    );
});
