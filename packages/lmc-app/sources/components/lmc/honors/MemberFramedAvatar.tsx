import * as React from 'react';
import { View } from 'react-native';
import { MemberAvatar } from '@/components/usage/leaderboard/MemberAvatar';
import type { AvatarFrameGates } from './AvatarFrameOverlay';
import { CustomImageAvatarFrame, type CosmeticPreviewOverride } from './CustomCosmeticImage';

/**
 * One member avatar for every public surface: `off`, `auto` (calendar holiday),
 * `seasonal:*`, `honor:*`, `shop:frame_*` and uploaded `shop:custom_frame_*`, over the tier ring or a monogram.
 */
export const MemberFramedAvatar = React.memo(function MemberFramedAvatar({
    name,
    avatarUrl,
    level = 1,
    size = 24,
    frameId,
    testID,
    previewOverride,
    ...gates
}: {
    name: string;
    avatarUrl?: string | null;
    level?: number;
    size?: number;
    frameId?: string | null;
    testID?: string;
    /** Unsaved artwork from the admin studio, drawn instead of `frameId`. */
    previewOverride?: CosmeticPreviewOverride;
} & AvatarFrameGates) {
    if (previewOverride) {
        return (
            <View style={{ width: size, height: size, flexShrink: 0, overflow: 'visible' }}>
                <MemberAvatar name={name} avatarUrl={avatarUrl} level={level} size={size} testID={testID} />
                <CustomImageAvatarFrame frameId="" outerSize={size} previewOverride={previewOverride} testID={testID ? `${testID}-frame` : undefined} />
            </View>
        );
    }
    return <MemberAvatar name={name} avatarUrl={avatarUrl} level={level} size={size} frameId={frameId} testID={testID} {...gates} />;
});
