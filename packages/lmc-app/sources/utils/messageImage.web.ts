import html2canvas from 'html2canvas';
import { t } from '@/text';

const UNSUPPORTED_COLOR_FN_RE = /(^|[\s,:;(])((?:color-mix|color|oklch|oklab|lch|lab|hwb|light-dark)\s*\()/i;
const COLOR_PROPERTIES = [
    'color',
    'background-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'outline-color',
    'text-decoration-color',
    '-webkit-text-stroke-color',
    'box-shadow',
    'text-shadow',
    'background-image',
] as const;

let sharedColorCanvasCtx: CanvasRenderingContext2D | null | undefined;

function getColorCanvasContext(doc: Document = document): CanvasRenderingContext2D | null {
    if (sharedColorCanvasCtx !== undefined) return sharedColorCanvasCtx;
    try {
        const canvas = doc.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        sharedColorCanvasCtx = canvas.getContext('2d', { willReadFrequently: true });
    } catch {
        sharedColorCanvasCtx = null;
    }
    return sharedColorCanvasCtx;
}

function clampByte(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(255, Math.max(0, Math.round(value)));
}

function linearToSrgb(channel: number): number {
    const clamped = Math.min(1, Math.max(0, channel));
    return clamped <= 0.0031308
        ? 12.92 * clamped
        : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function srgbToLinear(channel: number): number {
    const clamped = Math.min(1, Math.max(0, channel));
    return clamped <= 0.04045
        ? clamped / 12.92
        : Math.pow((clamped + 0.055) / 1.055, 2.4);
}

function parseColorChannel(raw: string): number | null {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === 'none') return 0;
    if (trimmed.endsWith('%')) {
        const pct = Number.parseFloat(trimmed.slice(0, -1));
        return Number.isFinite(pct) ? pct / 100 : null;
    }
    const num = Number.parseFloat(trimmed);
    return Number.isFinite(num) ? num : null;
}

function formatRgba(r: number, g: number, b: number, alpha: number): string {
    const a = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 1));
    if (a <= 0) return 'rgba(0, 0, 0, 0)';
    if (a >= 0.99995) return `rgb(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)})`;
    return `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${Number(a.toFixed(4))})`;
}

function parseCssColorSpaceFunction(expr: string): string | null {
    const match = expr.trim().match(/^color\(\s*([a-z0-9-]+)\s+([^)]*)\)$/i);
    if (!match) return null;
    const space = match[1].toLowerCase();
    const rest = match[2].trim();
    const slashIndex = rest.indexOf('/');
    const channelsPart = (slashIndex >= 0 ? rest.slice(0, slashIndex) : rest).trim();
    const alphaPart = slashIndex >= 0 ? rest.slice(slashIndex + 1).trim() : null;
    const parts = channelsPart.split(/\s+/).filter(Boolean);
    if (parts.length < 3) return null;
    const c1 = parseColorChannel(parts[0]);
    const c2 = parseColorChannel(parts[1]);
    const c3 = parseColorChannel(parts[2]);
    const alpha = alphaPart !== null ? parseColorChannel(alphaPart) : 1;
    if (c1 === null || c2 === null || c3 === null || alpha === null) return null;

    if (space === 'srgb') {
        return formatRgba(c1 * 255, c2 * 255, c3 * 255, alpha);
    }
    if (space === 'srgb-linear') {
        return formatRgba(linearToSrgb(c1) * 255, linearToSrgb(c2) * 255, linearToSrgb(c3) * 255, alpha);
    }
    if (space === 'display-p3') {
        const lr = srgbToLinear(c1);
        const lg = srgbToLinear(c2);
        const lb = srgbToLinear(c3);
        const sr = 1.2249401 * lr - 0.2249404 * lg;
        const sg = -0.0420569 * lr + 1.0420571 * lg;
        const sb = -0.0196376 * lr - 0.0786361 * lg + 1.0982735 * lb;
        return formatRgba(linearToSrgb(sr) * 255, linearToSrgb(sg) * 255, linearToSrgb(sb) * 255, alpha);
    }
    return null;
}

