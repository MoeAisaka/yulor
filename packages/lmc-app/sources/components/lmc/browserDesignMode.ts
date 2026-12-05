import type { InspectedBrowserElement } from '@/sync/workspaceFeatures';

export interface OverlayRectPercent {
    leftPct: number;
    topPct: number;
    widthPct: number;
    heightPct: number;
}

/**
 * Converts a viewport pixel bounding box into clamped percentage coordinates
 * for rendering a crisp highlight box over the remote browser screenshot.
 */
export function computeOverlayRectPercent(
    rect: { x: number; y: number; width: number; height: number },
    viewport: { width: number; height: number },
): OverlayRectPercent {
    const vw = Math.max(1, viewport.width);
    const vh = Math.max(1, viewport.height);
    const leftPct = Math.max(0, Math.min(100, (rect.x / vw) * 100));
    const topPct = Math.max(0, Math.min(100, (rect.y / vh) * 100));
    const maxWidthPct = Math.max(0, 100 - leftPct);
    const maxHeightPct = Math.max(0, 100 - topPct);
    const widthPct = Math.max(0.5, Math.min(maxWidthPct, (rect.width / vw) * 100));
    const heightPct = Math.max(0.5, Math.min(maxHeightPct, (rect.height / vh) * 100));
    return {
        leftPct: Number(leftPct.toFixed(2)),
        topPct: Number(topPct.toFixed(2)),
        widthPct: Number(widthPct.toFixed(2)),
        heightPct: Number(heightPct.toFixed(2)),
    };
}

export function extractStyleSummaryChips(styles: InspectedBrowserElement['styles']): Array<{ label: string; value: string }> {
    const chips: Array<{ label: string; value: string }> = [];
    if (styles.display) chips.push({ label: 'display', value: styles.display });
    if (styles.fontSize) {
        const weight = styles.fontWeight ? ` / ${styles.fontWeight}` : '';
        chips.push({ label: 'font', value: `${styles.fontSize}${weight}` });
    }
    if (styles.color) chips.push({ label: 'color', value: styles.color });
    if (styles.backgroundColor) chips.push({ label: 'bg', value: styles.backgroundColor });
    if (styles.padding) chips.push({ label: 'padding', value: styles.padding });
    if (styles.borderRadius) chips.push({ label: 'radius', value: styles.borderRadius });
    if (styles.gap) chips.push({ label: 'gap', value: styles.gap });
    return chips.slice(0, 6);
}

/**
 * Formats an inspected DOM element (and optional user instruction) into a concise,
 * structured prompt ready for inserting into the composer or sending to the agent.
 */
export function formatDesignModePrompt(input: {
    element: InspectedBrowserElement;
    pageUrl?: string;
    instruction?: string;
}): string {
    const { element, pageUrl, instruction } = input;
    const lines: string[] = ['[Browser Design Mode 元素定位]'];
    if (pageUrl?.trim()) lines.push(`- 页面: \`${pageUrl.trim()}\``);
    lines.push(`- 选择器: \`${element.selector}\``);
    if (element.componentName) lines.push(`- 组件: \`${element.componentName}\``);
    if (element.testId) lines.push(`- testID: \`${element.testId}\``);
    lines.push(`- 标签与尺寸: \`<${element.tagName}>\` · ${element.rect.width}×${element.rect.height}px (@ ${element.rect.x}, ${element.rect.y})`);
    if (element.textSnippet && element.textSnippet !== '[redacted]') {
        lines.push(`- 文本: "${element.textSnippet.replace(/"/g, "'")}"`);
    }

    const styleEntries = Object.entries(element.styles).filter(([, v]) => Boolean(v));
    if (styleEntries.length > 0) {
        const compactStyles = styleEntries.map(([k, v]) => `${k}: ${v}`).join('; ');
        lines.push(`- 关键样式: \`${compactStyles}\``);
    }

    if (element.outerHtmlSnippet?.trim()) {
        lines.push(`- HTML 片段:\n\`\`\`html\n${element.outerHtmlSnippet.trim()}\n\`\`\``);
    }

    const req = instruction?.trim();
    if (req) {
        lines.push('', `请基于以上定位修改该元素：${req}`);
    } else {
        lines.push('', '请基于以上元素定位帮我调整该 UI：');
    }
    return lines.join('\n');
}
