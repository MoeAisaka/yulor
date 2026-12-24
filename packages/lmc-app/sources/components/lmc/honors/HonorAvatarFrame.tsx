import * as React from 'react';
import { Image, Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { CustomAvatarFrameId, IllustratedShopFrameId, VectorCustomAvatarFrameId } from '@/sync/apiHonors';
import { ILLUSTRATED_PENDANT_SPECS, illustratedPendantBox } from './honorIllustratedAssets';
import { resolveSvgFactory } from '../christmasSkinArt';
import { CustomImageAvatarFrame, type CosmeticPreviewOverride } from './CustomCosmeticImage';
import { AVATAR_FRAME_PALETTES, avatarFramePalette } from './honorFramePalettes';
import { HONOR_FRAME_SCALE, HONOR_FRAME_VIEWBOX, honorFrameShapes, type FrameInk } from './honorFrameGeometry';

/**
 * Overlay for an honor or shop frame around a round avatar of `outerSize`: vector art for the
 * built-in frames, the uploaded picture for custom ones. It reaches past the avatar without
 * taking layout space.
 */
export const HonorAvatarFrame = React.memo(function HonorAvatarFrame({ previewOverride, ...props }: {
    frameId: CustomAvatarFrameId;
    outerSize: number;
    previewOverride?: CosmeticPreviewOverride;
    testID?: string;
}) {
    if (previewOverride || props.frameId.startsWith('shop:custom_frame_')) return <CustomImageAvatarFrame {...props} previewOverride={previewOverride} />;
    if (props.frameId in ILLUSTRATED_PENDANT_SPECS) return <IllustratedAvatarPendant {...props} frameId={props.frameId as IllustratedShopFrameId} />;
    // A newer server may name a frame this build has no art for.
    if (!(props.frameId in AVATAR_FRAME_PALETTES)) return null;
    return <VectorAvatarFrame {...props} frameId={props.frameId as VectorCustomAvatarFrameId} />;
});

/** A bundled picture worn around the avatar. It is drawn whole, at its own scale, and never cropped. */
function IllustratedAvatarPendant({ frameId, outerSize, testID = 'honor-avatar-frame' }: {
    frameId: IllustratedShopFrameId;
    outerSize: number;
    testID?: string;
}) {
    const [failed, setFailed] = React.useState(false);
    if (failed) return null;
    const box = illustratedPendantBox(frameId, outerSize);
    return (
        <View
            testID={testID}
            pointerEvents="none"
            {...(Platform.OS === 'web' ? { dataSet: { yulorHonorFrame: frameId } } : {})}
            style={{ position: 'absolute', left: box.left, top: box.top, width: box.size, height: box.size, zIndex: 2 }}
        >
            <Image
                source={ILLUSTRATED_PENDANT_SPECS[frameId].source as never}
                resizeMode="contain"
                accessibilityIgnoresInvertColors
                onError={() => setFailed(true)}
                style={{ width: box.size, height: box.size }}
            />
        </View>
    );
}

function VectorAvatarFrame({ frameId, outerSize, testID = 'honor-avatar-frame' }: {
    frameId: VectorCustomAvatarFrameId;
    outerSize: number;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const metalId = `honor-metal-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const h = resolveSvgFactory();
    if (!h) return null;
    const colors = avatarFramePalette(frameId, Boolean(theme.dark));
    const ink = (name: FrameInk) => (name === 'metal' ? `url(#${metalId})` : colors[name]);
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
        h('defs', { key: 'defs' },
            h('linearGradient', { id: metalId, gradientUnits: 'userSpaceOnUse', x1: 2, y1: -2, x2: 34, y2: 38 },
                h('stop', { offset: '0%', stopColor: colors.ringB }),
                h('stop', { offset: '45%', stopColor: colors.ringA }),
                h('stop', { offset: '78%', stopColor: colors.ringB }),
                h('stop', { offset: '100%', stopColor: colors.ringA }),
            ),
        ),
        ...honorFrameShapes(frameId).map((shape, index) => {
            if (shape.kind === 'dot') {
                return h('circle', { key: index, cx: shape.cx, cy: shape.cy, r: shape.r, fill: ink(shape.ink), opacity: shape.opacity });
            }
            if (shape.kind === 'fill') {
                return h('path', { key: index, d: shape.d, fill: ink(shape.ink), opacity: shape.opacity });
            }
            if (shape.kind === 'path') {
                return h('path', {
                    key: index,
                    d: shape.d,
                    fill: shape.fill ? ink(shape.fill) : 'none',
                    stroke: shape.stroke ? ink(shape.stroke) : 'none',
                    strokeWidth: shape.width,
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                    opacity: shape.opacity,
                });
            }
            return h('path', {
                key: index,
                d: shape.d,
                fill: 'none',
                stroke: ink(shape.ink),
                strokeWidth: shape.width,
                strokeLinecap: 'round',
                strokeDasharray: shape.dash,
                opacity: shape.opacity,
            });
        }),
    );
}
