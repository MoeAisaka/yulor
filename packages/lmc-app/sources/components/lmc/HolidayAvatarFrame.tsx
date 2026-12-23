import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { holidaySkinColors, type ExtendedHolidaySkin } from '@/utils/lmc/seasonalSkin';
import { resolveSvgFactory } from './christmasSkinArt';
import { HOLIDAY_FRAME_VIEWBOX, renderHolidayFrame } from './holidaySkinArt';

/**
 * Holiday frame for a circular user avatar, for the 10 skins drawn in `holidaySkinArt.tsx`.
 *
 * Overlays the avatar's outer box (`outerSize`, 36px in the sidebar account row) with a 1.5×
 * canvas, so ornaments reach past the circle without changing layout. They follow the left arc
 * and leave the bottom-right corner free for the companion update dot. The satin ring hugs the
 * Plus/Pro gradient ring (`ringed`, r=19.25) or tightens onto the bare Basic avatar (r=16.5).
 */
export const HolidayAvatarFrame = React.memo(function HolidayAvatarFrame({
    skin,
    outerSize,
    ringed,
    testID = 'holiday-avatar-frame',
}: {
    skin: ExtendedHolidaySkin;
    outerSize: number;
    ringed: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const rawId = React.useId();
    const h = resolveSvgFactory();
    if (!h) return null;
    const idPrefix = `hol-av-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const colors = holidaySkinColors(skin, Boolean((theme as { dark?: boolean } | undefined)?.dark));
    const canvas = outerSize * 1.5;
    const offset = -outerSize / 4;
    return h(
        'svg',
        {
            viewBox: HOLIDAY_FRAME_VIEWBOX,
            width: canvas,
            height: canvas,
            'data-yulor-seasonal-skin': skin,
            ...(Platform.OS === 'web'
                ? {
                    'data-testid': testID,
                    'aria-hidden': true,
                    focusable: 'false',
                    style: {
                        position: 'absolute',
                        left: offset,
                        top: offset,
                        overflow: 'visible',
                        pointerEvents: 'none',
                        display: 'block',
                    },
                }
                : {
                    testID,
                    pointerEvents: 'none',
                    style: { position: 'absolute', left: offset, top: offset },
                }),
        },
        renderHolidayFrame(h, skin, colors, idPrefix, ringed),
    );
});
