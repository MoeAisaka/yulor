import type { SendOutcome } from './sync';

/** Only server acceptance releases a blocked question. A queued message is
 * still owned by the outbox, so do not copy it back into the draft either. */
export async function finishComposerSend<T>(
    outcome: SendOutcome, restore: () => void, forms: readonly T[], dismiss: (form: T) => Promise<unknown>,
): Promise<boolean> {
    if (outcome !== 'sent') {
        if (outcome !== 'queued') restore();
        return false;
    }
    const results = await Promise.allSettled(forms.map(async form => dismiss(form)));
    for (const result of results) {
        if (result.status === 'rejected') console.error('Failed to dismiss an agent question:', result.reason);
    }
    return true;
}
