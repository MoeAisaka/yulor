import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { MutedText, Segmented, ToolButton, Toolbar, ViewerShell, type Backdrop } from './viewerParts';

import { VENDOR_URLS } from '@/utils/lmc/vendorVersions';

const PLAYER_URL = VENDOR_URLS.dotlottieWasm;
const SPEEDS = ['0.5', '1', '1.5', '2'] as const;

interface Player { play(): void; pause(): void; setLoop(loop: boolean): void; setSpeed(speed: number): void; addEventListener(type: string, listener: () => void): void }
type PlayerComponent = React.ComponentType<{ data: ArrayBuffer; autoplay: boolean; loop: boolean; speed: number; dotLottieRefCallback: (player: Player | null) => void; style: React.CSSProperties }>;

let loading: Promise<PlayerComponent> | null = null;

/**
 * The player library would fall back to a public CDN when its WebAssembly file
 * is missing, so the self-hosted copy is checked first and is the only source.
 */
export function loadLottiePlayer(): Promise<PlayerComponent> {
    loading ??= (async () => {
        const response = await fetch(PLAYER_URL);
        const head = response.ok ? new Uint8Array(await response.arrayBuffer()).subarray(0, 4) : null;
        if (!head || String.fromCharCode(...head) !== '\0asm') throw new Error('Lottie player unavailable');
        const library = await import('@lottiefiles/dotlottie-react');
        library.setWasmUrl(new URL(PLAYER_URL, window.location.href).href);
        return library.DotLottieReact as unknown as PlayerComponent;
    })().catch(error => { loading = null; throw error; });
    return loading;
}

export function LottiePreviewView({ data, name, fill }: { data: ArrayBuffer; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const [Animation, setAnimation] = React.useState<PlayerComponent | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [player, setPlayer] = React.useState<Player | null>(null);
    const [playing, setPlaying] = React.useState(true);
    const [loop, setLoop] = React.useState(true);
    const [speed, setSpeed] = React.useState<(typeof SPEEDS)[number]>('1');
    const [backdrop, setBackdrop] = React.useState<Backdrop>('neutral');

    React.useEffect(() => {
        let active = true;
        loadLottiePlayer().then(component => { if (active) setAnimation(() => component); }, () => { if (active) setFailed(true); });
        return () => { active = false; };
    }, []);
    React.useEffect(() => {
        if (!player) return;
        player.addEventListener('loadError', () => setFailed(true));
        player.addEventListener('play', () => setPlaying(true));
        player.addEventListener('pause', () => setPlaying(false));
        player.addEventListener('complete', () => setPlaying(false));
    }, [player]);

    if (failed) return <MutedText theme={theme}>{t('lmc.filePreview.lottieFailed')}</MutedText>;
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <ToolButton theme={theme} label={t(playing ? 'lmc.filePreview.pause' : 'lmc.filePreview.play')} disabled={!player} onClick={() => (playing ? player?.pause() : player?.play())} />
            <ToolButton theme={theme} label={t('lmc.filePreview.loop')} pressed={loop} onClick={() => setLoop(value => !value)} />
            <Segmented theme={theme} label={t('lmc.filePreview.speed')} value={speed} onChange={setSpeed} options={SPEEDS.map(id => ({ id, label: `${id}x` }))} />
            <Segmented theme={theme} label={copy.backdropNeutral} value={backdrop} onChange={setBackdrop} options={[{ id: 'light', label: copy.backdropLight }, { id: 'dark', label: copy.backdropDark }, { id: 'neutral', label: copy.backdropNeutral }]} />
        </Toolbar>
        <div role="img" aria-label={name} style={{ flex: fill ? 1 : undefined, height: fill ? undefined : 'min(60vh, 480px)', minHeight: 0, borderRadius: 8, background: previewPalette.backdrop[backdrop], display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {Animation ? <Animation data={data} autoplay loop={loop} speed={Number(speed)} dotLottieRefCallback={setPlayer} style={{ width: '100%', height: '100%' }} />
                : <MutedText theme={theme}>{t('lmc.filePreview.loadingDocument')}</MutedText>}
        </div>
    </ViewerShell>;
}
