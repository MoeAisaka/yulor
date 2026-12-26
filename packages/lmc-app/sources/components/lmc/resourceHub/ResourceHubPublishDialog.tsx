import type { HubDialogRequest } from './resourceHubModel';

// Publishing decrypts the page in the browser, so the dialog exists on Web only.
export function ResourceHubPublishDialog(_props: { request: HubDialogRequest; onClose?: () => void }) {
    return null;
}
