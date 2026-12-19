import { OfficePreviewError, clip, inflateRaw, tokenize } from './officePreview';
import { boundsOf, safeColor, safeNumber, type Bounds } from './svgSafety';
import { base64ToBytes } from './textBytes';
import { wrapText } from './xmindPreview';

/** Read-only draw.io preview: each page becomes positioned shapes and routed connectors. */
export interface DrawioNode {
    id: string; x: number; y: number; width: number; height: number;
    shape: 'rect' | 'rounded' | 'ellipse' | 'diamond' | 'swimlane' | 'cylinder' | 'hexagon' | 'parallelogram' | 'triangle' | 'text';
    lines: string[]; fill: string; stroke: string; fontColor?: string; fontSize: number; bold: boolean; dashed: boolean;
    align: 'start' | 'middle' | 'end'; verticalAlign: 'top' | 'middle' | 'bottom'; headerSize: number;
}
export interface DrawioEdge { id: string; points: [number, number][]; lines: string[]; stroke: string; dashed: boolean; startArrow: boolean; endArrow: boolean }
export interface DrawioPage { name: string; nodes: DrawioNode[]; edges: DrawioEdge[]; bounds: Bounds; truncated: boolean }

const MAX_PAGES = 100;
const MAX_CELLS = 10_000;
const MAX_PAGE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_PAGE_BYTES = 32 * 1024 * 1024;

interface Geometry { x: number; y: number; width: number; height: number; relative: boolean; source?: [number, number]; target?: [number, number]; offset?: [number, number]; points: [number, number][] }
interface Cell { id: string; parent: string; value: string; style: Map<string, string>; vertex: boolean; edge: boolean; source?: string; target?: string; geometry?: Geometry }

/** Pages, unpacking the ones draw.io stored compressed (base64, raw deflate, then URI encoding). */
export async function parseDrawio(source: string): Promise<DrawioPage[]> {
    const raw: { name: string; xml: string }[] = [];
    let remainingBudget = MAX_TOTAL_PAGE_BYTES;
    let pos = source.indexOf('<diagram');
    while (pos >= 0 && raw.length < MAX_PAGES) {
        const open = source.indexOf('>', pos);
        if (open < 0) break;
        const head = [...tokenize(source.slice(pos, open + 1))][0];
        const name = head?.type === 'open' ? head.attrs.name ?? '' : '';
        if (source[open - 1] === '/') { pos = source.indexOf('<diagram', open); continue; }
        const close = source.indexOf('</diagram>', open);
        const body = source.slice(open + 1, close < 0 ? source.length : close).trim();
        if (body) {
            if (body[0] === '<') {
                if (body.length > remainingBudget) throw new OfficePreviewError('Archive expands too far');
                remainingBudget -= body.length;
                raw.push({ name: clip(name, 120), xml: body });
            } else {
                const unpacked = await unpack(body, Math.min(MAX_PAGE_BYTES, remainingBudget));
                remainingBudget -= unpacked.bytes;
                raw.push({ name: clip(name, 120), xml: unpacked.xml });
            }
        }
        pos = close < 0 ? -1 : source.indexOf('<diagram', close);
    }
    if (!raw.length && source.includes('<mxGraphModel')) raw.push({ name: '', xml: source });
    if (!raw.length) throw new OfficePreviewError('Not a draw.io file');
    return raw.map(page => ({ name: page.name, ...layoutPage(page.xml) }));
}

async function unpack(body: string, byteLimit: number): Promise<{ xml: string; bytes: number }> {
    if (byteLimit <= 0) throw new OfficePreviewError('Archive expands too far');
    let bytes: Uint8Array;
    try { bytes = base64ToBytes(body); } catch { throw new OfficePreviewError('Corrupt diagram'); }
    const inflated = await inflateRaw(bytes, byteLimit);
    const text = new TextDecoder().decode(inflated);
    let xml = text;
    try { xml = decodeURIComponent(text); } catch { xml = text; }
    return { xml, bytes: Math.max(inflated.byteLength, xml.length) };
}

