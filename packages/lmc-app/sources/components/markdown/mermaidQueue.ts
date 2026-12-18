/**
 * Pure helpers that keep Mermaid v11 rendering deterministic on Web.
 *
 * Mermaid keeps global state (`initialize` config, a temporary render node in
 * `document.body`), so two diagrams rendering in the same tick used to collide:
 * `mermaid-${Date.now()}` handed both the same element id and concurrent
 * `initialize` calls overwrote each other's theme mid-render. Every render now
 * gets a monotonic id and runs through one module-level promise chain.
 */

/** Debounce applied to content updates after the first render (streaming partial diagrams). */
export const MERMAID_UPDATE_DEBOUNCE_MS = 120;

let nextMermaidRenderId = 0;

/** Monotonic, collision-free element id for one `mermaid.render` call. */
export function nextMermaidDiagramId(): string {
    nextMermaidRenderId += 1;
    return `mermaid-diag-${nextMermaidRenderId}`;
}

let mermaidRenderChain: Promise<unknown> = Promise.resolve();

/**
 * Run `task` only after every previously queued Mermaid render settles, so
 * `initialize` + `render` pairs never interleave. A failing task never breaks
 * the chain for the diagrams queued behind it.
 */
export function enqueueMermaidRender<T>(task: () => Promise<T> | T): Promise<T> {
    const run = mermaidRenderChain.then(() => task());
    mermaidRenderChain = run.then(() => undefined, () => undefined);
    return run;
}

/** Mermaid configuration shared by the inline renderer and native WebView. */
export function mermaidConfig(dark: boolean) {
    return {
        startOnLoad: false,
        securityLevel: 'strict' as const,
        maxTextSize: 50_000,
        maxEdges: 500,
        secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges'],
        theme: dark ? 'dark' : 'default',
    };
}

/**
 * Remove the temporary / error nodes Mermaid leaves in `document.body` when a
 * parse fails (`#d<id>` wrapper and `#<id>` svg), so broken bomb icons never leak.
 */
export function cleanupMermaidArtifacts(id: string, doc: { getElementById(id: string): { remove(): void } | null } | undefined = typeof document !== 'undefined' ? document : undefined): number {
    if (!doc || typeof doc.getElementById !== 'function') return 0;
    let removed = 0;
    for (const candidate of [`d${id}`, id]) {
        const node = doc.getElementById(candidate);
        if (node && typeof node.remove === 'function') {
            node.remove();
            removed += 1;
        }
    }
    return removed;
}

export interface MermaidLike {
    initialize?: (config: Record<string, unknown>) => void;
    render?: (id: string, text: string) => Promise<{ svg: string }>;
}

/**
 * Serialize one full `initialize` + `render` pair. Failures clean up the
 * orphaned DOM nodes before rethrowing.
 */
export function renderMermaidSerialized(mermaid: MermaidLike, content: string, dark: boolean): Promise<string> {
    return enqueueMermaidRender(async () => {
        const id = nextMermaidDiagramId();
        try {
            mermaid.initialize?.(mermaidConfig(dark));
            if (!mermaid.render) throw new Error('Mermaid render API unavailable');
            const { svg } = await mermaid.render(id, content);
            return svg;
        } catch (error) {
            cleanupMermaidArtifacts(id);
            throw error;
        }
    });
}

/**
 * Per-component generation tracker: a render result is applied only when no
 * newer render started since, so a slow stale parse error can never overwrite
 * a completed diagram while content is still streaming in.
 */
export function createRenderGeneration() {
    let current = 0;
    return {
        next(): number {
            current += 1;
            return current;
        },
        isCurrent(generation: number): boolean {
            return generation === current;
        },
        invalidate(): void {
            current += 1;
        },
    };
}

/** Clamp a fullscreen preview zoom level to the supported 50%–400% range. */
export function clampMermaidZoom(scale: number): number {
    if (!Number.isFinite(scale)) return 1;
    return Math.max(0.5, Math.min(4, scale));
}
