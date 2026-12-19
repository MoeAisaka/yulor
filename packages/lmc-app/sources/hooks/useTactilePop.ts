import * as React from 'react';

/**
 * One-shot press ceremony for a positive action (upvote, cheer). Each `pop()`
 * flips between two identical keyframes, `a` and `b`, so the CSS animation
 * replays every time without a timer or a remount. Null until the first pop.
 */
export function useTactilePop() {
    const [beat, setBeat] = React.useState<'a' | 'b' | null>(null);
    const pop = React.useCallback(() => setBeat((prev) => (prev === 'a' ? 'b' : 'a')), []);
    return [beat, pop] as const;
}
