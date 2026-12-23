export const MAX_STARRED_SESSIONS = 500;
const MAX_SESSION_ID_LENGTH = 128;

/**
 * Deduplicates and caps persisted starred session IDs, preserving the most recent
 * additions when trimming to `MAX_STARRED_SESSIONS`.
 */
export function normalizeStarredSessionIds(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const id = item.trim();
        if (!id || id.length > MAX_SESSION_ID_LENGTH) continue;
        if (seen.has(id)) {
            const idx = out.indexOf(id);
            if (idx >= 0) out.splice(idx, 1);
        } else {
            seen.add(id);
        }
        out.push(id);
    }
    return out.length > MAX_STARRED_SESSIONS
        ? out.slice(out.length - MAX_STARRED_SESSIONS)
        : out;
}

export function isSessionStarred(
    sessionId: string,
    starredSessionIds: readonly string[] | null | undefined,
): boolean {
    if (!sessionId || !Array.isArray(starredSessionIds)) return false;
    return starredSessionIds.includes(sessionId);
}

export function toggleStarredSessionId(
    starredSessionIds: readonly string[] | null | undefined,
    sessionId: string,
): { next: string[]; starred: boolean } {
    const cleanId = sessionId.trim();
    const base = normalizeStarredSessionIds(starredSessionIds ?? []);
    if (!cleanId || cleanId.length > MAX_SESSION_ID_LENGTH) {
        return { next: base, starred: false };
    }
    if (base.includes(cleanId)) {
        return { next: base.filter((id) => id !== cleanId), starred: false };
    }
    const appended = [...base, cleanId];
    return {
        next: appended.length > MAX_STARRED_SESSIONS
            ? appended.slice(appended.length - MAX_STARRED_SESSIONS)
            : appended,
        starred: true,
    };
}

export function removeStarredSessionId(
    starredSessionIds: readonly string[] | null | undefined,
    sessionId: string,
): string[] | null {
    if (!sessionId || !Array.isArray(starredSessionIds) || !starredSessionIds.includes(sessionId)) {
        return null;
    }
    return starredSessionIds.filter((id) => id !== sessionId);
}

export interface StarredSessionCopy {
    starAction: string;
    unstarAction: string;
    starredToast: string;
    unstarredToast: string;
    starredBadge: string;
}

const COPY_BY_LOCALE: Record<string, StarredSessionCopy> = {
    'zh-Hans': {
        starAction: '收藏会话',
        unstarAction: '取消收藏',
        starredToast: '已收藏会话',
        unstarredToast: '已取消收藏',
        starredBadge: '已收藏',
    },
    'zh-SG': {
        starAction: '收藏会话',
        unstarAction: '取消收藏',
        starredToast: '已收藏会话',
        unstarredToast: '已取消收藏',
        starredBadge: '已收藏',
    },
    'zh-TW': {
        starAction: '收藏工作階段',
        unstarAction: '取消收藏',
        starredToast: '已收藏工作階段',
        unstarredToast: '已取消收藏',
        starredBadge: '已收藏',
    },
    'zh-HK': {
        starAction: '收藏對話',
        unstarAction: '取消收藏',
        starredToast: '已收藏對話',
        unstarredToast: '已取消收藏',
        starredBadge: '已收藏',
    },
    'zh-MO': {
        starAction: '收藏對話',
        unstarAction: '取消收藏',
        starredToast: '已收藏對話',
        unstarredToast: '已取消收藏',
        starredBadge: '已收藏',
    },
    en: {
        starAction: 'Star session',
        unstarAction: 'Remove star',
        starredToast: 'Session starred',
        unstarredToast: 'Removed from starred',
        starredBadge: 'Starred',
    },
    ja: {
        starAction: 'お気に入りに追加',
        unstarAction: 'お気に入りを解除',
        starredToast: 'お気に入りに追加しました',
        unstarredToast: 'お気に入りを解除しました',
        starredBadge: 'お気に入り',
    },
    de: {
        starAction: 'Sitzung markieren',
        unstarAction: 'Markierung entfernen',
        starredToast: 'Sitzung markiert',
        unstarredToast: 'Markierung entfernt',
        starredBadge: 'Markiert',
    },
    es: {
        starAction: 'Destacar sesión',
        unstarAction: 'Quitar destacado',
        starredToast: 'Sesión destacada',
        unstarredToast: 'Quitada de destacadas',
        starredBadge: 'Destacada',
    },
    fr: {
        starAction: 'Ajouter aux favoris',
        unstarAction: 'Retirer des favoris',
        starredToast: 'Session ajoutée aux favoris',
        unstarredToast: 'Retirée des favoris',
        starredBadge: 'Favori',
    },
    ru: {
        starAction: 'В избранное',
        unstarAction: 'Убрать из избранного',
        starredToast: 'Сессия добавлена в избранное',
        unstarredToast: 'Убрано из избранного',
        starredBadge: 'Избранное',
    },
};

export function getStarredSessionCopy(locale: string): StarredSessionCopy {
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
