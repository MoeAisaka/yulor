import type { Prisma } from '@/generated/client';
import { foldUsernameForUniqueness } from '../auth';
import { memberPolicyStore } from './memberPolicies';
import { deriveSharedAccountSlug } from './nmemProvision';
import { AccessError } from './policy';

const DIRECT_SLUG_ASCII_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,40}$/;

/**
 * Verifies inside `accessTransaction` that `candidateUsername` cannot collide with:
 * 1. Any other account's live `username` under NFKC case-folding (`Alice` vs `alice`, fullwidth);
 * 2. Any other account's permanently pinned `runtimeUsername` (blocks freed-name hijacking
 *    across rename, invite accept, and DingTalk self-onboarding);
 * 3. Any other account's derived host/Nowledge-Mem slug (including raw unhashed ASCII slugs
 *    when `targetAccountId` is not yet assigned).
 */
export async function assertUsernameAvailableForAccount(
    tx: Pick<Prisma.TransactionClient, 'account'>,
    targetAccountId: string | null,
    candidateUsername: string,
): Promise<void> {
    const candidateFold = foldUsernameForUniqueness(candidateUsername);
    const trimmed = candidateUsername.trim();
    const candidateSlug = targetAccountId
        ? deriveSharedAccountSlug(targetAccountId, candidateUsername)
        : (DIRECT_SLUG_ASCII_RE.test(trimmed) ? trimmed.toLowerCase() : null);

    const pinnedByAccount = memberPolicyStore.listAllPinnedRuntimeUsernames();
    const existingAccounts = await tx.account.findMany({
        select: { id: true, username: true },
        take: 2000,
    });
    for (const other of existingAccounts) {
        if (targetAccountId && other.id === targetAccountId) continue;
        if (other.username && foldUsernameForUniqueness(other.username) === candidateFold) {
            throw new AccessError(409, 'username_taken', '该用户名已被占用');
        }
        const pinned = pinnedByAccount[other.id];
        if (pinned && foldUsernameForUniqueness(pinned) === candidateFold) {
            throw new AccessError(409, 'username_taken', '该用户名已被占用');
        }
        const effectiveRuntime = pinned ?? other.username ?? undefined;
        if (candidateSlug && effectiveRuntime) {
            const otherSlug = deriveSharedAccountSlug(other.id, effectiveRuntime);
            if (otherSlug === candidateSlug) {
                throw new AccessError(409, 'username_taken', '该用户名已被占用');
            }
        }
    }
    for (const [acctId, pinned] of Object.entries(pinnedByAccount)) {
        if (targetAccountId && acctId === targetAccountId) continue;
        if (foldUsernameForUniqueness(pinned) === candidateFold) {
            throw new AccessError(409, 'username_taken', '该用户名已被占用');
        }
    }
}