function parseStyle(style: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const part of style.slice(0, 8192).split(';')) {
        const equals = part.indexOf('=');
        if (equals > 0) out.set(part.slice(0, equals).trim(), part.slice(equals + 1).trim());
        else if (part.trim()) out.set(part.trim(), '');
    }
    return out;
}

/** Labels may hold HTML. Only its text and line breaks survive. */
export function labelLines(value: string, html: boolean): string[] {
    if (!html || !/[<&]/.test(value)) return value.split('\n').map(line => line.trim()).filter((line, i, all) => line || all.length === 1);
    let text = '';
    for (const token of tokenize(value)) {
        if (token.type === 'text') text += token.text.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
        else if (/^(br|p|div|li|tr|h[1-6])$/i.test(token.name)) text += '\n';
    }
    return text.split('\n').map(line => line.trim()).filter(Boolean);
}

function readCells(xml: string): { cells: Map<string, Cell>; truncated: boolean } {
    const cells = new Map<string, Cell>();
    let cell: Cell | null = null;
    // `<object label="…" id="…">` wraps a cell that carries custom data.
    let wrapper: Record<string, string> | null = null;
    let inPoints = false;
    for (const token of tokenize(xml)) {
        if (token.type === 'text') continue;
        if (token.type === 'close') {
            if (token.name === 'mxCell') cell = null;
            else if (token.name === 'object' || token.name === 'UserObject') wrapper = null;
            else if (token.name === 'Array') inPoints = false;
            continue;
        }
        const { attrs } = token;
        if (token.name === 'object' || token.name === 'UserObject') wrapper = token.selfClosing ? null : attrs;
        else if (token.name === 'mxCell') {
            if (cells.size >= MAX_CELLS) return { cells, truncated: true };
            const id = attrs.id ?? wrapper?.id ?? `cell-${cells.size}`;
            cell = {
                id, parent: attrs.parent ?? '', value: attrs.value ?? wrapper?.label ?? '', style: parseStyle(attrs.style ?? ''),
                vertex: attrs.vertex === '1', edge: attrs.edge === '1', source: attrs.source, target: attrs.target,
            };
            cells.set(id, cell);
            if (token.selfClosing) cell = null;
        } else if (token.name === 'mxGeometry' && cell) {
            cell.geometry = { x: safeNumber(attrs.x), y: safeNumber(attrs.y), width: Math.abs(safeNumber(attrs.width)), height: Math.abs(safeNumber(attrs.height)), relative: attrs.relative === '1', points: [] };
        } else if (token.name === 'Array' && attrs.as === 'points') inPoints = !token.selfClosing;
        else if (token.name === 'mxPoint' && cell?.geometry) {
            const point: [number, number] = [safeNumber(attrs.x), safeNumber(attrs.y)];
            if (attrs.as === 'sourcePoint') cell.geometry.source = point;
            else if (attrs.as === 'targetPoint') cell.geometry.target = point;
            else if (attrs.as === 'offset') cell.geometry.offset = point;
            else if (inPoints && cell.geometry.points.length < 500) cell.geometry.points.push(point);
        }
    }
    return { cells, truncated: false };
}

function shapeOf(style: Map<string, string>): DrawioNode['shape'] {
    const shape = style.get('shape') ?? '';
    if (style.has('swimlane') || shape === 'swimlane') return 'swimlane';
    if (style.has('ellipse') || /ellipse|cloud/i.test(shape)) return 'ellipse';
    if (style.has('rhombus') || shape === 'rhombus') return 'diamond';
    if (style.has('triangle') || shape === 'triangle') return 'triangle';
    if (/cylinder|datastore/i.test(shape)) return 'cylinder';
    if (/hexagon/i.test(shape) || style.has('hexagon')) return 'hexagon';
    if (/parallelogram/i.test(shape)) return 'parallelogram';
    if (style.has('text') || style.has('edgeLabel')) return 'text';
    return style.get('rounded') === '1' ? 'rounded' : 'rect';
}

