/**
 * Executive confidential session isolation primitives.
 *
 * Confidential sessions carry two synchronized, server-enforced markers:
 * 1. Non-sensitive DB tag prefix `exec-conf:` (`Session.tag`), allowing O(1) indexed
 *    filtering across share, transcript, liaison, recap, and search queries without
 *    decrypting every session row.
 * 2. Immutable encrypted metadata marker `metadata.confidential = { mode: 'executive' }`,
 *    which `sessionUpdateHandler` refuses to strip or downgrade for every role (including admin)
 *    and which host CLIs inspect to disable shared memory writes and clean up local transcripts.
 */

import { randomUUID } from 'node:crypto';

export const CONFIDENTIAL_SESSION_TAG_PREFIX = 'exec-conf:';

export type SharedRunConfidentialContext = { mode: 'executive' };

export function createConfidentialSessionTag(): string {
    return `${CONFIDENTIAL_SESSION_TAG_PREFIX}${randomUUID()}`;
}

export function isConfidentialSessionTag(tag: string | null | undefined): boolean {
    return typeof tag === 'string' && tag.startsWith(CONFIDENTIAL_SESSION_TAG_PREFIX);
}

/** Reads the immutable confidential marker back from decrypted session metadata. */
export function confidentialScopeFromSessionMetadata(meta: unknown): { confidential: true } | undefined {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
    const marker = (meta as Record<string, unknown>).confidential;
    if (marker === true) return { confidential: true };
    if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return undefined;
    return (marker as Record<string, unknown>).mode === 'executive' ? { confidential: true } : undefined;
}

export function isConfidentialSession(input: {
    tag?: string | null;
    metadata?: unknown;
}): boolean {
    if (isConfidentialSessionTag(input.tag)) return true;
    return confidentialScopeFromSessionMetadata(input.metadata)?.confidential === true;
}
