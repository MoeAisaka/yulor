import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { loadViewer3d } from '@/utils/lmc/viewer3dLoader';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { t } from '@/text';
import { MutedText, Segmented, ToolButton, Toolbar, ViewerShell, type Backdrop } from './viewerParts';
import { CodeTextPreview } from './CodeTextPreview';

/**
 * Only self-contained references are allowed; external HTTP/HTTPS/LAN/relative
 * URLs embedded inside untrusted models are blocked so a 3D asset can never
 * trigger client-side network or intranet probing. Self-contained `.gltf`
 * geometry buffers (`data:application/octet-stream` / `data:application/gltf-buffer`)
 * make zero network requests and are allowed.
 */
export function isAllowedModelUrl(value: string): boolean {
    return value.startsWith('blob:')
        || /^data:(?:image\/(?:png|jpeg|webp)|application\/(?:octet-stream|gltf-buffer));base64,/i.test(value);
}

type Format = 'glb' | 'gltf' | 'stl' | 'obj';
type Stats = { vertices: number; triangles: number; meshes: number; bounds: string };

const SCENE_BG: Record<Backdrop, number> = {
    light: 0xf8fafc,
    dark: 0x111827,
    neutral: 0xe5e7eb,
};

function backdropLabel(id: Backdrop): string {
    return t(`lmc.filePreview.backdrop${id[0].toUpperCase()}${id.slice(1)}` as never);
}

