import { clip } from './officePreview';
import { boundsOf, safeColor, safeNumber, type Bounds } from './svgSafety';

/** Read-only Excalidraw scene: plain shapes the viewer draws as SVG. */
export type ExcalidrawType = 'rectangle' | 'ellipse' | 'diamond' | 'line' | 'arrow' | 'freedraw' | 'text' | 'image' | 'frame';
export interface ExcalidrawShape {
    type: ExcalidrawType;
    x: number; y: number; width: number; height: number;
    /** Degrees, about the centre. */
    angle: number;
    stroke: string; fill: string; strokeWidth: number; dash?: string; opacity: number; rounded: boolean;
    points?: [number, number][];
    startArrow?: boolean; endArrow?: boolean;
    lines?: string[]; fontSize?: number; align?: 'start' | 'middle' | 'end'; mono?: boolean;
    /** Raster `data:` URL only. */
    image?: string;
}
export interface ExcalidrawScene { shapes: ExcalidrawShape[]; bounds: Bounds; truncated: boolean }

const MAX_ELEMENTS = 10_000;
const MAX_POINTS = 20_000;
const TYPES = new Set<string>(['rectangle', 'ellipse', 'diamond', 'line', 'arrow', 'freedraw', 'text', 'image', 'frame']);
const RASTER = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/;

export function parseExcalidraw(source: string): ExcalidrawScene | null {
    let data: any;
    try { data = JSON.parse(source.replace(/^\uFEFF/, '')); } catch { return null; }
    if (!data || !Array.isArray(data.elements)) return null;
    const files = data.files && typeof data.files === 'object' ? data.files : {};
    const shapes: ExcalidrawShape[] = [];
    let truncated = data.elements.length > MAX_ELEMENTS;
    for (const raw of data.elements.slice(0, MAX_ELEMENTS)) {
        if (!raw || typeof raw !== 'object' || raw.isDeleted === true) continue;
        const type = raw.type === 'magicframe' ? 'frame' : raw.type;
        if (!TYPES.has(type)) continue;
        const shape: ExcalidrawShape = {
            type, x: safeNumber(raw.x), y: safeNumber(raw.y), width: safeNumber(raw.width), height: safeNumber(raw.height),
            angle: safeNumber(raw.angle) * 180 / Math.PI,
            stroke: safeColor(raw.strokeColor, '#1e1e1e'), fill: safeColor(raw.backgroundColor, 'none'),
            strokeWidth: Math.min(Math.max(safeNumber(raw.strokeWidth, 1), 0.5), 40),
            opacity: Math.min(Math.max(safeNumber(raw.opacity, 100), 0), 100) / 100,
            rounded: Boolean(raw.roundness),
        };
        if (raw.strokeStyle === 'dashed') shape.dash = '8 6';
        else if (raw.strokeStyle === 'dotted') shape.dash = '2 5';
        if (type === 'line' || type === 'arrow' || type === 'freedraw') {
            const points = Array.isArray(raw.points) ? raw.points : [];
            if (points.length > MAX_POINTS) truncated = true;
            shape.points = points.slice(0, MAX_POINTS).filter(Array.isArray).map((point: unknown[]) => [safeNumber(point[0]), safeNumber(point[1])]);
            if (!shape.points!.length) continue;
            shape.startArrow = type !== 'freedraw' && Boolean(raw.startArrowhead);
            // Very old files leave the field out; an arrow then points at its end.
            shape.endArrow = type !== 'freedraw' && Boolean(raw.endArrowhead === undefined ? type === 'arrow' : raw.endArrowhead);
        } else if (type === 'text') {
            shape.lines = clip(String(raw.text ?? ''), 20_000).split('\n');
            shape.fontSize = Math.min(Math.max(safeNumber(raw.fontSize, 20), 4), 400);
            shape.align = raw.textAlign === 'center' ? 'middle' : raw.textAlign === 'right' ? 'end' : 'start';
            shape.mono = raw.fontFamily === 3 || raw.fontFamily === 8;
        } else if (type === 'image') {
            const url = files[raw.fileId]?.dataURL;
            if (typeof url === 'string' && RASTER.test(url)) shape.image = url;
        } else if (type === 'frame') {
            shape.lines = [clip(String(raw.name ?? ''), 200)];
        }
        shapes.push(shape);
    }
    return { shapes, bounds: boundsOf(corners(shapes)), truncated };
}

function* corners(shapes: ExcalidrawShape[]): Generator<[number, number]> {
    for (const shape of shapes) {
        const local: [number, number][] = shape.points ?? [[0, 0], [shape.width, 0], [0, shape.height], [shape.width, shape.height]];
        if (!shape.angle) {
            for (const [x, y] of local) yield [shape.x + x, shape.y + y];
            continue;
        }
        const { cx, cy } = shapeCenter(shape);
        const radians = shape.angle * Math.PI / 180;
        for (const [x, y] of local) {
            const dx = shape.x + x - cx;
            const dy = shape.y + y - cy;
            yield [cx + dx * Math.cos(radians) - dy * Math.sin(radians), cy + dx * Math.sin(radians) + dy * Math.cos(radians)];
        }
    }
}

/** Rotation centre. Line points may run left of or above the origin. */
export function shapeCenter(shape: ExcalidrawShape): { cx: number; cy: number } {
    if (!shape.points) return { cx: shape.x + shape.width / 2, cy: shape.y + shape.height / 2 };
    const box = boundsOf(shape.points, 0);
    return { cx: shape.x + box.x + box.width / 2, cy: shape.y + box.y + box.height / 2 };
}
