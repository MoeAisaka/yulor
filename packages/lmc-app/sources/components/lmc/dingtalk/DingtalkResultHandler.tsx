import * as React from 'react';
import { Modal } from '@/modal';
import { consumeDingtalkResult, dingtalkMessage } from '@/sync/apiDingtalk';
import { invalidateAdminSharingOverview } from '@/sync/adminSharingOverview';
import { t } from '@/text';
import { refreshDingtalkMe } from './useDingtalkMe';

/**
 * Signed-in half of the DingTalk round trip: the callback returns to the page
 * the user started from with `?dingtalk=<result>`. Show the outcome once and
 * strip the marker. Reads only the URL, so it costs nothing when the feature is off.
 */
export function DingtalkResultHandler() {
    React.useEffect(() => {
        const code = consumeDingtalkResult();
        if (!code || code === 'signed_in') return;
        // Signed in but waiting for an admin: the waiting screen explains it; just pick up the state.
        if (code === 'pending_approval') {
            invalidateAdminSharingOverview();
            return;
        }
        if (code === 'bound') {
            void refreshDingtalkMe();
            invalidateAdminSharingOverview();
            Modal.alert(t('dingtalk.result.titleOk'), dingtalkMessage(code));
            return;
        }
        if (code === 'already_bound') {
            void refreshDingtalkMe();
            invalidateAdminSharingOverview();
        }
        Modal.alert(t('dingtalk.result.titleFailed'), dingtalkMessage(code));
    }, []);
    return null;
}
