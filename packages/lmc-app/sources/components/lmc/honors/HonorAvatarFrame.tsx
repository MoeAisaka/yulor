import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { CustomAvatarFrameId } from '@/sync/apiHonors';
import { resolveSvgFactory } from '../christmasSkinArt';
import { avatarFramePalette } from './honorFramePalettes';
import { HONOR_FRAME_SCALE, HONOR_FRAME_VIEWBOX, honorFrameShapes } from './honorFrameGeometry';

/**
 * Vector overlay for an honor or shop frame around a round avatar of `outerSize`.
 * It reaches past the avatar without taking layout space.
 */
export const HonorAvatarFrame = React.memo(function HonorAvatarFrame({
    frameId,
    outerSize,
    testID = 'honor-avatar-frame',
}: {
    frameId: CustomAvatarFrameId;
    outerSize: number;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const h = resolveSvgFactory();
    if (!h) return null;
    const colors = avatarFramePalette(frameId, Boolean(theme.dark));
    const canvas = outerSize * HONOR_FRAME_SCALE;
    const offset = (outerSize - canvas) / 2;
    const position = { position: 'absolute' as const, left: offset, top: offset };
    return h(
        'svg',
        {
            viewBox: HONOR_FRAME_VIEWBOX,
            width: canvas,
            height: canvas,
            'data-yulor-honor-frame': frameId,
            ...(Platform.OS === 'web'
                ? {
                    'data-testid': testID,
                    'aria-hidden': true,
                    focusable: 'false',
                    style: { ...position, overflow: 'visible', pointerEvents: 'none', display: 'block' },
                }
                : { testID, pointerEvents: 'none', style: position }),
        },
        ...honorFrameShapes(frameId).map((shape, index) => {
            if (shape.kind === 'dot') {
                return h('circle', { key: index, cx: shape.cx, cy: shape.cy, r: shape.r, fill: colors[shape.ink], opacity: shape.opacity });
            }
            if (shape.kind === 'fill') {
                return h('path', { key: index, d: shape.d, fill: colors[shape.ink], opacity: shape.opacity });
            }
            return h('path', {
                key: index,
                d: shape.d,
                fill: 'none',
                stroke: colors[shape.ink],
                strokeWidth: shape.width,
                strokeLinecap: 'round',
                strokeDasharray: shape.dash,
                opacity: shape.opacity,
            });
        }),
    );
});