export function Model3dPreviewView({ data, format, name, fill }: { data: ArrayBuffer; format: Format; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const mount = React.useRef<HTMLDivElement | null>(null);
    const reset = React.useRef<(() => void) | null>(null);
    const sceneRef = React.useRef<any>(null);
    const threeRef = React.useRef<any>(null);
    const textCapable = format === 'gltf' || format === 'obj';
    const [tab, setTab] = React.useState<'3d' | 'source'>('3d');
    const [stats, setStats] = React.useState<Stats | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [mode, setMode] = React.useState<'standard' | 'wireframe' | 'normal'>('standard');
    const [backdrop, setBackdrop] = React.useState<Backdrop>('neutral');

    const sourceText = React.useMemo(() => {
        if (!textCapable || tab !== 'source') return '';
        const slice = data.byteLength > 2 * 1024 * 1024 ? data.slice(0, 2 * 1024 * 1024) : data;
        return new TextDecoder().decode(slice);
    }, [data, textCapable, tab]);

    React.useEffect(() => {
        if (sceneRef.current && threeRef.current) {
            sceneRef.current.background = new threeRef.current.Color(SCENE_BG[backdrop]);
        }
    }, [backdrop]);

    React.useEffect(() => {
        if (tab !== '3d') return;
        let disposed = false;
        let cleanup: (() => void) | null = null;
        setFailed(false);

        loadViewer3d().then((lib: any) => {
            if (disposed || !mount.current) return;
            threeRef.current = lib;
            const manager = new lib.LoadingManager();
            manager.setURLModifier((url: string) => {
                if (!isAllowedModelUrl(url)) throw new Error('External model assets are blocked');
                return url;
            });
            const originalLoad = lib.FileLoader.prototype.load;
            lib.FileLoader.prototype.load = function (url: string, ...args: unknown[]) {
                if (!isAllowedModelUrl(url)) {
                    const error = args[3] as ((error: unknown) => void) | undefined;
                    error?.(new Error('External model assets are blocked'));
                    return this;
                }
                return originalLoad.call(this, url, ...args);
            };

            let renderer: any = null;
            try {
                renderer = new lib.WebGLRenderer({ antialias: true });
            } catch {
                lib.FileLoader.prototype.load = originalLoad;
                setFailed(true);
                return;
            }

            const scene = new lib.Scene();
            scene.background = new lib.Color(SCENE_BG[backdrop]);
            sceneRef.current = scene;
            const camera = new lib.PerspectiveCamera(45, 1, 0.01, 10000);
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            mount.current!.replaceChildren(renderer.domElement);

            const controls = new lib.OrbitControls(camera, renderer.domElement);
            controls.enableDamping = true;
            scene.add(new lib.HemisphereLight());
            const light = new lib.DirectionalLight();
            light.position.set(1, 2, 3);
            scene.add(light);
            const grid = new lib.GridHelper(10, 10);
            scene.add(grid);

            let object: any = null;
            let raf = 0;
            const render = () => { raf = requestAnimationFrame(render); controls.update(); renderer.render(scene, camera); };
            const resize = () => {
                const width = mount.current?.clientWidth || 1;
                const height = mount.current?.clientHeight || 1;
                camera.aspect = width / height;
                camera.updateProjectionMatrix();
                renderer.setSize(width, height, false);
            };
            const show = (value: any) => {
                if (disposed) return;
                object = value.scene ?? value;
                scene.add(object);
                const box = new lib.Box3().setFromObject(object);
                const size = box.getSize(new lib.Vector3());
                const center = box.getCenter(new lib.Vector3());
                const radius = Math.max(size.x, size.y, size.z, 1);
                camera.position.set(center.x + radius * 1.5, center.y + radius, center.z + radius * 1.5);
                controls.target.copy(center);
                controls.update();
                let vertices = 0;
                let triangles = 0;
                let meshes = 0;
                object.traverse((node: any) => {
                    if (!node.isMesh || !node.geometry) return;
                    meshes += 1;
                    const count = node.geometry.getAttribute('position')?.count ?? 0;
                    vertices += count;
                    triangles += node.geometry.index ? node.geometry.index.count / 3 : count / 3;
                    const materials = Array.isArray(node.material) ? node.material : [node.material];
                    if (mode === 'normal') node.material = materials.map(() => new lib.MeshNormalMaterial());
                    else materials.forEach((material: any) => { if (material) material.wireframe = mode === 'wireframe'; });
                });
                setStats({ vertices, triangles: Math.floor(triangles), meshes, bounds: `${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)}` });
                reset.current = () => {
                    controls.reset();
                    camera.position.set(center.x + radius * 1.5, center.y + radius, center.z + radius * 1.5);
                    controls.target.copy(center);
                    controls.update();
                };
            };

            try {
                if (format === 'stl') {
                    const geometry = new lib.STLLoader(manager).parse(data);
                    show(new lib.Mesh(geometry, new lib.MeshStandardMaterial({ color: 0x9ca3af, side: lib.DoubleSide })));
                } else if (format === 'obj') {
                    show(new lib.OBJLoader(manager).parse(new TextDecoder().decode(data)));
                } else {
                    new lib.GLTFLoader(manager).parse(data, '', (value: any) => show(value), () => { if (!disposed) setFailed(true); });
                }
                resize();
                render();
                window.addEventListener('resize', resize);
            } catch {
                if (!disposed) setFailed(true);
            }

            cleanup = () => {
                cancelAnimationFrame(raf);
                window.removeEventListener('resize', resize);
                lib.FileLoader.prototype.load = originalLoad;
                sceneRef.current = null;
                object?.traverse((node: any) => {
                    node.geometry?.dispose?.();
                    for (const material of (Array.isArray(node.material) ? node.material : [node.material])) {
                        material?.map?.dispose?.();
                        material?.dispose?.();
                    }
                });
                controls.dispose?.();
                renderer.dispose();
                renderer.forceContextLoss?.();
                renderer.domElement.remove();
            };
        }, () => { if (!disposed) setFailed(true); });

        return () => { disposed = true; cleanup?.(); };
    }, [data, format, mode, tab]);

    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            {textCapable && <Segmented theme={theme} label="View" value={tab} onChange={setTab} options={[{ id: '3d', label: '3D' }, { id: 'source', label: 'Source' }]} />}
            {tab === '3d' && <>
                <ToolButton theme={theme} label={t('lmc.filePreview.resetCamera')} onClick={() => reset.current?.()} />
                <Segmented theme={theme} label={t('lmc.filePreview.material')} value={mode} onChange={setMode} options={['standard', 'wireframe', 'normal'].map(id => ({ id: id as typeof mode, label: t(`lmc.filePreview.material${id[0].toUpperCase()}${id.slice(1)}` as never) }))} />
                <Segmented theme={theme} label={t('lmc.filePreview.backdrop')} value={backdrop} onChange={setBackdrop} options={(['light', 'dark', 'neutral'] as Backdrop[]).map(id => ({ id, label: backdropLabel(id) }))} />
            </>}
        </Toolbar>
        {tab === 'source'
            ? <CodeTextPreview text={sourceText} name={name} />
            : failed
                ? <MutedText theme={theme}>{t('lmc.filePreview.modelFailed')}</MutedText>
                : <>
                    {stats && <div role="status" style={{ color: theme.colors.textSecondary, fontSize: 12, paddingBottom: 8 }}>{stats.meshes} {t('lmc.filePreview.meshes')} · {stats.vertices} {t('lmc.filePreview.vertices')} · {stats.triangles} {t('lmc.filePreview.triangles')} · {stats.bounds}</div>}
                    {stats && stats.vertices > 1_000_000 && <MutedText theme={theme}>{t('lmc.filePreview.largeModel')}</MutedText>}
                    <div ref={mount} role="img" aria-label={name} style={{ flex: fill ? 1 : undefined, minHeight: 260, background: previewPalette.backdrop[backdrop], borderRadius: 8 }} />
                </>}
    </ViewerShell>;
}
