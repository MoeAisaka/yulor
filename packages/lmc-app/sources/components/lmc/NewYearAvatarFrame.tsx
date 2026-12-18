import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { newYearSkinColors } from '@/utils/lmc/seasonalSkin';
import { resolveSvgFactory } from './christmasSkinArt';
import { NEW_YEAR_LAUREL_VIEWBOX, renderLaurelFrame } from './newYearSkinArt';

/**
 * New Year's Day auto-skin frame for a circular user avatar (Style A: champagne-gold laurel).
 *
 * Overlays the avatar's outer box (`outerSize`, 36px in the sidebar account row) with a
 * 1.5× canvas, so the laurel reaches past the circle without changing layout. The branch
 * grows along the lower-left arc and the gold + ruby starburst charm sits upper-left, which
 * leaves the bottom-right corner free for the companion update dot. The satin gold ring hugs
 * the Plus/Pro gradient ring (`ringed`, r=19.25) or tightens onto the bare Basic avatar (r=16.5).
 */
export const NewYearAvatarFrame = React.memo(function NewYearAvatarFrame({
    outerSize,
    ringed,
    testID = 'newyear-avatar-frame',
}: {
    outerSize: number;
    ringed: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const rawId = React.useId();
    const h = resolveSvgFactory();
    if (!h) return null;
    const idPrefix = `ny-av-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const colors = newYearSkinColors(Boolean((theme as { dark?: boolean } | undefined)?.dark));
    const canvas = outerSize * 1.5;
    const offset = -outerSize / 4;
    return h(
        'svg',
        {
            viewBox: NEW_YEAR_LAUREL_VIEWBOX,
            width: canvas,
            height: canvas,
            'data-yulor-seasonal-skin': 'newyear',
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
        renderLaurelFrame(h, colors, idPrefix, ringed),
    );
});
