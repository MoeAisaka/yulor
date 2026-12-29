/**
 * Background execution sessions spawned for team Digital Specialists run under the
 * cluster host admin's account with `metadata.specialist` stamped by the runner.
 * Hide them from personal daily sidebars, stage rails, recent lists, quick pickers,
 * and personal unread/completion alerts; users inspect or take over runs via
 * Automation Hub → Digital Specialists Ledger (`/session/:id` remains directly reachable).
 */
export function isHiddenSpecialistSession(
    session: { metadata?: { specialist?: unknown } | null } | null | undefined,
): boolean {
    const spec = session?.metadata?.specialist as { specialistId?: unknown; runId?: unknown } | null | undefined;
    if (!spec || typeof spec !== 'object') return false;
    return (typeof spec.specialistId === 'string' && spec.specialistId.trim().length > 0)
        || (typeof spec.runId === 'string' && spec.runId.trim().length > 0);
}
