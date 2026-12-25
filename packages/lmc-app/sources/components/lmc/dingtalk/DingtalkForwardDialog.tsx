import type { DingtalkForwardReceipt } from '@/sync/apiDingtalkForward';
import type { ForwardDialogRequest } from './dingtalkForwardModel';

// Forwarding decrypts files in the browser, so the dialogs exist on Web only.
export function DingtalkForwardDialog(_props: { request: ForwardDialogRequest; onClose?: () => void }) {
    return null;
}

export function DingtalkReceiptsDialog(_props: {
    sessionId: string;
    messageId: string;
    onRetry: (receipt: DingtalkForwardReceipt, receipts: readonly DingtalkForwardReceipt[]) => void;
    onClose?: () => void;
}) {
    return null;
}
