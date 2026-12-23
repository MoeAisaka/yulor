import type { Session } from '@/sync/storageTypes';
import { resolveSessionState } from '@/sync/sessionState';

export type SessionStatusFilter = 'all' | 'starred' | 'ready' | 'attention' | 'working';

export const SESSION_STATUS_FILTERS: readonly SessionStatusFilter[] = [
    'all',
    'starred',
    'ready',
    'attention',
    'working',
] as const;

export type SessionFilterBucket = Exclude<SessionStatusFilter, 'all' | 'starred'> | 'offline';

export interface SessionStatusFilterContext {
    unreadIds: ReadonlySet<string>;
    workingHubIds: ReadonlySet<string>;
    starredIds?: ReadonlySet<string>;
}

/**
 * Classifies a session into the exact live status bucket shown in the sidebar filter:
 * attention (permission/input required) > working (thinking or Hub with active workers)
 * > ready (online idle or unread finished reply) > offline.
 */
export function resolveSessionFilterBucket(
    session: Session,
    ctx: SessionStatusFilterContext,
): SessionFilterBucket {
    const isOnline = session.presence === 'online';
    const state = resolveSessionState({
        agentState: session.agentState,
        thinking: session.thinking,
        isOnline,
    });
    if (state === 'permission_required' || state === 'input_required') return 'attention';
    if (ctx.workingHubIds.has(session.id) || state === 'thinking') return 'working';
    if (state === 'waiting' || ctx.unreadIds.has(session.id)) return 'ready';
    return 'offline';
}

export function matchesSessionStatusFilter(
    session: Session,
    filter: SessionStatusFilter,
    ctx: SessionStatusFilterContext,
): boolean {
    if (filter === 'all') return true;
    if (filter === 'starred') return Boolean(ctx.starredIds?.has(session.id));
    return resolveSessionFilterBucket(session, ctx) === filter;
}

export type SessionStatusFilterCounts = Record<SessionStatusFilter, number>;

/**
 * Counts visible sessions per status bucket. Active buckets ignore archived
 * sessions, while `starred` spans both active and archived sessions so users
 * never lose starred conversations after archiving.
 */
export function countSessionsByStatusFilter(
    sessions: readonly Session[],
    opts: SessionStatusFilterContext & { isArchived: (session: Session) => boolean },
): SessionStatusFilterCounts {
    const counts: SessionStatusFilterCounts = {
        all: 0,
        starred: 0,
        ready: 0,
        attention: 0,
        working: 0,
    };
    for (const session of sessions) {
        if (opts.starredIds?.has(session.id)) {
            counts.starred += 1;
        }
        if (opts.isArchived(session)) continue;
        counts.all += 1;
        const bucket = resolveSessionFilterBucket(session, opts);
        if (bucket !== 'offline') {
            counts[bucket] += 1;
        }
    }
    return counts;
}

export interface PopoverAnchorRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export interface PopoverSize {
    width: number;
    height: number;
}

export interface PopoverViewport {
    width: number;
    height: number;
}

/**
 * Places the status filter popover below the trigger button (flipping above when
 * space below is insufficient) and clamps horizontally inside the viewport so it
 * is never clipped on narrow drawers or edge-aligned sidebars.
 */
export function computeFilterPopoverPosition(
    anchor: PopoverAnchorRect,
    menuSize: PopoverSize,
    viewport: PopoverViewport,
    opts?: { margin?: number; gap?: number },
): { left: number; top: number } {
    const margin = opts?.margin ?? 10;
    const gap = opts?.gap ?? 6;
    const maxLeft = Math.max(margin, viewport.width - menuSize.width - margin);
    // Align the popover slightly past the trigger's left edge like desktop menus,
    // while clamping cleanly inside the viewport on narrow/mobile surfaces.
    const preferredLeft = anchor.left - 12;
    const left = Math.min(Math.max(preferredLeft, margin), maxLeft);

    const spaceBelow = viewport.height - anchor.bottom - margin;
    const spaceAbove = anchor.top - margin;
    let top: number;
    if (spaceBelow >= menuSize.height + gap || spaceBelow >= spaceAbove) {
        top = anchor.bottom + gap;
    } else {
        top = anchor.top - menuSize.height - gap;
    }
    const maxTop = Math.max(margin, viewport.height - menuSize.height - margin);
    top = Math.min(Math.max(top, margin), maxTop);

    return { left: Math.round(left), top: Math.round(top) };
}

export interface SessionStatusFilterCopy {
    all: string;
    starred: string;
    ready: string;
    attention: string;
    working: string;
    filterTooltip: string;
    clearFilter: string;
    closeMenu: string;
    showAll: string;
    emptyForFilter: (label: string) => string;
}

