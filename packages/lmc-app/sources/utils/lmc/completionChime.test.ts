import { describe, it, expect, beforeEach } from 'vitest';
import { CHIME_NOTES, isCompletionChimeSupported, playCompletionChime, resetCompletionChimeForTests } from './completionChime';

function fakeScope() {
    const started: number[] = [];
    const param = () => ({ setValueAtTime() {}, exponentialRampToValueAtTime() {} });
    class FakeContext {
        state = 'running';
        currentTime = 1;
        destination = {};
        resume() { return Promise.resolve(); }
        createOscillator() { return { type: '', frequency: param(), connect() {}, start: (at: number) => started.push(at), stop() {} }; }
        createGain() { return { gain: param(), connect() {} }; }
    }
    return { scope: { AudioContext: FakeContext }, started };
}

describe('completionChime', () => {
    beforeEach(() => resetCompletionChimeForTests());

    it('is a safe no-op without Web Audio', () => {
        expect(isCompletionChimeSupported({})).toBe(false);
        expect(playCompletionChime({ scope: {}, now: 10_000 })).toBe(false);
    });

    it('schedules two notes and throttles bursts', () => {
        const { scope, started } = fakeScope();
        expect(isCompletionChimeSupported(scope)).toBe(true);
        expect(playCompletionChime({ scope, now: 10_000 })).toBe(true);
        expect(started).toHaveLength(CHIME_NOTES.length);
        expect(playCompletionChime({ scope, now: 10_500 })).toBe(false);
        expect(playCompletionChime({ scope, now: 12_000 })).toBe(true);
    });

    it('swallows constructor failures', () => {
        class Broken { constructor() { throw new Error('blocked'); } }
        expect(playCompletionChime({ scope: { webkitAudioContext: Broken }, now: 50_000 })).toBe(false);
    });
});