/** Resolve a modern CSS Color 4/5 function expression into rgb(...) / rgba(...) for html2canvas. */
export function resolveCssColorFunction(
    expr: string,
    ctx: CanvasRenderingContext2D | null = typeof document !== 'undefined' ? getColorCanvasContext() : null,
): string {
    const direct = parseCssColorSpaceFunction(expr);
    if (direct) return direct;
    if (ctx) {
        try {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = 'rgba(0, 0, 0, 0)';
            ctx.fillStyle = expr;
            ctx.fillRect(0, 0, 1, 1);
            const data = ctx.getImageData(0, 0, 1, 1).data;
            return formatRgba(data[0], data[1], data[2], data[3] / 255);
        } catch {
            // Fall through to safe transparent fallback below.
        }
    }
    return 'rgba(0, 0, 0, 0)';
}

/** Replace any unsupported CSS Color 4/5 functions inside a CSS property value or stylesheet text. */
export function normalizeCssColorValue(
    value: string,
    resolve: (expr: string) => string = (expr) => resolveCssColorFunction(expr),
): string {
    if (!value || !UNSUPPORTED_COLOR_FN_RE.test(value)) return value;
    let out = '';
    let cursor = 0;
    const fnPattern = /(^|[\s,:;(])((?:color-mix|color|oklch|oklab|lch|lab|hwb|light-dark)\s*\()/gi;
    let match: RegExpExecArray | null;
    while ((match = fnPattern.exec(value)) !== null) {
        const prefix = match[1];
        const fnStart = match.index + prefix.length;
        if (fnStart < cursor) continue;
        let depth = 1;
        let i = fnStart + match[2].length;
        while (i < value.length && depth > 0) {
            const ch = value[i];
            if (ch === '(') depth += 1;
            else if (ch === ')') depth -= 1;
            i += 1;
        }
        if (depth !== 0) break;
        out += value.slice(cursor, fnStart) + resolve(value.slice(fnStart, i));
        cursor = i;
        fnPattern.lastIndex = i;
    }
    return cursor === 0 ? value : out + value.slice(cursor);
}

/** Inline resolved rgb/rgba colors on a cloned html2canvas document before its CSS parser runs. */
export function normalizeClonedDocumentColors(
    clonedDoc: Document,
    resolve: (expr: string) => string = (expr) => resolveCssColorFunction(expr, getColorCanvasContext(clonedDoc)),
): void {
    const win = clonedDoc.defaultView ?? (typeof window !== 'undefined' ? window : null);
    const rootEl = clonedDoc.documentElement;
    if (win && rootEl) {
        const elements: Element[] = [rootEl, ...rootEl.querySelectorAll('*')];
        for (const el of elements) {
            const styled = el as HTMLElement;
            if (!styled.style) continue;
            const computed = win.getComputedStyle(el);
            for (const prop of COLOR_PROPERTIES) {
                const raw = computed.getPropertyValue(prop);
                if (raw && UNSUPPORTED_COLOR_FN_RE.test(raw)) {
                    styled.style.setProperty(prop, normalizeCssColorValue(raw, resolve), 'important');
                }
            }
        }
    }
    for (const styleEl of clonedDoc.querySelectorAll('style')) {
        const css = styleEl.textContent;
        if (css && UNSUPPORTED_COLOR_FN_RE.test(css)) {
            styleEl.textContent = normalizeCssColorValue(css, resolve);
        }
    }
}

export interface InlineBoxRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

const TRANSPARENT_RGBA_RE = /^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/i;
const MODERN_ALPHA_RE = /^rgba?\([^/]+\/\s*([\d.]+)(%?)\s*\)$/i;

function isTransparentCssColor(raw: string | null | undefined): boolean {
    if (!raw) return true;
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || trimmed === 'transparent' || trimmed === 'none') return true;
    const rgbaMatch = trimmed.match(TRANSPARENT_RGBA_RE);
    if (rgbaMatch) return Number.parseFloat(rgbaMatch[1]) <= 0;
    const slashMatch = trimmed.match(MODERN_ALPHA_RE);
    if (slashMatch) return Number.parseFloat(slashMatch[1]) <= 0;
    return false;
}

/** Merge DOM client rects that sit on the same visual line into per-line bounding boxes. */
export function mergeInlineClientRects(
    rects: Iterable<Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>>,
): InlineBoxRect[] {
    const lines: InlineBoxRect[] = [];
    for (const rect of rects) {
        if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
            continue;
        }
        let matched: InlineBoxRect | null = null;
        for (const line of lines) {
            const overlap = Math.min(line.bottom, rect.bottom) - Math.max(line.top, rect.top);
            const minHeight = Math.min(line.bottom - line.top, rect.height);
            if (overlap > minHeight * 0.5) {
                matched = line;
                break;
            }
        }
        if (matched) {
            matched.left = Math.min(matched.left, rect.left);
            matched.top = Math.min(matched.top, rect.top);
            matched.right = Math.max(matched.right, rect.right);
            matched.bottom = Math.max(matched.bottom, rect.bottom);
        } else {
            lines.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
        }
    }
    lines.sort((a, b) => a.top - b.top || a.left - b.left);
    return lines;
}

