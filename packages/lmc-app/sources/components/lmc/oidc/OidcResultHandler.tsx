import * as React from 'react';
import { Modal } from '@/modal';
import { consumeOidcResult, currentOidcCopy, oidcMessage } from '@/sync/apiOidc';
import { invalidateAdminSharingOverview } from '@/sync/adminSharingOverview';
import { refreshOidcMe } from './useOidcMe';

/**
 * Signed-in half of the single sign-on round trip: the callback returns to the
 * page the user started from with `?oidc=<result>`. Show the outcome once and
 * strip the marker. Reads only the URL, so it costs nothing when the feature is off.
 */
export function OidcResultHandler() {
    React.useEffect(() => {
        const code = consumeOidcResult();
        if (!code || code === 'signed_in') return;
        // Signed in but waiting for an admin: the waiting screen explains it; just pick up the state.
        if (code === 'pending_approval') {
            invalidateAdminSharingOverview();
            return;
        }
        const copy = currentOidcCopy();
        if (code === 'bound') {
            void refreshOidcMe();
            invalidateAdminSharingOverview();
            Modal.alert(copy.resultTitleOk, oidcMessage(code));
            return;
        }
        if (code === 'already_bound') {
            void refreshOidcMe();
            invalidateAdminSharingOverview();
        }
        Modal.alert(copy.resultTitleFailed, oidcMessage(code));
    }, []);
    return null;
}
