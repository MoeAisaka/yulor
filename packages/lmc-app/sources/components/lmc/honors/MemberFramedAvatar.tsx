import * as React from 'react';
import { MemberAvatar } from '@/components/usage/leaderboard/MemberAvatar';
import type { AvatarFrameGates } from './AvatarFrameOverlay';

/**
 * One member avatar for every public surface: `off`, `auto` (calendar holiday),
 * `seasonal:*`, `honor:*` and `shop:frame_*`, over the tier ring or a monogram.
 */
export const MemberFramedAvatar = React.memo(function MemberFramedAvatar({
    name,
    avatarUrl,
    level = 1,
    size = 24,
    frameId,
    testID,
    ...gates
}: {
    name: string;
    avatarUrl?: string | null;
    level?: number;
    size?: number;
    frameId?: string | null;
    testID?: string;
} & AvatarFrameGates) {
    return <MemberAvatar name={name} avatarUrl={avatarUrl} level={level} size={size} frameId={frameId} testID={testID} {...gates} />;
});
