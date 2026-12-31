import { t } from '@/text';
import type { AccountIdentityFields, IdentityFilter } from './accountIdentity';

export function identityFilterLabel(filter: IdentityFilter): string {
    switch (filter) {
        case 'human': return t('lmc.identity.humans');
        case 'specialist': return t('lmc.identity.specialists');
        default: return t('lmc.identity.all');
    }
}

/** Who answers for one of the staff, when the server names them. */
export const specialistOwnerLine = (identity: AccountIdentityFields): string | null => (identity.ownerDisplayName?.trim() ? t('lmc.identity.owner', { owner: identity.ownerDisplayName.trim() }) : null);
