import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { VENDOR_URLS } from '@/utils/lmc/vendorVersions';
import { createWorkerClient, type WorkerRpcClient } from '@/utils/lmc/workerClient';
import { t } from '@/text';
import { MutedText, Segmented, ToolButton, Toolbar, ViewerShell, type Backdrop } from './viewerParts';
type Page = { pageCount: number; pageIndex: number; width: number; height: number; rgba: ArrayBuffer };
const ZOOMS = ['50', '100', '150', '200'] as const;
export function TiffPreviewView({ data, name, fill }: { data: ArrayBuffer; name: string; fill: boolean }) {
    const { theme } = useUnistyles(); const client = React.useRef<WorkerRpcClient | null>(null);
    const [page, setPage] = React.useState<Page | null>(null); const [failed, setFailed] = React.useState(false);
    const [zoom, setZoom] = React.useState<(typeof ZOOMS)[number]>('100'); const [backdrop, setBackdrop] = React.useState<Backdrop>('neutral');
    const draw = React.useCallback((value: Page) => {
        const canvas = document.createElement('canvas'); canvas.width = value.width; canvas.height = value.height;
        canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(value.rgba), value.width, value.height), 0, 0);
        return canvas.toDataURL('image/png');
    }, []);
    const url = React.useMemo(() => page ? draw(page) : null, [draw, page]);
    React.useEffect(() => { let active = true; try { const c = client.current = createWorkerClient(new Worker(VENDOR_URLS.tiffWorker)); const bytes = data.slice(0); c.call<Page>({ type: 'open', buffer: bytes }, [bytes]).then(v => active && setPage(v), () => active && setFailed(true)); } catch { setFailed(true); } return () => { active = false; client.current?.dispose(); client.current = null; }; }, [data]);
    const go = (index: number) => client.current?.call<Page>({ type: 'page', pageIndex: index }).then(value => setPage(previous => ({ ...value, pageCount: previous?.pageCount ?? value.pageCount ?? 1 })), () => setFailed(true));
    if (failed) return <MutedText theme={theme}>{t('lmc.filePreview.tiffFailed')}</MutedText>;
    return <ViewerShell fill={fill}><Toolbar theme={theme}>
        <ToolButton theme={theme} label={t('lmc.filePreview.previousPage')} disabled={!page || page.pageIndex === 0} onClick={() => page && go(page.pageIndex - 1)}>‹</ToolButton>
        <span role="status" style={{ color: theme.colors.textSecondary, fontSize: 12 }}>{page ? t('lmc.filePreview.pagePosition', { current: page.pageIndex + 1, total: page.pageCount }) : ''}</span>
        <ToolButton theme={theme} label={t('lmc.filePreview.nextPage')} disabled={!page || page.pageIndex >= page.pageCount - 1} onClick={() => page && go(page.pageIndex + 1)}>›</ToolButton>
        <Segmented theme={theme} label={t('lmc.filePreview.zoom')} value={zoom} onChange={setZoom} options={ZOOMS.map(id => ({ id, label: `${id}%` }))} />
        <Segmented theme={theme} label={t('lmc.filePreview.backdrop')} value={backdrop} onChange={setBackdrop} options={(['light', 'dark', 'neutral'] as Backdrop[]).map(id => ({ id, label: t(`lmc.filePreview.backdrop${id[0].toUpperCase()}${id.slice(1)}` as never) }))} />
    </Toolbar><div role="img" aria-label={name} style={{ flex: fill ? 1 : undefined, minHeight: 0, overflow: 'auto', textAlign: 'center', background: previewPalette.backdrop[backdrop], borderRadius: 8, padding: 12 }}>{url ? <img src={url} alt={name} style={{ width: `${zoom}%`, maxWidth: 'none' }} /> : <MutedText theme={theme}>{t('lmc.filePreview.loadingDocument')}</MutedText>}</div></ViewerShell>;
}
