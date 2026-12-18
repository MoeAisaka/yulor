/**
 * Who sees engineering detail (host names, paths, runtime builds, raw changelogs).
 * Fail-closed: until the account is known, the product-level view is shown.
 * A single-account center (no account id) is run by its owner, who keeps the full view.
 */
export type TechnicalViewerAccount = {
    loaded: boolean;
    accountId: string | null;
    isAdmin: boolean;
    isCoAdmin: boolean;
};

/** Administrators (and single-account owners): full session metadata and host diagnostics. */
export function canViewFullTechnicalDetails(account: TechnicalViewerAccount): boolean {
    return account.loaded && (account.accountId === null || account.isAdmin);
}

/** Administrators and co-administrators (and single-account owners): scheduling notices and the engineering changelog. */
export function canViewOperationalDetails(account: TechnicalViewerAccount): boolean {
    return account.loaded && (account.accountId === null || account.isAdmin || account.isCoAdmin);
}
