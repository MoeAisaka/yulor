/** People and digital staff appear in the same lists; these fields tell them apart. An older server sends none of them. */
import { staffNumber } from './cyberBadge';

export type IdentityKind = 'human' | 'specialist';
export const IDENTITY_FILTERS = ['all', 'human', 'specialist'] as const;
export type IdentityFilter = (typeof IDENTITY_FILTERS)[number];

export interface AccountIdentityFields {
    identityKind?: IdentityKind;
    specialistId?: string | null;
    badgeNumber?: number | null;
    /** The square portrait, behind the same sign-in as other pictures. */
    specialistAvatarUrl?: string | null;
    /** The person who answers for a specialist. */
    ownerDisplayName?: string | null;
}

/** Only what the server says counts: without a word from it, everyone is a person as before. */
export const isSpecialistIdentity = (item: AccountIdentityFields | null | undefined): boolean => item?.identityKind === 'specialist';

export function matchesIdentity(item: AccountIdentityFields, filter: IdentityFilter): boolean {
    return filter === 'all' || isSpecialistIdentity(item) === (filter === 'specialist');
}

/** For figures: an account the server has not named either way belongs to neither side. */
export function isKnownIdentity(item: AccountIdentityFields, filter: IdentityFilter): boolean {
    return filter === 'all' || item.identityKind === filter;
}

/** `AI · NO.0007`, the same number as on the badge. */
export function specialistTag(item: AccountIdentityFields, fallbackId = ''): string {
    const id = item.specialistId || fallbackId;
    return item.badgeNumber || id ? `AI · NO.${staffNumber(id, item.badgeNumber)}` : 'AI';
}
