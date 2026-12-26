import * as React from 'react';
import { motionAllowed } from '../../briefings/loungeMotion';
import { useHubPalette } from './hubTheme';
import { TURN_STEPS, artUri, modelArt } from './hubWhiteModels';

const MIDDLE = (TURN_STEPS - 1) / 2;
/** Which angle a pointer asks for. The model faces whoever looks at it. */
export const turnStep = (x: number, width: number): number => Math.round(Math.min(1, Math.max(0, 1 - x / Math.max(1, width))) * (TURN_STEPS - 1));
const FILL = { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' } as const;

/**
 * The model on the stage turns after the pointer, through eleven angles. The strip is fetched when a pointer first
 * comes by. With gentle motion it steps without gliding; with none it stands still.
 */
export const HubTurntable = React.memo(function HubTurntable({ type }: { type: string }) {
    const c = useHubPalette();
    const canvas = React.useRef<HTMLCanvasElement>(null);
    const [turning, setTurning] = React.useState(false);
    const art = modelArt(type);
    const own = React.useRef({ strip: null as ImageBitmap | null, asked: false, at: MIDDLE, goal: MIDDLE, frame: 0, last: 0, gone: false });

    React.useEffect(() => {
        const state = { strip: null as ImageBitmap | null, asked: false, at: MIDDLE, goal: MIDDLE, frame: 0, last: 0, gone: false };
        own.current = state;
        setTurning(false);
        return () => { state.gone = true; cancelAnimationFrame(state.frame); state.strip?.close(); state.strip = null; };
    }, [art]);

    const fetchStrip = async () => {
        const state = own.current;
        const uri = artUri(art.turn);
        if (state.asked || !uri) return;
        state.asked = true;
        try {
            const strip = await createImageBitmap(await (await fetch(uri)).blob());
            if (state.gone) strip.close(); else state.strip = strip;
        } catch { /* The still picture is enough. */ }
    };
    const draw = () => {
        const { strip, at } = own.current;
        const context = canvas.current?.getContext('2d');
        if (!canvas.current || !context || !strip) return;
        const { width } = strip;
        const height = strip.height / TURN_STEPS;
        const index = Math.floor(at);
        // Between two angles one fades into the other, and it always comes to rest on one.
        const mix = Math.min(1, Math.max(0, (at - index) * 2 - 0.5));
        if (canvas.current.width !== width) { canvas.current.width = width; canvas.current.height = height; }
        for (const [step, alpha] of [[index, 1], [index + 1, mix * mix * (3 - 2 * mix)]]) {
            if (!alpha || step >= TURN_STEPS) continue;
            context.globalAlpha = alpha;
            context.drawImage(strip, 0, step * height, width, height, 0, 0, width, height);
        }
    };
    const run = () => {
        const state = own.current;
        if (document.documentElement.dataset.lmcMotion === 'gentle') { state.at = state.goal; draw(); if (state.goal === MIDDLE) setTurning(false); return; }
        if (state.frame) return;
        state.last = performance.now();
        const step = (now: number) => {
            state.at += (state.goal - state.at) * (1 - Math.exp(-Math.max(0, now - state.last) / 90));
            state.last = now;
            if (Math.abs(state.goal - state.at) < 0.02) state.at = state.goal;
            draw();
            if (state.at !== state.goal) { state.frame = requestAnimationFrame(step); return; }
            state.frame = 0;
            if (state.goal === MIDDLE) setTurning(false);
        };
        state.frame = requestAnimationFrame(step);
    };
    const move = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === 'touch' || !motionAllowed()) return;
        const state = own.current;
        if (!state.strip) { void fetchStrip(); return; }
        const box = event.currentTarget.getBoundingClientRect();
        const goal = turnStep(event.clientX - box.left, box.width);
        if (goal === state.goal) return;
        state.goal = goal;
        draw();
        setTurning(true);
        run();
    };
    const leave = () => { if (turning) { own.current.goal = MIDDLE; run(); } };
    return (
        <div data-testid="hub-turntable" data-turning={turning} onPointerMove={move} onPointerLeave={leave} style={{ position: 'absolute', inset: 0 }}>
            <img key={artUri(art.dark)} data-lmc-hub-light="true" src={artUri(art.dark) ?? undefined} alt="" draggable={false} style={{ ...FILL, filter: c.modelFilter, visibility: turning ? 'hidden' : 'visible' }} />
            <canvas ref={canvas} aria-hidden="true" style={{ ...FILL, filter: c.modelFilter, visibility: turning ? 'visible' : 'hidden' }} />
        </div>
    );
});
