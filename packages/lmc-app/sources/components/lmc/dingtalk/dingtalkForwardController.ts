import { Platform } from 'react-native';
import { stripInlineComposerPrediction } from 'lmc-wire';
import { Modal } from '@/modal';
import { storage } from '@/sync/storage';
import type { DingtalkForwardReceipt } from '@/sync/apiDingtalkForward';
import { buildAgentTurnCopyTextByMessageId } from '@/utils/agentTurnCopy';
import { buildTurnSavedFilesIndex, type SavedFileMeta } from '@/utils/lmc/turnSavedFiles';
import { DingtalkForwardDialog, DingtalkReceiptsDialog } from './DingtalkForwardDialog';
import { openFailures, recipientKey, sentTextOf, type ForwardDialogRequest } from './dingtalkForwardModel';

let openId: string | null = null;

/**
 * Opens the one forward dialog. It lives in the app-wide modal layer, so no bubble carries a
 * dialog of its own and a second request replaces the first instead of stacking on it.
 */
export function openDingtalkForwardDialog(request: ForwardDialogRequest): void {
    if (Platform.OS !== 'web') return;
    if (openId) Modal.hide(openId);
    openId = Modal.show({ component: DingtalkForwardDialog, props: { request }, blurBackdrop: true, animateExit: true });
}

/** The reply a bubble belongs to, with the names of every published file it links to. */
export function resolveForwardSource(sessionId: string, messageId: string): { fullText: string; savedFiles: ReadonlyMap<string, SavedFileMeta> } {
    const messages = storage.getState().sessionMessages[sessionId]?.messages ?? [];
    const message = messages.find((m) => m.id === messageId);
    const fullText = buildAgentTurnCopyTextByMessageId(messages, { currentTurnComplete: true }).get(messageId)
        ?? (message?.kind === 'agent-text' ? stripInlineComposerPrediction(message.text) : '');
    const savedFiles = new Map<string, SavedFileMeta>();
    for (const files of buildTurnSavedFilesIndex(messages).byMessageId.values()) {
        for (const [id, meta] of files) if (fullText.toLowerCase().includes(id.toLowerCase())) savedFiles.set(id, meta);
    }
    return { fullText, savedFiles };
}

export function openDingtalkForwardForMessage(sessionId: string, messageId: string, options: { fullText?: string; excerpt?: string } = {}): void {
    const source = resolveForwardSource(sessionId, messageId);
    openDingtalkForwardDialog({
        sessionId,
        messageId,
        fullText: options.fullText || source.fullText || options.excerpt || '',
        savedFiles: source.savedFiles,
        ...(options.excerpt ? { initialMode: 'excerpt' as const, initialExcerpt: options.excerpt } : {}),
    });
}

/** Opens the dialog filled in with what this receipt sent and only the recipients it missed. */
export function retryDingtalkReceipt(receipt: DingtalkForwardReceipt, receipts: readonly DingtalkForwardReceipt[]): void {
    const failed = openFailures(receipt, receipts);
    if (failed.length === 0) return;
    const source = resolveForwardSource(receipt.sessionId, receipt.messageId);
    // A zipped file carries the archive's name in the receipt, its own name in the reply.
    const stem = (name: string) => name.toLowerCase().replace(/\.[a-z0-9]{1,10}$/, '');
    const names = new Set(receipt.fileNames.map(stem));
    openDingtalkForwardDialog({
        sessionId: receipt.sessionId,
        messageId: receipt.messageId,
        fullText: source.fullText,
        savedFiles: source.savedFiles,
        initialMode: receipt.contentMode,
        initialExcerpt: receipt.contentMode === 'excerpt' ? sentTextOf(receipt.id) : undefined,
        initialNote: receipt.note ?? undefined,
        initialRecipients: failed.map(({ kind, id, channel, label }) => ({ kind, id, channel, label })),
        initialFileIds: [...source.savedFiles.values()].filter((file) => names.has(stem(file.name))).map((file) => file.id),
        initialTextDelivered: failed.filter((r) => r.textSent).map(recipientKey),
    });
}

export function openDingtalkReceipts(sessionId: string, messageId: string): void {
    if (Platform.OS !== 'web') return;
    Modal.show({ component: DingtalkReceiptsDialog, props: { sessionId, messageId, onRetry: retryDingtalkReceipt }, blurBackdrop: true, animateExit: true });
}
