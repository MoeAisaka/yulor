import type { Session } from '@/sync/storageTypes';
import { compareSessionCreation, compareStableIds } from '@/sync/sessionOrder';
import { getSessionActivityAt } from '@/utils/sessionActivity';

export type SessionListSortMode = 'manual' | 'recent' | 'newest' | 'oldest';

export const DEFAULT_SESSION_LIST_SORT_MODE: SessionListSortMode = 'manual';

export const SESSION_LIST_SORT_MODES: readonly SessionListSortMode[] = [
    'recent',
    'newest',
    'oldest',
    'manual',
] as const;

export function isSessionListSortMode(value: unknown): value is SessionListSortMode {
    return value === 'manual' || value === 'recent' || value === 'newest' || value === 'oldest';
}

export function compareSessionsBySortMode(
    a: Session,
    b: Session,
    mode: SessionListSortMode,
): number {
    if (mode === 'recent') {
        const diff = getSessionActivityAt(b) - getSessionActivityAt(a);
        if (diff !== 0) return diff;
        const createdDiff = b.createdAt - a.createdAt;
        if (createdDiff !== 0) return createdDiff;
        return compareStableIds(a.id, b.id);
    }
    if (mode === 'newest') {
        const createdDiff = b.createdAt - a.createdAt;
        if (createdDiff !== 0) return createdDiff;
        return compareStableIds(a.id, b.id);
    }
    return compareSessionCreation(a, b);
}

export function sortSessionsByMode(
    sessions: readonly Session[],
    mode: SessionListSortMode,
): Session[] {
    return [...sessions].sort((a, b) => compareSessionsBySortMode(a, b, mode));
}

export interface SessionListSortCopy {
    recent: string;
    newest: string;
    oldest: string;
    manual: string;
    manualTag: string;
    sortTooltip: string;
    sortActiveTooltip: (label: string) => string;
    closeMenu: string;
}

const SORT_COPY_BY_LOCALE: Record<string, SessionListSortCopy> = {
    'zh-Hans': {
        recent: '最近活跃',
        newest: '最新创建',
        oldest: '最早创建',
        manual: '默认顺序',
        manualTag: '可拖拽',
        sortTooltip: '排序会话',
        sortActiveTooltip: (label) => `排序：${label}`,
        closeMenu: '关闭排序菜单',
    },
    'zh-SG': {
        recent: '最近活跃',
        newest: '最新创建',
        oldest: '最早创建',
        manual: '默认顺序',
        manualTag: '可拖拽',
        sortTooltip: '排序会话',
        sortActiveTooltip: (label) => `排序：${label}`,
        closeMenu: '关闭排序菜单',
    },
    'zh-TW': {
        recent: '最近活躍',
        newest: '最新建立',
        oldest: '最早建立',
        manual: '預設順序',
        manualTag: '可拖曳',
        sortTooltip: '排序工作階段',
        sortActiveTooltip: (label) => `排序：${label}`,
        closeMenu: '關閉排序選單',
    },
    'zh-HK': {
        recent: '最近活躍',
        newest: '最新建立',
        oldest: '最早建立',
        manual: '預設順序',
        manualTag: '可拖曳',
        sortTooltip: '排序對話',
        sortActiveTooltip: (label) => `排序：${label}`,
        closeMenu: '關閉排序選單',
    },
    'zh-MO': {
        recent: '最近活躍',
        newest: '最新建立',
        oldest: '最早建立',
        manual: '預設順序',
        manualTag: '可拖曳',
        sortTooltip: '排序對話',
        sortActiveTooltip: (label) => `排序：${label}`,
        closeMenu: '關閉排序選單',
    },
    en: {
        recent: 'Recently active',
        newest: 'Newest first',
        oldest: 'Oldest first',
        manual: 'Default order',
        manualTag: 'Drag',
        sortTooltip: 'Sort sessions',
        sortActiveTooltip: (label) => `Sort: ${label}`,
        closeMenu: 'Close sort menu',
    },
    ja: {
        recent: '最近のアクティビティ',
        newest: '作成が新しい順',
        oldest: '作成が古い順',
        manual: 'デフォルト順',
        manualTag: 'ドラッグ可',
        sortTooltip: 'セッションを並び替え',
        sortActiveTooltip: (label) => `並び替え: ${label}`,
        closeMenu: '並び替えメニューを閉じる',
    },
    de: {
        recent: 'Zuletzt aktiv',
        newest: 'Neueste zuerst',
        oldest: 'Älteste zuerst',
        manual: 'Standardreihenfolge',
        manualTag: 'Ziehbar',
        sortTooltip: 'Sitzungen sortieren',
        sortActiveTooltip: (label) => `Sortierung: ${label}`,
        closeMenu: 'Sortiermenü schließen',
    },
    es: {
        recent: 'Actividad reciente',
        newest: 'Más recientes',
        oldest: 'Más antiguas',
        manual: 'Orden predeterminado',
        manualTag: 'Manual',
        sortTooltip: 'Ordenar sesiones',
        sortActiveTooltip: (label) => `Orden: ${label}`,
        closeMenu: 'Cerrar menú de orden',
    },
    fr: {
        recent: 'Activité récente',
        newest: 'Plus récentes',
        oldest: 'Plus anciennes',
        manual: 'Ordre par défaut',
        manualTag: 'Manuel',
        sortTooltip: 'Trier les sessions',
        sortActiveTooltip: (label) => `Tri : ${label}`,
        closeMenu: 'Fermer le menu de tri',
    },
    ru: {
        recent: 'Недавние',
        newest: 'Сначала новые',
        oldest: 'Сначала старые',
        manual: 'По умолчанию',
        manualTag: 'Вручную',
        sortTooltip: 'Сортировка сессий',
        sortActiveTooltip: (label) => `Сортировка: ${label}`,
        closeMenu: 'Закрыть меню сортировки',
    },
};

export function getSessionListSortCopy(locale: string): SessionListSortCopy {
    if (locale in SORT_COPY_BY_LOCALE) return SORT_COPY_BY_LOCALE[locale];
    const lower = locale.toLowerCase();
    if (lower.startsWith('zh-tw') || lower.startsWith('zh-hant')) return SORT_COPY_BY_LOCALE['zh-TW'];
    if (lower.startsWith('zh-hk')) return SORT_COPY_BY_LOCALE['zh-HK'];
    if (lower.startsWith('zh-mo')) return SORT_COPY_BY_LOCALE['zh-MO'];
    if (lower.startsWith('zh-sg')) return SORT_COPY_BY_LOCALE['zh-SG'];
    if (lower.startsWith('zh')) return SORT_COPY_BY_LOCALE['zh-Hans'];
    const base = lower.split('-')[0];
    if (base in SORT_COPY_BY_LOCALE) return SORT_COPY_BY_LOCALE[base];
    return SORT_COPY_BY_LOCALE.en;
}

export function getSessionListSortLabel(mode: SessionListSortMode, copy: SessionListSortCopy): string {
    return copy[mode];
}