function layoutPage(xml: string): Omit<DrawioPage, 'name'> {
    const { cells, truncated } = readCells(xml);
    const origins = new Map<string, [number, number]>();
    /** Absolute corner of a cell; children are placed relative to their parent. */
    const originOf = (id: string, seen = new Set<string>()): [number, number] => {
        const known = origins.get(id);
        if (known) return known;
        const cell = cells.get(id);
        if (!cell || seen.has(id) || seen.size > 100) return [0, 0];
        seen.add(id);
        const parent = originOf(cell.parent, seen);
        const geometry = cell.geometry;
        const base = cells.get(cell.parent)?.geometry;
        const origin: [number, number] = !geometry || cell.edge ? parent
            : geometry.relative ? [parent[0] + geometry.x * (base?.width ?? 0) + (geometry.offset?.[0] ?? 0), parent[1] + geometry.y * (base?.height ?? 0) + (geometry.offset?.[1] ?? 0)]
                : [parent[0] + geometry.x, parent[1] + geometry.y];
        origins.set(id, origin);
        return origin;
    };
    const hiddenLabels = new Map<string, string[]>();
    const nodes: DrawioNode[] = [];
    const boxes = new Map<string, DrawioNode>();
    for (const cell of cells.values()) {
        if (!cell.vertex || !cell.geometry) continue;
        const { style } = cell;
        const lines = labelLines(clip(cell.value, 4000), style.get('html') === '1' || /<[a-z]/i.test(cell.value));
        if (cells.get(cell.parent)?.edge) { hiddenLabels.set(cell.parent, [...(hiddenLabels.get(cell.parent) ?? []), ...lines]); continue; }
        if (style.has('group')) continue;
        const [x, y] = originOf(cell.id);
        const shape = shapeOf(style);
        const fontSize = Math.min(Math.max(safeNumber(style.get('fontSize'), 12), 4), 200);
        const align = style.get('align');
        const vertical = style.get('verticalAlign');
        const wraps = style.get('whiteSpace') === 'wrap' && cell.geometry.width > 20;
        const node: DrawioNode = {
            id: cell.id, x, y, width: cell.geometry.width, height: cell.geometry.height, shape,
            lines: wraps ? lines.flatMap(line => wrapText(line, cell.geometry!.width - 6, fontSize, 40)) : lines,
            fill: shape === 'text' ? safeColor(style.get('fillColor') ?? 'none', 'none') : safeColor(style.get('fillColor') === 'default' ? '#ffffff' : style.get('fillColor') ?? '#ffffff', '#ffffff'),
            stroke: shape === 'text' ? safeColor(style.get('strokeColor') ?? 'none', 'none') : safeColor(style.get('strokeColor') === 'default' ? '#000000' : style.get('strokeColor') ?? '#000000', '#000000'),
            fontSize, bold: (safeNumber(style.get('fontStyle')) & 1) === 1 || shape === 'swimlane', dashed: style.get('dashed') === '1',
            align: align === 'left' ? 'start' : align === 'right' ? 'end' : shape === 'text' && !align ? 'start' : 'middle',
            verticalAlign: vertical === 'top' ? 'top' : vertical === 'bottom' ? 'bottom' : 'middle',
            headerSize: shape === 'swimlane' ? Math.min(Math.max(safeNumber(style.get('startSize'), 23), 0), 400) : 0,
        };
        const fontColor = style.get('fontColor');
        if (fontColor && fontColor !== 'default') node.fontColor = safeColor(fontColor, '#000000');
        nodes.push(node);
        boxes.set(cell.id, node);
    }
    const edges: DrawioEdge[] = [];
    for (const cell of cells.values()) {
        if (!cell.edge) continue;
        const { style, geometry } = cell;
        const [ox, oy] = originOf(cell.parent);
        const shift = ([x, y]: [number, number]): [number, number] => [x + ox, y + oy];
        const from = cell.source ? boxes.get(cell.source) : undefined;
        const to = cell.target ? boxes.get(cell.target) : undefined;
        const fixed = (box: DrawioNode | undefined, prefix: string): [number, number] | undefined => (box && style.has(`${prefix}X`) && style.has(`${prefix}Y`)
            ? [box.x + safeNumber(style.get(`${prefix}X`)) * box.width, box.y + safeNumber(style.get(`${prefix}Y`)) * box.height] : undefined);
        const start = fixed(from, 'exit') ?? (from ? center(from) : geometry?.source && shift(geometry.source));
        const end = fixed(to, 'entry') ?? (to ? center(to) : geometry?.target && shift(geometry.target));
        if (!start || !end) continue;
        const waypoints = (geometry?.points ?? []).map(shift);
        const orthogonal = /orthogonal|elbow|entityRelation/i.test(style.get('edgeStyle') ?? '');
        const points = waypoints.length || !orthogonal ? [start, ...waypoints, end] : elbow(start, end, from, to);
        // Lines aimed at a centre stop at the outline instead.
        if (from && !fixed(from, 'exit')) points[0] = clipToBox(points[0], points[1], from);
        if (to && !fixed(to, 'entry')) points[points.length - 1] = clipToBox(points[points.length - 1], points[points.length - 2], to);
        const label = cell.value ? labelLines(clip(cell.value, 2000), true) : [];
        edges.push({
            id: cell.id, points, lines: [...label, ...(hiddenLabels.get(cell.id) ?? [])].slice(0, 10), dashed: style.get('dashed') === '1',
            stroke: safeColor(style.get('strokeColor') === 'default' ? '#000000' : style.get('strokeColor') ?? '#000000', '#000000'),
            startArrow: style.has('startArrow') && style.get('startArrow') !== 'none', endArrow: style.get('endArrow') !== 'none',
        });
    }
    function* extent(): Generator<[number, number]> {
        for (const node of nodes) { yield [node.x, node.y]; yield [node.x + node.width, node.y + node.height]; }
        for (const edge of edges) yield* edge.points;
    }
    return { nodes, edges, bounds: boundsOf(extent()), truncated };
}

