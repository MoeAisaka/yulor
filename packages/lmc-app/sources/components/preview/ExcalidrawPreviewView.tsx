import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { parseExcalidraw, shapeCenter, type ExcalidrawShape } from '@/utils/lmc/excalidrawPreview';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage } from '@/text';
import { DrawingCanvas, MutedText, Segmented, ViewerShell, type Backdrop } from './viewerParts';
import { SourceFallback } from './SourceFallback';

/** Static Excalidraw scene drawn as plain SVG elements. */
export function ExcalidrawPreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const scene = React.useMemo(() => parseExcalidraw(text), [text]);
    const [backdrop, setBackdrop] = React.useState<Backdrop>(theme.dark ? 'dark' : 'light');
    if (!scene) return <SourceFallback text={text} name={name} fill={fill} />;
    if (!scene.shapes.length) return <MutedText theme={theme}>{copy.emptyDocument}</MutedText>;
    return <ViewerShell fill={fill}>
        <DrawingCanvas theme={theme} fill={fill} bounds={scene.bounds} label={name} background={previewPalette.backdrop[backdrop]}
            // Excalidraw's own dark theme: the same drawing with lightness flipped and hues kept.
            filter={backdrop === 'dark' ? 'invert(93%) hue-rotate(180deg)' : undefined}
            toolbar={<Segmented theme={theme} label={copy.backdropNeutral} value={backdrop} onChange={setBackdrop} options={[{ id: 'light', label: copy.backdropLight }, { id: 'dark', label: copy.backdropDark }, { id: 'neutral', label: copy.backdropNeutral }]} />}>
            {scene.shapes.map((shape, index) => <Shape key={index} shape={shape} />)}
        </DrawingCanvas>
        {scene.truncated && <MutedText theme={theme}>{copy.truncated}</MutedText>}
    </ViewerShell>;
}

function Shape({ shape }: { shape: ExcalidrawShape }) {
    const { x, y, width, height, stroke, fill, strokeWidth } = shape;
    const line = { stroke, strokeWidth, strokeDasharray: shape.dash, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
    let body: React.ReactNode = null;
    switch (shape.type) {
        case 'rectangle': body = <rect x={x} y={y} width={Math.abs(width)} height={Math.abs(height)} rx={shape.rounded ? Math.min(32, Math.min(Math.abs(width), Math.abs(height)) / 4) : 0} fill={fill} {...line} />; break;
        case 'ellipse': body = <ellipse cx={x + width / 2} cy={y + height / 2} rx={Math.abs(width / 2)} ry={Math.abs(height / 2)} fill={fill} {...line} />; break;
        case 'diamond': body = <polygon points={`${x + width / 2},${y} ${x + width},${y + height / 2} ${x + width / 2},${y + height} ${x},${y + height / 2}`} fill={fill} {...line} />; break;
        case 'frame': body = <>
            <rect x={x} y={y} width={Math.abs(width)} height={Math.abs(height)} rx={8} fill="none" stroke={stroke} strokeWidth={1} opacity={0.5} />
            <text x={x} y={y - 6} fontSize={14} fill={stroke} opacity={0.7}>{shape.lines?.[0]}</text>
        </>; break;
        case 'image': body = shape.image
            ? <image href={shape.image} x={x} y={y} width={Math.abs(width)} height={Math.abs(height)} preserveAspectRatio="none" />
            : <rect x={x} y={y} width={Math.abs(width)} height={Math.abs(height)} fill="none" stroke={stroke} strokeDasharray="4 4" />; break;
        case 'text': {
            const size = shape.fontSize!;
            const anchor = shape.align === 'middle' ? x + width / 2 : shape.align === 'end' ? x + width : x;
            body = <>{shape.lines!.map((text, i) => <text key={i} x={anchor} y={y + size + i * size * 1.25} fontSize={size} textAnchor={shape.align} fill={stroke} fontFamily={shape.mono ? 'ui-monospace, Menlo, monospace' : undefined} style={{ whiteSpace: 'pre' }}>{text}</text>)}</>;
            break;
        }
        default: {
            const points = shape.points!.map(([px, py]) => [x + px, y + py] as [number, number]);
            const closed = points.length > 2 && Math.hypot(points[0][0] - points[points.length - 1][0], points[0][1] - points[points.length - 1][1]) < 1;
            body = <>
                {shape.rounded && points.length > 2 && shape.type !== 'freedraw' ? <path d={smoothPath(points)} fill={closed ? fill : 'none'} {...line} /> : <polyline points={points.map(point => point.join(',')).join(' ')} fill={closed ? fill : 'none'} {...line} />}
                {shape.endArrow && points.length > 1 && <ArrowHead tip={points[points.length - 1]} from={points[points.length - 2]} stroke={stroke} width={strokeWidth} />}
                {shape.startArrow && points.length > 1 && <ArrowHead tip={points[0]} from={points[1]} stroke={stroke} width={strokeWidth} />}
            </>;
        }
    }
    const { cx, cy } = shapeCenter(shape);
    return <g opacity={shape.opacity} transform={shape.angle ? `rotate(${shape.angle} ${cx} ${cy})` : undefined}>{body}</g>;
}

/** Catmull-Rom curve through the points, as cubic segments. */
export function smoothPath(points: [number, number][]): string {
    let d = `M${points[0][0]} ${points[0][1]}`;
    for (let i = 0; i < points.length - 1; i += 1) {
        const [p0, p1, p2, p3] = [points[Math.max(i - 1, 0)], points[i], points[i + 1], points[Math.min(i + 2, points.length - 1)]];
        d += `C${p1[0] + (p2[0] - p0[0]) / 6} ${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6} ${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]} ${p2[1]}`;
    }
    return d;
}

export function ArrowHead({ tip, from, stroke, width, filled = false }: { tip: [number, number]; from: [number, number]; stroke: string; width: number; filled?: boolean }) {
    const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
    const length = Math.min(8 + width * 2, Math.max(Math.hypot(tip[0] - from[0], tip[1] - from[1]) * 0.6, 4));
    const wing = (side: number) => `${tip[0] - length * Math.cos(angle + side * 0.42)},${tip[1] - length * Math.sin(angle + side * 0.42)}`;
    return <polyline points={`${wing(1)} ${tip.join(',')} ${wing(-1)}${filled ? ` ${wing(1)}` : ''}`} fill={filled ? stroke : 'none'} stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;
}