interface WrappedInlineBoxPlan {
    el: HTMLElement;
    host: HTMLElement;
    hostPosition: string;
    hostZIndex: string;
    originLeft: number;
    originTop: number;
    lines: InlineBoxRect[];
    cloneBreak: boolean;
    backgroundColor: string;
    backgroundImage: string;
    backgroundPosition: string;
    backgroundSize: string;
    backgroundRepeat: string;
    backgroundClip: string;
    backgroundOrigin: string;
    boxShadow: string;
    opacity: string;
    borderTop: string;
    borderRight: string;
    borderBottom: string;
    borderLeft: string;
    borderTopLeftRadius: string;
    borderTopRightRadius: string;
    borderBottomRightRadius: string;
    borderBottomLeftRadius: string;
}

function hasVisibleInlineBorder(computed: CSSStyleDeclaration): boolean {
    const sides = [
        ['border-top-width', 'border-top-style', 'border-top-color'],
        ['border-right-width', 'border-right-style', 'border-right-color'],
        ['border-bottom-width', 'border-bottom-style', 'border-bottom-color'],
        ['border-left-width', 'border-left-style', 'border-left-color'],
    ] as const;
    return sides.some(([wProp, sProp, cProp]) => {
        const width = Number.parseFloat(computed.getPropertyValue(wProp)) || 0;
        const style = computed.getPropertyValue(sProp).trim().toLowerCase();
        const color = computed.getPropertyValue(cProp);
        return width > 0 && style !== 'none' && style !== 'hidden' && !isTransparentCssColor(color);
    });
}

function formatBorderSide(
    computed: CSSStyleDeclaration,
    side: 'top' | 'right' | 'bottom' | 'left',
    resolve: (expr: string) => string,
): string {
    const width = computed.getPropertyValue(`border-${side}-width`) || '0px';
    const style = computed.getPropertyValue(`border-${side}-style`) || 'none';
    const color = normalizeCssColorValue(computed.getPropertyValue(`border-${side}-color`), resolve);
    return `${width} ${style} ${color}`.trim();
}

/**
 * html2canvas paints every element's background/border into a single union
 * getBoundingClientRect(). When a decorated inline element (such as inline code)
 * wraps across lines, that union rectangle spans the full container width and
 * its opaque fill covers preceding text on the first line.
 *
 * Replace each wrapped inline element's own painted box decoration (without
 * altering padding/border-width/layout) with per-line positioned underlay boxes
 * derived from getClientRects() inside its containing block's stacking context.
 */
