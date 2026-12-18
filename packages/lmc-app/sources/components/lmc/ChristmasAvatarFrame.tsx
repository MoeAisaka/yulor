import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { christmasSkinColors } from '@/utils/lmc/seasonalSkin';
import { CHRISTMAS_WREATH_VIEWBOX, renderHollyWreath, resolveSvgFactory } from './christmasSkinArt';

/**
 * Christmas auto-skin frame for a circular user avatar (Style A: classic holly wreath).
 *
 * Overlays the avatar's outer box (`outerSize`, 36px in the sidebar account row) with a
 * 1.5× canvas, so the foliage reaches past the circle without changing layout. The pine
 * leaves and the twin-berry holly cluster sit on the lower-left arc and leave the
 * bottom-right corner free for the companion update dot. The satin gold ring hugs the
 * Plus/Pro gradient ring (`ringed`) or tightens onto the bare Basic avatar.
 */
export const ChristmasAvatarFrame = React.memo(function ChristmasAvatarFrame({
    outerSize,
    ringed,
    testID = 'christmas-avatar-frame',
}: {
    outerSize: number;
    ringed: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const rawId = React.useId();
    const h = resolveSvgFactory();
    if (!h) return null;
    const idPrefix = `xmas-av-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const colors = christmasSkinColors(Boolean((theme as { dark?: boolean } | undefined)?.dark));
    const canvas = outerSize * 1.5;
    const offset = -outerSize / 4;
    return h(
        'svg',
        {
            viewBox: CHRISTMAS_WREATH_VIEWBOX,
            width: canvas,
            height: canvas,
            'data-yulor-seasonal-skin': 'christmas',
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
        renderHollyWreath(h, colors, idPrefix, ringed),
    );
});
