/** Which of the last three calendar days a session was active on, in the viewer's own time zone. */
export type SessionRecency = 'today' | 'yesterday' | 'day_before';

/** Clocks on two machines rarely agree to the second; further ahead than this is a wrong clock. */
const FUTURE_SKEW_MS = 5 * 60_000;
const BUCKETS: readonly SessionRecency[] = ['today', 'yesterday', 'day_before'];

/** The local calendar day as a whole number, so a 23 or 25 hour day still counts as one. */
export function localDayNumber(at: number): number {
    const date = new Date(at);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

/** `null` for anything older, for a missing time, and for one that lies in the future. */
export function resolveSessionRecency(activityAtMs: number | null | undefined, nowMs: number): SessionRecency | null {
    if (typeof activityAtMs !== 'number' || !Number.isFinite(activityAtMs) || activityAtMs <= 0 || !Number.isFinite(nowMs)) return null;
    if (activityAtMs > nowMs + FUTURE_SKEW_MS) return null;
    // A clock slightly ahead can put "just now" past midnight; it is still today.
    const days = localDayNumber(nowMs) - localDayNumber(Math.min(activityAtMs, nowMs));
    return BUCKETS[days] ?? null;
}

type RecencyCopy = Record<SessionRecency, string>;

const ZH: RecencyCopy = { today: '今天', yesterday: '昨天', day_before: '前天' };
const EN: RecencyCopy = { today: 'Today', yesterday: 'Yesterday', day_before: '2d ago' };
const COPY: Record<string, RecencyCopy> = {
    ja: { today: '今日', yesterday: '昨日', day_before: '一昨日' },
    de: { today: 'Heute', yesterday: 'Gestern', day_before: 'Vorgestern' },
    es: { today: 'Hoy', yesterday: 'Ayer', day_before: 'Anteayer' },
    fr: { today: 'Aujourd’hui', yesterday: 'Hier', day_before: 'Avant-hier' },
    ru: { today: 'Сегодня', yesterday: 'Вчера', day_before: 'Позавчера' },
};

export function getSessionRecencyCopy(language: string | null | undefined): RecencyCopy {
    const code = String(language ?? '').toLowerCase();
    return code.startsWith('zh') ? ZH : COPY[code.split('-')[0]] ?? EN;
}
