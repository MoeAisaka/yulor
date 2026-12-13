/**
 * Subtle two-note completion chime built with the Web Audio API. Every failure
 * path (no Web Audio, autoplay policy, closed context) is a silent no-op.
 */

type AudioContextCtor = new () => AudioContext;

let context: AudioContext | null = null;
let lastPlayedAt = 0;

/** Two soft sine notes (E5 then A5); short and quiet so it never startles. */
export const CHIME_NOTES = [
    { frequency: 659.25, start: 0, duration: 0.16 },
    { frequency: 880, start: 0.12, duration: 0.24 },
] as const;
export const CHIME_PEAK_GAIN = 0.06;
const MIN_INTERVAL_MS = 1500;

function resolveCtor(scope: unknown): AudioContextCtor | null {
    const g = scope as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor } | undefined;
    return g?.AudioContext ?? g?.webkitAudioContext ?? null;
}

export function isCompletionChimeSupported(scope: unknown = globalThis): boolean {
    return resolveCtor(scope) !== null;
}

/**
 * Plays the chime. Returns true when notes were scheduled. Repeated calls
 * within 1.5s are ignored so a burst of completions makes a single sound.
 */
export function playCompletionChime(options: { scope?: unknown; now?: number } = {}): boolean {
    const now = options.now ?? Date.now();
    if (now - lastPlayedAt < MIN_INTERVAL_MS) return false;
    const Ctor = resolveCtor(options.scope ?? globalThis);
    if (!Ctor) return false;
    try {
        if (!context || context.state === 'closed') context = new Ctor();
        const ctx = context;
        if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
        const base = ctx.currentTime + 0.01;
        for (const note of CHIME_NOTES) {
            const oscillator = ctx.createOscillator();
            const gain = ctx.createGain();
            oscillator.type = 'sine';
            oscillator.frequency.setValueAtTime(note.frequency, base + note.start);
            gain.gain.setValueAtTime(0.0001, base + note.start);
            gain.gain.exponentialRampToValueAtTime(CHIME_PEAK_GAIN, base + note.start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, base + note.start + note.duration);
            oscillator.connect(gain);
            gain.connect(ctx.destination);
            oscillator.start(base + note.start);
            oscillator.stop(base + note.start + note.duration + 0.02);
        }
        lastPlayedAt = now;
        return true;
    } catch {
        return false;
    }
}

/** Test hook: forget the shared context and throttle window. */
export function resetCompletionChimeForTests() {
    context = null;
    lastPlayedAt = 0;
}