export function normalizeWrappedInlineBoxes(
    clonedDoc: Document,
    root: HTMLElement | null = clonedDoc.body,
    resolve: (expr: string) => string = (expr) => resolveCssColorFunction(expr, getColorCanvasContext(clonedDoc)),
): number {
    const win = clonedDoc.defaultView ?? (typeof window !== 'undefined' ? window : null);
    if (!win || !root) return 0;

    const plans: WrappedInlineBoxPlan[] = [];
    for (const node of root.querySelectorAll('*')) {
        const el = node as HTMLElement;
        if (!el.style || typeof el.getClientRects !== 'function') continue;
        if (el.closest('[data-image-export-ignore]')) continue;
        const computed = win.getComputedStyle(el);
        if (computed.display !== 'inline' || computed.visibility === 'hidden') continue;

        const backgroundColor = normalizeCssColorValue(computed.getPropertyValue('background-color'), resolve);
        const backgroundImage = normalizeCssColorValue(computed.getPropertyValue('background-image'), resolve);
        const boxShadow = normalizeCssColorValue(computed.getPropertyValue('box-shadow'), resolve);
        const hasBg = !isTransparentCssColor(backgroundColor) || (!!backgroundImage && backgroundImage !== 'none');
        const hasBorder = hasVisibleInlineBorder(computed);
        const hasShadow = !!boxShadow && boxShadow !== 'none';
        if (!hasBg && !hasBorder && !hasShadow) continue;

        const lines = mergeInlineClientRects(el.getClientRects());
        if (lines.length < 2) continue;

        let host: HTMLElement | null = el.parentElement;
        while (host && host !== root && win.getComputedStyle(host).display === 'inline') {
            host = host.parentElement;
        }
        if (!host) host = root;
        const hostComputed = win.getComputedStyle(host);
        const hostRect = host.getBoundingClientRect();
        const borderLeft = Number.parseFloat(hostComputed.getPropertyValue('border-left-width')) || 0;
        const borderTop = Number.parseFloat(hostComputed.getPropertyValue('border-top-width')) || 0;
        const boxBreak = (
            computed.getPropertyValue('box-decoration-break')
            || computed.getPropertyValue('-webkit-box-decoration-break')
            || ''
        ).trim().toLowerCase();

        plans.push({
            el,
            host,
            hostPosition: hostComputed.position || 'static',
            hostZIndex: hostComputed.zIndex || 'auto',
            originLeft: hostRect.left + borderLeft - host.scrollLeft,
            originTop: hostRect.top + borderTop - host.scrollTop,
            lines,
            cloneBreak: boxBreak === 'clone',
            backgroundColor,
            backgroundImage,
            backgroundPosition: computed.getPropertyValue('background-position'),
            backgroundSize: computed.getPropertyValue('background-size'),
            backgroundRepeat: computed.getPropertyValue('background-repeat'),
            backgroundClip: computed.getPropertyValue('background-clip'),
            backgroundOrigin: computed.getPropertyValue('background-origin'),
            boxShadow,
            opacity: computed.getPropertyValue('opacity'),
            borderTop: formatBorderSide(computed, 'top', resolve),
            borderRight: formatBorderSide(computed, 'right', resolve),
            borderBottom: formatBorderSide(computed, 'bottom', resolve),
            borderLeft: formatBorderSide(computed, 'left', resolve),
            borderTopLeftRadius: computed.getPropertyValue('border-top-left-radius'),
            borderTopRightRadius: computed.getPropertyValue('border-top-right-radius'),
            borderBottomRightRadius: computed.getPropertyValue('border-bottom-right-radius'),
            borderBottomLeftRadius: computed.getPropertyValue('border-bottom-left-radius'),
        });
    }

    for (const plan of plans) {
        if (plan.hostPosition === 'static') {
            plan.host.style.setProperty('position', 'relative');
        }
        if (plan.hostZIndex === 'auto') {
            plan.host.style.setProperty('z-index', '0');
        }

        // Clear painted decoration without altering padding/border-width so text layout stays identical.
        plan.el.style.setProperty('background-color', 'transparent', 'important');
        plan.el.style.setProperty('background-image', 'none', 'important');
        plan.el.style.setProperty('border-top-color', 'transparent', 'important');
        plan.el.style.setProperty('border-right-color', 'transparent', 'important');
        plan.el.style.setProperty('border-bottom-color', 'transparent', 'important');
        plan.el.style.setProperty('border-left-color', 'transparent', 'important');
        plan.el.style.setProperty('box-shadow', 'none', 'important');

        plan.lines.forEach((line, index) => {
            const first = index === 0;
            const last = index === plan.lines.length - 1;
            const fragment = clonedDoc.createElement('div');
            fragment.setAttribute('aria-hidden', 'true');
            fragment.setAttribute('data-lmc-inline-box-fragment', 'true');
            fragment.style.position = 'absolute';
            fragment.style.zIndex = '-1';
            fragment.style.pointerEvents = 'none';
            fragment.style.boxSizing = 'border-box';
            fragment.style.left = `${line.left - plan.originLeft}px`;
            fragment.style.top = `${line.top - plan.originTop}px`;
            fragment.style.width = `${line.right - line.left}px`;
            fragment.style.height = `${line.bottom - line.top}px`;
            if (!isTransparentCssColor(plan.backgroundColor)) {
                fragment.style.backgroundColor = plan.backgroundColor;
            }
            if (plan.backgroundImage && plan.backgroundImage !== 'none') {
                fragment.style.backgroundImage = plan.backgroundImage;
                if (plan.backgroundPosition) fragment.style.backgroundPosition = plan.backgroundPosition;
                if (plan.backgroundSize) fragment.style.backgroundSize = plan.backgroundSize;
                if (plan.backgroundRepeat) fragment.style.backgroundRepeat = plan.backgroundRepeat;
                if (plan.backgroundClip) fragment.style.backgroundClip = plan.backgroundClip;
                if (plan.backgroundOrigin) fragment.style.backgroundOrigin = plan.backgroundOrigin;
            }
            if (plan.boxShadow && plan.boxShadow !== 'none') {
                fragment.style.boxShadow = plan.boxShadow;
            }
            if (plan.opacity && plan.opacity !== '1') {
                fragment.style.opacity = plan.opacity;
            }
            fragment.style.borderTop = plan.borderTop;
            fragment.style.borderBottom = plan.borderBottom;
            if (plan.cloneBreak || first) {
                fragment.style.borderLeft = plan.borderLeft;
                fragment.style.borderTopLeftRadius = plan.borderTopLeftRadius;
                fragment.style.borderBottomLeftRadius = plan.borderBottomLeftRadius;
            }
            if (plan.cloneBreak || last) {
                fragment.style.borderRight = plan.borderRight;
                fragment.style.borderTopRightRadius = plan.borderTopRightRadius;
                fragment.style.borderBottomRightRadius = plan.borderBottomRightRadius;
            }
            plan.host.appendChild(fragment);
        });
    }

    return plans.length;
}