const center = (box: DrawioNode): [number, number] => [box.x + box.width / 2, box.y + box.height / 2];

/** One bend or two, leaving along the longer axis between the boxes. */
function elbow(start: [number, number], end: [number, number], from?: DrawioNode, to?: DrawioNode): [number, number][] {
    const gapX = from && to ? Math.max(to.x - (from.x + from.width), from.x - (to.x + to.width)) : Math.abs(end[0] - start[0]);
    const gapY = from && to ? Math.max(to.y - (from.y + from.height), from.y - (to.y + to.height)) : Math.abs(end[1] - start[1]);
    if (Math.abs(start[0] - end[0]) < 1 || Math.abs(start[1] - end[1]) < 1) return [start, end];
    if (gapX >= gapY) {
        const middle = (start[0] + end[0]) / 2;
        return [start, [middle, start[1]], [middle, end[1]], end];
    }
    const middle = (start[1] + end[1]) / 2;
    return [start, [start[0], middle], [end[0], middle], end];
}

/** Where the segment from the inside point towards `outside` leaves the box. */
function clipToBox(inside: [number, number], outside: [number, number], box: DrawioNode): [number, number] {
    const dx = outside[0] - inside[0];
    const dy = outside[1] - inside[1];
    if (!dx && !dy) return inside;
    const rx = Math.max(box.width / 2, 0.01);
    const ry = Math.max(box.height / 2, 0.01);
    const scale = box.shape === 'ellipse' ? 1 / Math.hypot(dx / rx, dy / ry)
        : box.shape === 'diamond' ? 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry)
            : Math.min(dx ? rx / Math.abs(dx) : Infinity, dy ? ry / Math.abs(dy) : Infinity);
    return scale >= 1 ? inside : [inside[0] + dx * scale, inside[1] + dy * scale];
}
