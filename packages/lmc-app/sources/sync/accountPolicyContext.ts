import type { SessionPolicyContext } from '@/utils/lmc/policySessionGuard';
import { isWorkerSessionMetadata } from '@/utils/lmc/policySessionGuard';
import type { Metadata } from './storageTypes';

/**
 * The signed-in account's role and model policy, for code outside React.
 *
 * `adminSharingOverview` owns the fetch and imports `sync`, so the send path
 * cannot import it back; it writes the latest answer here instead.
 */
type AccountPolicy = Pick<SessionPolicyContext, 'memberPolicy' | 'accountRole'>;

let current: AccountPolicy = { memberPolicy: null, accountRole: null };

export function setAccountPolicyContext(next: AccountPolicy): void {
    current = next;
}

export function getSessionPolicyContext(metadata: Pick<Metadata, 'orchestration'> | null | undefined): SessionPolicyContext {
    return { ...current, isWorkerSession: isWorkerSessionMetadata(metadata) };
}
