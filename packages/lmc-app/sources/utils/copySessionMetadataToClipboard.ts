import * as Clipboard from 'expo-clipboard';
import { showToast } from '@/components/lmc/Toast';
import { Session } from '@/sync/storageTypes';
import { t } from '@/text';
import { log } from '@/log';

export async function copySessionMetadataToClipboard(session: Session): Promise<boolean> {
    if (!session.metadata) {
        showToast(t('sessionInfo.failedToCopyMetadata'), 'error');
        return false;
    }

    try {
        await Clipboard.setStringAsync(JSON.stringify(session.metadata, null, 2));
        showToast(t('sessionInfo.metadataCopied'), 'success');
        return true;
    } catch {
        showToast(t('sessionInfo.failedToCopyMetadata'), 'error');
        return false;
    }
}

export async function copySessionMetadataAndLogsToClipboard(session: Session): Promise<boolean> {
    if (!session.metadata) {
        showToast(t('sessionInfo.failedToCopyMetadata'), 'error');
        return false;
    }

    try {
        const metadata = JSON.stringify(session.metadata, null, 2);
        const logs = log.getLogs();

        const sections = [
            '=== Session Metadata ===',
            metadata,
        ];

        if (logs.length > 0) {
            sections.push(
                '',
                `=== Client Logs (${logs.length} entries) ===`,
                logs.join('\n'),
            );
        }

        await Clipboard.setStringAsync(sections.join('\n'));
        showToast(t('sessionInfo.metadataCopied'), 'success');
        return true;
    } catch {
        showToast(t('sessionInfo.failedToCopyMetadata'), 'error');
        return false;
    }
}
