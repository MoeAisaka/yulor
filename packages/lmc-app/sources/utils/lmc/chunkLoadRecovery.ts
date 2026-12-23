import { getCurrentLanguage, isChineseLanguage, t } from '@/text';

const STALE_CHUNK_RE = /Loading module .* failed|Loading chunk [\w-]+ failed|ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

/** Returns true when a dynamic import failed because a newer web bundle replaced an old hashed chunk. */
export function isStaleChunkLoadError(error: unknown): boolean {
    if (!error) return false;
    const message = error instanceof Error
        ? `${error.name} ${error.message}`
        : typeof error === 'string'
            ? error
            : typeof (error as { message?: unknown }).message === 'string'
                ? String((error as { message: string }).message)
                : '';
    return STALE_CHUNK_RE.test(message);
}

function isWebRuntime(): boolean {
    const loc = (globalThis as { location?: { reload?: unknown } }).location;
    return typeof loc?.reload === 'function';
}

/** Reloads the current web tab to pick up freshly deployed hashed JS bundles. */
export function reloadForFreshBundle(): void {
    const loc = (globalThis as { location?: { reload?: () => void } }).location;
    if (typeof loc?.reload === 'function') {
        loc.reload();
    }
}

function detectChinese(): boolean {
    try {
        return typeof isChineseLanguage === 'function'
            ? isChineseLanguage(typeof getCurrentLanguage === 'function' ? getCurrentLanguage() : 'en')
            : false;
    } catch {
        return false;
    }
}

export function staleChunkCopy(zh = detectChinese()): {
    title: string;
    body: string;
    reload: string;
    toast: string;
} {
    if (zh) {
        return {
            title: '发现 Yulor 新版本',
            body: '当前页面仍停留在旧版本，部分按需加载组件已更新。刷新页面后即可恢复正常使用。',
            reload: '立即刷新',
            toast: '页面已发布新版本，请刷新页面后重试',
        };
    }
    return {
        title: 'New Yulor version available',
        body: 'This tab is still on an older version and a lazy-loaded module has been replaced. Refresh the page to continue.',
        reload: 'Refresh now',
        toast: 'A new Yulor version is available. Refresh the page and try again.',
    };
}

type AlertLike = (
    title: string,
    message?: string,
    buttons?: Array<{ text: string; style?: 'default' | 'cancel' | 'destructive'; onPress?: () => void }>,
) => void;

/**
 * If `error` looks like a stale web chunk load failure, invokes `alertFn` with a friendly
 * one-click reload prompt and returns `true`; otherwise returns `false`.
 */
export function handleStaleChunkError(error: unknown, alertFn: AlertLike): boolean {
    if (!isWebRuntime() || !isStaleChunkLoadError(error)) return false;
    const copy = staleChunkCopy();
    alertFn(copy.title, copy.body, [
        { text: t('common.cancel'), style: 'cancel' },
        { text: copy.reload, onPress: reloadForFreshBundle },
    ]);
    return true;
}
