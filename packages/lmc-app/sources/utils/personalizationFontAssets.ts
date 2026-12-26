import type { AssetFont } from '@/sync/personalizationFonts';

export type UIFontLoadStatus = 'ready' | 'original' | 'fallback';

const pending = new Map<string, Promise<void>>();
const resolvedStatus = new Map<AssetFont, UIFontLoadStatus>();

export function getLoadedUIFontStatus(font: AssetFont): UIFontLoadStatus | null {
    return resolvedStatus.get(font) ?? null;
}

/** Raised when a font file that was once missing ships: some servers answered that 404 as immutable for a year. */
const FONT_REVISION = 3;

function loadStylesheet(name: string, version = 'v1') {
    const url = `/fonts/personalization-${version}/${name}.css?r=${FONT_REVISION}`;
    const existing = pending.get(url);
    if (existing) return existing;
    const promise = new Promise<void>((resolve, reject) => {
        if (document.head.querySelector(`link[rel="stylesheet"][href="${url}"]`)) {
            resolve();
            return;
        }
        const link = document.createElement('link');
        link.rel = 'stylesheet'; link.href = url;
        link.onload = () => resolve();
        link.onerror = () => { pending.delete(url); link.remove(); reject(new Error('Font stylesheet unavailable')); };
        document.head.appendChild(link);
    });
    pending.set(url, promise);
    return promise;
}

/** How long a missing font file is taken at its word before another request. */
const RETRY_MISSING_MS = 5 * 60_000;
const missingAt = new Map<AssetFont, number>();

/** Choosing a font by hand is a reason to ask again now, whatever the last answer was. */
export function clearUIFontRetryCooldown(font: AssetFont): void {
    missingAt.delete(font);
    if (resolvedStatus.get(font) === 'fallback') resolvedStatus.delete(font);
}

/**
 * Selected fonts load from this site only; default users download no new fonts.
 * The optional files are not part of every build: without them the stack behind
 * the chosen family is already readable, so this answers `fallback`, never rejects.
 */
export async function loadUIFont(font: AssetFont): Promise<UIFontLoadStatus> {
    const cached = resolvedStatus.get(font);
    if (cached) return cached;
    if (Date.now() - (missingAt.get(font) ?? -Infinity) < RETRY_MISSING_MS) return 'fallback';
    try {
        return await loadFontFiles(font);
    } catch {
        missingAt.set(font, Date.now());
        return 'fallback';
    }
}

async function loadFontFiles(font: AssetFont): Promise<UIFontLoadStatus> {

    const added = {
        misans: { family: 'LMC MiSans', sample: '中文阅读 Aa', weights: ['400', '600'], italic: false },
        wenkai: { family: 'LMC WenKai', sample: '中文阅读 Aa', weights: ['400', '500'], italic: false },
        newsreader: { family: 'LMC Newsreader', sample: 'Reading Aa', weights: ['400', '600'], italic: true },
        sourceSerif: { family: 'LMC Source Serif', sample: 'Reading Aa', weights: ['400', '600'], italic: true },
        sarasa: { family: 'LMC Sarasa Mono', sample: '代码 Aa 01', weights: ['400', '600'], italic: true },
        jetbrains: { family: 'LMC JetBrains Mono', sample: 'Code Aa 01', weights: ['400', '600'], italic: true },
    } as const;
    if (font in added) {
        const spec = added[font as keyof typeof added];
        const companion = font === 'newsreader' || font === 'sourceSerif' || font === 'wenkai' ? 'songti'
            : font === 'jetbrains' ? 'sarasa' : null;
        await Promise.all([
            loadStylesheet(font, 'v2'),
            ...(companion ? [loadStylesheet(companion, companion === 'songti' ? 'v1' : 'v2')] : []),
        ]);
        const companionFamily = companion === 'songti' ? 'LMC Songti' : 'LMC Sarasa Mono';
        const loads: Promise<unknown>[] = spec.weights.map((weight) =>
            document.fonts.load(`${weight} 16px "${spec.family}"`, spec.sample),
        );
        if (spec.italic) {
            loads.push(document.fonts.load(`italic 400 16px "${spec.family}"`, spec.sample));
        }
        if (companion) {
            loads.push(
                document.fonts.load(`400 16px "${companionFamily}"`, '中文阅读'),
                document.fonts.load(`600 16px "${companionFamily}"`, '中文阅读'),
            );
        }
        await Promise.all(loads);
        resolvedStatus.set(font, 'ready');
        return 'ready';
    }
    if (font === 'songti' || font === 'magazine' || font === 'claude') {
        await loadStylesheet('songti');
        if (font === 'magazine') {
            await loadStylesheet('magazine');
            await Promise.all([
                document.fonts.load('400 16px "LMC Magazine"', '杂志阅读 Aa'),
                document.fonts.load('400 16px "LMC Songti"', '中文阅读'),
                document.fonts.load('600 16px "LMC Songti"', '中文阅读'),
            ]);
        } else if (font === 'claude') {
            await loadStylesheet('claude-local');
            try {
                const faces = await document.fonts.load('400 16px "LMC Claude Serif"', 'Aa');
                if (faces.some(face => face.status === 'loaded')) {
                    await Promise.all([
                        document.fonts.load('600 16px "LMC Claude Serif"', 'Aa').catch(() => {}),
                        document.fonts.load('italic 400 16px "LMC Claude Serif"', 'Aa').catch(() => {}),
                        document.fonts.load('400 16px "LMC Songti"', '中文阅读'),
                        document.fonts.load('600 16px "LMC Songti"', '中文阅读'),
                    ]);
                    resolvedStatus.set(font, 'original');
                    return 'original';
                }
            } catch { /* Local font missing: use the disclosed fallback. */ }
            await Promise.all([
                document.fonts.load('400 16px "LMC Songti"', '中文阅读'),
                document.fonts.load('600 16px "LMC Songti"', '中文阅读'),
            ]);
            resolvedStatus.set(font, 'fallback');
            return 'fallback';
        } else {
            await Promise.all([
                document.fonts.load('400 16px "LMC Songti"', '宋体阅读 Aa'),
                document.fonts.load('600 16px "LMC Songti"', '宋体阅读 Aa'),
            ]);
        }
    }
    resolvedStatus.set(font, 'ready');
    return 'ready';
}
