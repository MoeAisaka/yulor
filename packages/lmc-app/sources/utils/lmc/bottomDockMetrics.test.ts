import { describe, expect, it } from 'vitest';
import { computeVisibleBottomDockHeight } from './bottomDockMetrics';

describe('computeVisibleBottomDockHeight', () => {
    const base = {
        composerHeight: 120,
        composerTopStatusHeight: 0,
        composerTopPadding: 8,
        composerContextChipsHeight: 0,
        pinnedOverlaysHeight: 0,
        fadedOverlaysHeight: 0,
        showBottomDockDetails: false,
    };

    it('excludes invisible faded overlays when mobile transcript is scrolled up', () => {
        expect(computeVisibleBottomDockHeight({
            ...base,
            fadedOverlaysHeight: 224,
            showBottomDockDetails: false,
        })).toBe(112);
    });

    it('also skips faded AgentInputContextChips when scrolled up with no visible overlays', () => {
        expect(computeVisibleBottomDockHeight({
            ...base,
            composerHeight: 168,
            composerContextChipsHeight: 48,
            fadedOverlaysHeight: 200,
            showBottomDockDetails: false,
        })).toBe(112);
    });

    it('lifts cleanly to the top of visible pinned overlays even when faded details are hidden', () => {
        expect(computeVisibleBottomDockHeight({
            ...base,
            fadedOverlaysHeight: 220,
            pinnedOverlaysHeight: 136,
            showBottomDockDetails: false,
        })).toBe(256);
    });

    it('includes faded overlays when visible (desktop/tablet or at bottom)', () => {
        expect(computeVisibleBottomDockHeight({
            ...base,
            fadedOverlaysHeight: 220,
            showBottomDockDetails: true,
        })).toBe(340);
    });

    it('stacks both pinned and faded overlays when both are visible', () => {
        expect(computeVisibleBottomDockHeight({
            ...base,
            pinnedOverlaysHeight: 84,
            fadedOverlaysHeight: 140,
            showBottomDockDetails: true,
        })).toBe(344);
    });

    it('clears always-visible composer status rows (MCP sync / voice dictation) without subtracting top padding', () => {
        expect(computeVisibleBottomDockHeight({
            ...base,
            composerHeight: 156,
            composerTopStatusHeight: 36,
            composerContextChipsHeight: 40,
            showBottomDockDetails: false,
        })).toBe(156);
    });

    it('keeps visible context chips covered on desktop when no overlays sit above composer', () => {
        expect(computeVisibleBottomDockHeight({
            ...base,
            composerHeight: 168,
            composerContextChipsHeight: 48,
            showBottomDockDetails: true,
        })).toBe(160);
    });

    it('returns 0 before initial composer measurement when no overlays are visible', () => {
        expect(computeVisibleBottomDockHeight({
            ...base,
            composerHeight: 0,
            fadedOverlaysHeight: 180,
            showBottomDockDetails: false,
        })).toBe(0);
    });
});
