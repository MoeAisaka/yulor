/** Linear-time SVG header detector (no backtracking on repeated XML comments). */
export function looksLikeSvg(head: string): boolean {
    let i = head.startsWith('\uFEFF') ? 1 : 0;
    const len = head.length;
    const skipWs = () => {
        while (i < len && head.charCodeAt(i) <= 32) i += 1;
    };
    while (i < len) {
        skipWs();
        if (head.startsWith('<?', i)) {
            const end = head.indexOf('?>', i + 2);
            if (end < 0) return false;
            i = end + 2;
            continue;
        }
        if (head.startsWith('<!--', i)) {
            const end = head.indexOf('-->', i + 4);
            if (end < 0) return false;
            i = end + 3;
            continue;
        }
        if (head.slice(i, i + 9).toUpperCase() === '<!DOCTYPE') {
            const end = head.indexOf('>', i + 9);
            if (end < 0) return false;
            i = end + 1;
            continue;
        }
        break;
    }
    skipWs();
    if (head.slice(i, i + 4).toLowerCase() !== '<svg') return false;
    const next = head[i + 4];
    return next === '>' || next === '/' || (next !== undefined && next.charCodeAt(0) <= 32);
}
