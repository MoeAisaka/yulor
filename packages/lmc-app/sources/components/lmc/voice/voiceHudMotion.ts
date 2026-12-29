/** Motion of the voice HUD: transform and opacity only, and still when the reader asked for less of it. */
const STYLE_ID = 'lmc-voice-hud';

export type VoiceMotionPart = 'panel' | 'ring' | 'level' | 'bar' | 'dot' | 'thumb';

/** Marks an element for the rules below. `step` staggers siblings. */
export function voiceMotion(part: VoiceMotionPart, step?: number): object {
    return { dataSet: { lmcVoice: part, ...(step === undefined ? {} : { step: String(step) }) } };
}

const stagger = (part: VoiceMotionPart, delays: readonly number[]) => delays
    .map((delay, step) => `[data-lmc-voice="${part}"][data-step="${step}"] { animation-delay: ${delay}ms; }`)
    .join('\n');

const CSS = `
@keyframes lmc-voice-enter { from { opacity: 0; transform: translate3d(0, 8px, 0) scale(.98); } to { opacity: 1; transform: none; } }
@keyframes lmc-voice-ring { 0% { opacity: .9; transform: scale(1); } 80%, 100% { opacity: 0; transform: scale(1.4); } }
@keyframes lmc-voice-bar { 0%, 100% { transform: scaleY(.5); } 50% { transform: scaleY(1); } }
@keyframes lmc-voice-dot { 0%, 100% { opacity: .3; transform: scale(.85); } 40% { opacity: 1; transform: scale(1); } }
[data-lmc-voice="panel"] { animation: lmc-voice-enter 200ms cubic-bezier(.16, 1, .3, 1); }
[data-lmc-voice="ring"] { animation: lmc-voice-ring 2200ms cubic-bezier(.2, .8, .2, 1) infinite; }
[data-lmc-voice="level"] { transition: transform 110ms ease-out; }
[data-lmc-voice="bar"] { animation: lmc-voice-bar 1100ms ease-in-out infinite; }
[data-lmc-voice="dot"] { animation: lmc-voice-dot 1200ms ease-in-out infinite; }
[data-lmc-voice="thumb"] { transition: transform 200ms cubic-bezier(.16, 1, .3, 1); }
${stagger('bar', [-120, -640, -320, -860, -480])}
${stagger('dot', [0, 160, 320])}
html[data-lmc-motion="gentle"] [data-lmc-voice="panel"],
html[data-lmc-motion="gentle"] [data-lmc-voice="ring"] { animation: none; }
html[data-lmc-motion="off"] [data-lmc-voice] { animation: none; transition: none; }
@media (prefers-reduced-motion: reduce) { [data-lmc-voice] { animation: none !important; transition: none !important; } }
`;

export function installVoiceHudStyle(): void {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
}
