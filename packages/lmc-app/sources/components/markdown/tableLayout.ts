export const TABLE_MIN_COL_WIDTH = 76;
export const TABLE_DEFAULT_MAX_COL_WIDTH = 360;
export const TABLE_CHAR_WIDTH = 8.5;
export const TABLE_CELL_H_PADDING = 28;

/**
 * Compute responsive column widths for a Markdown table given each column's
 * widest visual line length (in half-width character cells, CJK = 2) and the
 * measured container width.
 *
 * Goals:
 * - Never trap 2-column / key-value spec tables at a cramped 440px when the
 *   message pane is 800px wide: keep compact label columns crisp while letting
 *   long-text columns expand smoothly to fill 100% of available width.
 * - Avoid unnecessary horizontal scrollbars whenever all columns can fit
 *   comfortably inside the viewport (desktop wide, split pane, or phone).
 * - Preserve smooth horizontal scrolling for genuinely wide multi-column data
 *   tables whose readable minimums exceed the container width.
 */
export function computeAdaptiveTableColumnWidths(
    charLengths: readonly number[],
    containerWidth: number,
): number[] {
    const colCount = charLengths.length;
    if (colCount === 0) return [];

    const rawDesired = charLengths.map((len) =>
        Math.max(TABLE_MIN_COL_WIDTH, Math.ceil(len * TABLE_CHAR_WIDTH + TABLE_CELL_H_PADDING)),
    );

    if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
        const preLayoutMax = colCount <= 2 ? 480 : TABLE_DEFAULT_MAX_COL_WIDTH;
        return rawDesired.map((w) => Math.min(preLayoutMax, w));
    }

    // Reserve 2px for the table container's 1px left/right borders.
    const innerWidth = Math.max(240, Math.floor(containerWidth) - 2);
    const sumRaw = rawDesired.reduce((acc, w) => acc + w, 0);

    // Compact readable floors per column: short columns keep their exact
    // natural width, while verbose narrative columns start at a modest floor
    // so remaining space can be distributed proportionally.
    const floorCap = colCount <= 2
        ? Math.max(120, Math.floor(innerWidth * 0.28))
        : colCount <= 4
            ? Math.max(100, Math.floor(innerWidth * 0.24))
            : Math.max(88, Math.min(168, Math.floor(innerWidth / colCount)));
    const floorWidths = rawDesired.map((w) => Math.max(TABLE_MIN_COL_WIDTH, Math.min(w, floorCap)));
    const sumFloor = floorWidths.reduce((acc, w) => acc + w, 0);

    // Case 1: Every column fits naturally without wrapping.
    if (sumRaw <= innerWidth) {
        const hasSubstantialContent = sumRaw >= innerWidth * 0.45 || rawDesired.some((w) => w >= 180);
        if (colCount >= 2 && hasSubstantialContent) {
            return expandToFillWidth(rawDesired, innerWidth);
        }
        return rawDesired;
    }

    // Case 2: Total natural width exceeds container, but readable floors fit.
    // Fill 100% of containerWidth with zero horizontal scrollbar, giving extra
    // space strictly to columns whose natural width exceeds their floor.
    if (sumFloor <= innerWidth) {
        const extra = innerWidth - sumFloor;
        const needs = rawDesired.map((w, i) => Math.max(0, w - floorWidths[i]));
        const totalNeed = needs.reduce((acc, n) => acc + n, 0);
        if (totalNeed <= 0) {
            return expandToFillWidth(floorWidths, innerWidth);
        }
        const result = floorWidths.slice();
        let allocated = 0;
        for (let i = 0; i < colCount; i++) {
            if (needs[i] <= 0) continue;
            const share = Math.floor((extra * needs[i]) / totalNeed);
            result[i] += share;
            allocated += share;
        }
        let remainder = extra - allocated;
        // Assign rounding remainder pixels to the widest demanding columns first.
        const order = needs
            .map((need, index) => ({ need, index }))
            .filter((item) => item.need > 0)
            .sort((a, b) => b.need - a.need);
        for (let k = 0; k < order.length && remainder > 0; k++) {
            result[order[k].index] += 1;
            remainder -= 1;
        }
        return result;
    }

    // Case 3: Genuinely wide multi-column table -> scroll smoothly horizontally.
    const wideMax = innerWidth < 500 ? 260 : TABLE_DEFAULT_MAX_COL_WIDTH;
    return rawDesired.map((w) => Math.min(wideMax, Math.max(TABLE_MIN_COL_WIDTH, w)));
}

/**
 * Whether the columns really are wider than the viewport between the table's
 * two 1px borders. Only then may the table scroll: an `auto` scroller that fits
 * to the pixel still shows a bar whenever the real width is fractional.
 */
export function tableNeedsHorizontalScroll(columnWidths: readonly number[], containerWidth: number): boolean {
    if (!Number.isFinite(containerWidth) || containerWidth <= 0) return false;
    return columnWidths.reduce((acc, w) => acc + w, 0) > Math.floor(containerWidth) - 2;
}

function expandToFillWidth(baseWidths: readonly number[], targetWidth: number): number[] {
    const colCount = baseWidths.length;
    const sumBase = baseWidths.reduce((acc, w) => acc + w, 0);
    const extra = targetWidth - sumBase;
    if (extra <= 0) return [...baseWidths];

    const maxBase = Math.max(...baseWidths);
    // Keep short key/label columns from bloating excessively next to a wide
    // description column, while still letting balanced tables grow evenly.
    const caps = baseWidths.map((w) =>
        w <= 130 && maxBase >= w * 1.8
            ? Math.min(Math.floor(targetWidth * 0.28), w + 32)
            : targetWidth,
    );

    const result = [...baseWidths];
    let remaining = extra;
    for (let pass = 0; pass < 3 && remaining > 0; pass++) {
        const growable: number[] = [];
        let weightSum = 0;
        for (let i = 0; i < colCount; i++) {
            if (result[i] < caps[i]) {
                growable.push(i);
                weightSum += baseWidths[i];
            }
        }
        if (growable.length === 0 || weightSum <= 0) break;
        let used = 0;
        for (const i of growable) {
            const room = caps[i] - result[i];
            const share = Math.min(room, Math.floor((remaining * baseWidths[i]) / weightSum));
            result[i] += share;
            used += share;
        }
        remaining -= used;
        if (used === 0) {
            // Distribute remaining 1px slivers.
            for (const i of growable) {
                if (remaining <= 0) break;
                if (result[i] < caps[i]) {
                    result[i] += 1;
                    remaining -= 1;
                }
            }
        }
    }
    return result;
}
