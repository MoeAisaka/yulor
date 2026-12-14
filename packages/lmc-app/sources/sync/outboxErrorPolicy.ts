export type OutboxHttpErrorAction = 'auto_resume' | 'retry' | 'drop_permanent';

export const OUTBOX_AUTO_RESUME_COOLDOWN_MS = 15_000;
export const OUTBOX_POST_RESUME_RETRY_DELAYS_MS = [400, 800, 1200, 1600, 2000] as const;

export function classifyOutboxHttpError(params: {
    status: number;
    code?: string;
    canAutoResumeSharedDevice: boolean;
}): OutboxHttpErrorAction {
    const { status, code, canAutoResumeSharedDevice } = params;

    // 409 session_offline: the runner disconnected while the UI still thought it was active.
    // Shared-device member sessions can self-heal via POST /v1/lmc/runtime/:id/resume.
    if (status === 409 && code === 'session_offline') {
        return canAutoResumeSharedDevice ? 'auto_resume' : 'drop_permanent';
    }

    // 409 session_draining: an in-flight turn on a revoked host is finishing before automatic drain;
    // keep retrying until drain completes and routes onto the new authorized device.
    if (status === 409 && code === 'session_draining') {
        return 'retry';
    }

    // Transient / auth-refreshable / rate-limited / server errors stay retryable.
    if (status === 401 || status === 408 || status === 429 || status >= 500) {
        return 'retry';
    }

    // All other 4xx errors (400, 403, 404, 409 agent_upgrade_required, 413, 422, etc.)
    // are non-retryable and must NOT trigger an infinite outbox retry loop.
    if (status >= 400 && status < 500) {
        return 'drop_permanent';
    }

    return 'retry';
}

export function canAttemptOutboxAutoResume(
    lastAttemptAt: number | undefined,
    now: number,
    cooldownMs = OUTBOX_AUTO_RESUME_COOLDOWN_MS,
): boolean {
    return lastAttemptAt === undefined || now - lastAttemptAt >= cooldownMs;
}

export function collectRecoverableOutboxDraft(
    items: ReadonlyArray<{ draftText?: string }>,
): string | null {
    const texts = items
        .map((item) => item.draftText?.trim())
        .filter((text): text is string => Boolean(text));
    return texts.length > 0 ? texts.join('\n') : null;
}
