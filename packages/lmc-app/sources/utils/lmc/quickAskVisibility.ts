/**
 * Pre-warmed Reading Room Quick Ask sessions start idle in the background (`seq === 0`)
 * before the user ever asks a question. Hide them across every session list, count, and
 * picker until the first real message arrives (`seq > 0`).
 */
export function isHiddenPrewarmedQuickAskSession(
    session: { seq?: number; metadata?: Record<string, unknown> | null } | null | undefined,
): boolean {
    if (!session) return false;
    return (session.metadata?.loungeQuickAsk as { mode?: unknown } | null | undefined)?.mode === 'quick_ask'
        && (session.seq ?? 0) === 0;
}
