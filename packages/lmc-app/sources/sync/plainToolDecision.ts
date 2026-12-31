/** Fields that say no more than yes or no to the one request they name. */
const PLAIN_FIELDS = new Set(['id', 'approved', 'decision', 'reason']);

/**
 * Whether an answer to a tool request settles that request alone. Someone who may only decide
 * single requests cannot change the mode, allow a tool for later, or rewrite what it was asked.
 */
export function isPlainToolDecision(params: unknown): boolean {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return false;
    const answer = params as Record<string, unknown>;
    // The callers name every field; one left undefined is not sent.
    if (Object.keys(answer).some((key) => answer[key] !== undefined && !PLAIN_FIELDS.has(key))) return false;
    if (typeof answer.id !== 'string' || !answer.id || typeof answer.approved !== 'boolean') return false;
    if (answer.reason !== undefined && (answer.approved || typeof answer.reason !== 'string')) return false;
    return answer.decision === undefined || (answer.approved ? answer.decision === 'approved' : answer.decision === 'denied' || answer.decision === 'abort');
}
