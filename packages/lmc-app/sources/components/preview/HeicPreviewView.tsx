import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { VENDOR_URLS } from '@/utils/lmc/vendorVersions';
import { createWorkerClient, type WorkerRpcClient } from '@/utils/lmc/workerClient';
import { t } from '@/text';
import { MutedText, Segmented, Toolbar, ViewerShell, type Backdrop } from './viewerParts';

type Decoded = { width: number; height: number; rgba: ArrayBuffer };

function backdropLabel(id: Backdrop): string {
    return t(`lmc.filePreview.backdrop${id[0].toUpperCase()}${id.slice(1)}` as never);
}

/**
 * Parent (`FileViewPanel` / `SavedFileDetails`) owns `blobUrl` and revokes it via
 * `revokeFilePreviewUrls`, so this view never revokes `blobUrl` on unmount.
 */
export function HeicPreviewView({ data, blobUrl, name, fill }: { data: ArrayBuffer; blobUrl: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const [native, setNative] = React.useState(true);
    const [decoded, setDecoded] = React.useState<Decoded | null>(null);
    const [unsupported, setUnsupported] = React.useState(false);
    const [zoom, setZoom] = React.useState('100');
    const [backdrop, setBackdrop] = React.useState<Backdrop>('neutral');

    React.useEffect(() => {
        if (native) return;
        let active = true;
        let client: WorkerRpcClient | null = null;
        (async () => {
            try {
                const head = await fetch(VENDOR_URLS.libheifWorker, { method: 'HEAD' });
                if (!head.ok) throw new Error('decoder unavailable');
                client = createWorkerClient(new Worker(VENDOR_URLS.libheifWorker));
                const bytes = data.slice(0);
                const value = await client.call<Decoded>({ buffer: bytes }, [bytes]);
                if (active) setDecoded(value);
            } catch {
                if (active) setUnsupported(true);
            }
        })();
        return () => { active = false; client?.dispose(); };
    }, [data, native]);

    const url = React.useMemo(() => {
        if (!decoded) return null;
        const canvas = document.createElement('canvas');
        canvas.width = decoded.width;
        canvas.height = decoded.height;
        canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(decoded.rgba), decoded.width, decoded.height), 0, 0);
        return canvas.toDataURL('image/png');
    }, [decoded]);

    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <Segmented theme={theme} label={t('lmc.filePreview.zoom')} value={zoom} onChange={setZoom} options={['50', '100', '150', '200'].map(id => ({ id, label: `${id}%` }))} />
            <Segmented theme={theme} label={t('lmc.filePreview.backdrop')} value={backdrop} onChange={setBackdrop} options={(['light', 'dark', 'neutral'] as Backdrop[]).map(id => ({ id, label: backdropLabel(id) }))} />
        </Toolbar>
        <div role="img" aria-label={name} style={{ flex: fill ? 1 : undefined, minHeight: 0, overflow: 'auto', textAlign: 'center', background: previewPalette.backdrop[backdrop], borderRadius: 8, padding: 12 }}>
            {native
                ? <img src={blobUrl} alt={name} onError={() => setNative(false)} style={{ width: `${zoom}%`, maxWidth: 'none' }} />
                : url
                    ? <img src={url} alt={name} style={{ width: `${zoom}%`, maxWidth: 'none' }} />
                    : unsupported
                        ? <MutedText theme={theme}>{t('lmc.filePreview.heicUnsupported')}</MutedText>
                        : <MutedText theme={theme}>{t('lmc.filePreview.loadingDocument')}</MutedText>}
        </div>
    </ViewerShell>;
}