const COPY_BY_LOCALE: Record<string, SessionStatusFilterCopy> = {
    'zh-Hans': {
        all: '全部',
        starred: '已收藏',
        ready: '准备就绪',
        attention: '需要注意',
        working: '进行中',
        filterTooltip: '按状态筛选会话',
        clearFilter: '清除筛选',
        closeMenu: '关闭筛选菜单',
        showAll: '查看全部',
        emptyForFilter: (label) => `暂无「${label}」的会话`,
    },
    'zh-SG': {
        all: '全部',
        starred: '已收藏',
        ready: '准备就绪',
        attention: '需要注意',
        working: '进行中',
        filterTooltip: '按状态筛选会话',
        clearFilter: '清除筛选',
        closeMenu: '关闭筛选菜单',
        showAll: '查看全部',
        emptyForFilter: (label) => `暂无「${label}」的会话`,
    },
    'zh-TW': {
        all: '全部',
        starred: '已收藏',
        ready: '準備就緒',
        attention: '需要注意',
        working: '進行中',
        filterTooltip: '依狀態篩選工作階段',
        clearFilter: '清除篩選',
        closeMenu: '關閉篩選選單',
        showAll: '檢視全部',
        emptyForFilter: (label) => `目前沒有「${label}」的工作階段`,
    },
    'zh-HK': {
        all: '全部',
        starred: '已收藏',
        ready: '準備就緒',
        attention: '需要注意',
        working: '進行中',
        filterTooltip: '按狀態篩選對話',
        clearFilter: '清除篩選',
        closeMenu: '關閉篩選選單',
        showAll: '查看全部',
        emptyForFilter: (label) => `暫時沒有「${label}」的對話`,
    },
    'zh-MO': {
        all: '全部',
        starred: '已收藏',
        ready: '準備就緒',
        attention: '需要注意',
        working: '進行中',
        filterTooltip: '按狀態篩選對話',
        clearFilter: '清除篩選',
        closeMenu: '關閉篩選選單',
        showAll: '查看全部',
        emptyForFilter: (label) => `暫時沒有「${label}」的對話`,
    },
    en: {
        all: 'All',
        starred: 'Starred',
        ready: 'Ready',
        attention: 'Needs attention',
        working: 'In progress',
        filterTooltip: 'Filter sessions by status',
        clearFilter: 'Clear filter',
        closeMenu: 'Close filter menu',
        showAll: 'Show all',
        emptyForFilter: (label) => `No "${label}" sessions`,
    },
    ja: {
        all: 'すべて',
        starred: 'お気に入り',
        ready: '準備完了',
        attention: '要注意',
        working: '進行中',
        filterTooltip: 'ステータスでセッションを絞り込む',
        clearFilter: '絞り込みを解除',
        closeMenu: 'フィルターメニューを閉じる',
        showAll: 'すべて表示',
        emptyForFilter: (label) => `「${label}」のセッションはありません`,
    },
    de: {
        all: 'Alle',
        starred: 'Markiert',
        ready: 'Bereit',
        attention: 'Achtung erforderlich',
        working: 'In Bearbeitung',
        filterTooltip: 'Sitzungen nach Status filtern',
        clearFilter: 'Filter zurücksetzen',
        closeMenu: 'Filtermenü schließen',
        showAll: 'Alle anzeigen',
        emptyForFilter: (label) => `Keine Sitzungen mit Status „${label}“`,
    },
    es: {
        all: 'Todas',
        starred: 'Destacadas',
        ready: 'Listas',
        attention: 'Requieren atención',
        working: 'En curso',
        filterTooltip: 'Filtrar sesiones por estado',
        clearFilter: 'Limpiar filtro',
        closeMenu: 'Cerrar menú de filtro',
        showAll: 'Ver todas',
        emptyForFilter: (label) => `No hay sesiones en "${label}"`,
    },
    fr: {
        all: 'Toutes',
        starred: 'Favoris',
        ready: 'Prêtes',
        attention: 'Attention requise',
        working: 'En cours',
        filterTooltip: 'Filtrer les sessions par statut',
        clearFilter: 'Effacer le filtre',
        closeMenu: 'Fermer le menu de filtre',
        showAll: 'Tout afficher',
        emptyForFilter: (label) => `Aucune session « ${label} »`,
    },
    ru: {
        all: 'Все',
        starred: 'Избранные',
        ready: 'Готовы',
        attention: 'Требуют внимания',
        working: 'В работе',
        filterTooltip: 'Фильтр сессий по статусу',
        clearFilter: 'Сбросить фильтр',
        closeMenu: 'Закрыть меню фильтра',
        showAll: 'Показать все',
        emptyForFilter: (label) => `Нет сессий со статусом «${label}»`,
    },
};

export function getSessionStatusFilterCopy(locale: string): SessionStatusFilterCopy {
    if (locale in COPY_BY_LOCALE) return COPY_BY_LOCALE[locale];
    const lower = locale.toLowerCase();
    if (lower.startsWith('zh-tw') || lower.startsWith('zh-hant')) return COPY_BY_LOCALE['zh-TW'];
    if (lower.startsWith('zh-hk')) return COPY_BY_LOCALE['zh-HK'];
    if (lower.startsWith('zh-mo')) return COPY_BY_LOCALE['zh-MO'];
    if (lower.startsWith('zh-sg')) return COPY_BY_LOCALE['zh-SG'];
    if (lower.startsWith('zh')) return COPY_BY_LOCALE['zh-Hans'];
    const base = lower.split('-')[0];
    if (base in COPY_BY_LOCALE) return COPY_BY_LOCALE[base];
    return COPY_BY_LOCALE.en;
}

export function getSessionStatusFilterLabel(filter: SessionStatusFilter, copy: SessionStatusFilterCopy): string {
    return copy[filter];
}
