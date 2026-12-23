import * as React from 'react';
import { isCustomAvatarFrameId, parseSeasonalFrameId } from '@/sync/apiHonors';
import { isSeasonalSkin, resolveCalendarSeasonalSkin, type SeasonalSkin } from '@/utils/lmc/seasonalSkin';
import { ChristmasAvatarFrame } from '../ChristmasAvatarFrame';
import { NewYearAvatarFrame } from '../NewYearAvatarFrame';
import { HolidayAvatarFrame } from '../HolidayAvatarFrame';
import { isExtendedHolidaySkin } from '../holidaySkinArt';
import type { CosmeticPreviewOverride } from './CustomCosmeticImage';
import { HonorAvatarFrame } from './HonorAvatarFrame';

export interface AvatarFrameGates {
    honorsEnabled?: boolean;
    holidayFramesEnabled?: boolean;
}

/** The holiday look a public frame id asks for today, or null when it asks for none. */
export function seasonalSkinForFrame(frameId: string | null | undefined, now: Date = new Date()): SeasonalSkin | null {
    if (frameId === 'auto') return resolveCalendarSeasonalSkin(now);
    const seasonal = parseSeasonalFrameId(frameId);
    return seasonal && isSeasonalSkin(seasonal) ? seasonal : null;
}

export function hasAvatarFrame(frameId: string | null | undefined, gates: AvatarFrameGates = {}): boolean {
    if (isCustomAvatarFrameId(frameId)) return gates.honorsEnabled !== false;
    return gates.holidayFramesEnabled !== false && seasonalSkinForFrame(frameId) !== null;
}

/** Whatever frame `frameId` names, drawn over a round avatar box of `outerSize`. */
export function AvatarFrameOverlay({ frameId, outerSize, testID = 'avatar-frame', previewOverride, ...gates }: {
    frameId: string | null | undefined;
    outerSize: number;
    testID?: string;
    /** Unsaved artwork from the admin studio. */
    previewOverride?: CosmeticPreviewOverride;
} & AvatarFrameGates) {
    if (!hasAvatarFrame(frameId, gates)) return null;
    if (isCustomAvatarFrameId(frameId)) {
        return <HonorAvatarFrame frameId={frameId} outerSize={outerSize} testID={testID} previewOverride={previewOverride} />;
    }
    const skin = seasonalSkinForFrame(frameId);
    if (skin === 'christmas') return <ChristmasAvatarFrame outerSize={outerSize} ringed={false} testID={testID} />;
    if (skin === 'newyear') return <NewYearAvatarFrame outerSize={outerSize} ringed={false} testID={testID} />;
    return isExtendedHolidaySkin(skin) ? <HolidayAvatarFrame skin={skin} outerSize={outerSize} ringed={false} testID={testID} /> : null;
}