/** Expand horizontal code/table/math scrollers in the export container only when content overflows. */
export function expandHorizontalOverflow(node: HTMLElement): void {
    const win = node.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
    if (!win) return;
    for (const child of [...node.querySelectorAll<HTMLElement>('div')].reverse()) {
        const style = win.getComputedStyle(child);
        if (/auto|scroll|hidden/.test(style.overflowX) && child.scrollWidth > child.clientWidth + 1) {
            const chromeWidth = style.boxSizing === 'border-box'
                ? Math.max(0, child.offsetWidth - child.clientWidth)
                : 0;
            child.style.width = `${child.scrollWidth + chromeWidth}px`;
            child.style.maxWidth = 'none';
            child.style.flexShrink = '0';
            child.style.overflow = 'visible';
        }
    }
    if (node.scrollWidth > node.clientWidth + 1) {
        node.style.width = `${Math.max(node.offsetWidth, node.scrollWidth + 24)}px`;
    }
}

/** Bound canvas memory without cropping the bottom of a long reply. */
export function messageImageScale(width: number, height: number): number {
    const scale = Math.min(2, 16384 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
    if (!Number.isFinite(scale) || scale < 0.5 || width <= 0 || height <= 0) {
        throw new Error(t('lmc.messageImage.tooLong'));
    }
    return scale;
}

export async function renderMessageImage(node: HTMLElement): Promise<Blob> {
    await document.fonts.ready;
    const deadline = Date.now() + 15000;
    while (node.querySelector('[role="progressbar"]')) {
        if (Date.now() > deadline) throw new Error(t('lmc.messageImage.mediaLoadingTimeout'));
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    await Promise.all([...node.querySelectorAll('img')].map(async image => {
        await image.decode();
        if (!image.naturalWidth) throw new Error(t('lmc.messageImage.mediaLoadFailed'));
    }));
    expandHorizontalOverflow(node);
    const width = node.offsetWidth, height = node.scrollHeight;
    const canvas = await html2canvas(node, {
        width, height, scale: messageImageScale(width, height),
        backgroundColor: normalizeCssColorValue(getComputedStyle(node).backgroundColor),
        useCORS: true, logging: false,
        ignoreElements: element => element.hasAttribute('data-image-export-ignore'),
        onclone: (clonedDoc, clonedNode) => {
            normalizeClonedDocumentColors(clonedDoc);
            normalizeWrappedInlineBoxes(clonedDoc, clonedNode);
        },
    });
    try {
        return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(t('lmc.messageImage.renderFailed'))), 'image/png'));
    } finally {
        canvas.width = canvas.height = 0;
    }
}

export function downloadMessageImage(blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'lmc-reply.png';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}
