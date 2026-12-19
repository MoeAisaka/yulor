import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { readPsdPrefixSummary } from '@/utils/lmc/psdHeaderPreview';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { VENDOR_URLS } from '@/utils/lmc/vendorVersions';
import { createWorkerClient, type WorkerRpcClient } from '@/utils/lmc/workerClient';
import { t } from '@/text';
import { MutedText, Segmented, ToolButton, Toolbar, ViewerShell, type Backdrop } from './viewerParts';

type Layer = { name?: string; hidden?: boolean; opacity?: number; blendMode?: string; width?: number; height?: number };
type Result = { mode: 'composite' | 'thumbnail' | 'metadata-only'; width?: number; height?: number; rgba?: ArrayBuffer; thumbnailJpeg?: ArrayBuffer; layers?: Layer[]; header?: { width: number; height: number }; reason?: string };
const ZOOMS = ['50', '100', '150', '200'] as const;

function imageUrl(bytes: ArrayBuffer | undefined, type: string) { return bytes ? URL.createObjectURL(new Blob([bytes], { type })) : null; }

export function PsdPreviewView({ data, name, fill, thumbnailOnly = false }: { data: ArrayBuffer; name: string; fill: boolean; thumbnailOnly?: boolean }) {
    const { theme } = useUnistyles();
    const [result, setResult] = React.useState<Result | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [tree, setTree] = React.useState(false);
    const [zoom, setZoom] = React.useState<(typeof ZOOMS)[number]>('100');
    const [backdrop, setBackdrop] = React.useState<Backdrop>('neutral');
    const url = React.useMemo(() => {
        if (!result) return null;
        if (result.rgba && result.width && result.height) {
            const canvas = document.createElement('canvas');
            canvas.width = result.width; canvas.height = result.height;
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;
            ctx.putImageData(new ImageData(new Uint8ClampedArray(result.rgba), result.width, result.height), 0, 0);
            return canvas.toDataURL('image/png');
        }
        return imageUrl(result.thumbnailJpeg, 'image/jpeg');
    }, [result]);
    React.useEffect(() => () => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); }, [url]);
    React.useEffect(() => {
        let active = true;
        let client: WorkerRpcClient | null = null;
        const prefix = readPsdPrefixSummary(new Uint8Array(data));
        const fallback = () => {
            if (!active) return;
            setResult(prefix ? { mode: prefix.thumbnailJpeg ? 'thumbnail' : 'metadata-only', header: prefix.header, thumbnailJpeg: prefix.thumbnailJpeg ? new Uint8Array(prefix.thumbnailJpeg).slice().buffer : undefined, width: prefix.thumbnailWidth, height: prefix.thumbnailHeight, layers: [] } : null);
            setFailed(!prefix);
        };
        try {
            client = createWorkerClient(new Worker(VENDOR_URLS.psdWorker));
            const bytes = data.slice(0);
            client.call<Result>({ thumbnailOnly, buffer: bytes }, [bytes], thumbnailOnly ? 5_000 : 20_000).then(value => { if (active) setResult(value); }, fallback);
        } catch { fallback(); }
        return () => { active = false; client?.dispose(); };
    }, [data, thumbnailOnly]);
    if (failed) return <MutedText theme={theme}>{t('lmc.filePreview.psdFailed')}</MutedText>;
    const dimensions = result?.width && result?.height ? `${result.width} × ${result.height}` : result?.header ? `${result.header.width} × ${result.header.height}` : '';
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <Segmented theme={theme} label={t('lmc.filePreview.zoom')} value={zoom} onChange={setZoom} options={ZOOMS.map(id => ({ id, label: `${id}%` }))} />
            <Segmented theme={theme} label={t('lmc.filePreview.backdrop')} value={backdrop} onChange={setBackdrop} options={(['light', 'dark', 'neutral'] as Backdrop[]).map(id => ({ id, label: t(`lmc.filePreview.backdrop${id[0].toUpperCase()}${id.slice(1)}` as never) }))} />
            <ToolButton theme={theme} label={t('lmc.filePreview.layers')} expanded={tree} onClick={() => setTree(value => !value)} />
            {dimensions && <span role="status" style={{ color: theme.colors.textSecondary, fontSize: 12 }}>{dimensions}</span>}
        </Toolbar>
        <div role="img" aria-label={name} style={{ flex: fill ? 1 : undefined, minHeight: 0, overflow: 'auto', textAlign: 'center', background: previewPalette.backdrop[backdrop], borderRadius: 8, padding: 12 }}>
            {url
                ? <img src={url} alt={name} style={{ width: `${zoom}%`, maxWidth: 'none', height: 'auto', display: 'inline-block' }} />
                : result
                    ? <MutedText theme={theme}>{t('lmc.filePreview.psdFailed')}{dimensions ? ` (${dimensions})` : ''}</MutedText>
                    : <MutedText theme={theme}>{t('lmc.filePreview.loadingDocument')}</MutedText>}
        </div>
        {tree && <section aria-label={t('lmc.filePreview.layers')} style={{ maxHeight: 240, overflow: 'auto', paddingTop: 8 }}>
            {(result?.layers ?? []).map((layer, index) => <div key={index} style={{ padding: '5px 0', borderBottom: `1px solid ${theme.colors.divider}`, color: theme.colors.text, fontSize: 13, overflowWrap: 'anywhere' }}>
                {layer.name || t('lmc.filePreview.untitledLayer')} · {layer.hidden ? t('lmc.filePreview.hidden') : t('lmc.filePreview.visible')} · {layer.opacity ?? 100}% · {layer.blendMode || t('lmc.filePreview.normal')} {layer.width && layer.height ? `· ${layer.width} × ${layer.height}` : ''}
            </div>)}
        </section>}
    </ViewerShell>;
}
