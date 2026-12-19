/**
 * Colours taken from a file. `fill="url(https://…)"` would make the browser
 * fetch, so only plain colour notations pass.
 */
export function safeColor(value: unknown, fallback: string): string {
    if (typeof value !== 'string') return fallback;
    const text = value.trim();
    if (!text || text === 'transparent' || text === 'none') return text ? 'none' : fallback;
    return /^#[0-9a-f]{3,8}$/i.test(text) || /^[a-z]{3,30}$/i.test(text) || /^(?:rgb|hsl)a?\([\d\s.,%/-]{1,60}\)$/i.test(text) ? text : fallback;
}

/** A finite number within drawing range, or the fallback. */
export function safeNumber(value: unknown, fallback = 0, limit = 1_000_000): number {
    const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    return Number.isFinite(number) ? Math.min(Math.max(number, -limit), limit) : fallback;
}

export interface Bounds { x: number; y: number; width: number; height: number }

/** Smallest box around the points, with padding. */
export function boundsOf(points: Iterable<readonly [number, number]>, padding = 20): Bounds {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of points) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
    }
    if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 100, height: 100 };
    return { x: minX - padding, y: minY - padding, width: Math.max(maxX - minX, 1) + padding * 2, height: Math.max(maxY - minY, 1) + padding * 2 };
}
