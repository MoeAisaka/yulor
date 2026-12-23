import { getCurrentLanguage, t } from '@/text';

const MISSING_FILE = /\bENOENT\b|\bENOTDIR\b|no such file or directory|no such file/i;
const MISSING_SESSION_ENCRYPTION = /session encryption not found/i;

/** Whether the device answered that the path does not exist, as opposed to refusing or failing to read it. */
export function isMissingFileError(error: string | null | undefined): boolean {
    return Boolean(error && MISSING_FILE.test(error));
}

/**
 * Reader-facing text for a failed session file read. A missing file is said
 * plainly: the raw message carries a syscall name and an absolute host path,
 * neither of which helps the reader.
 */
export function formatSessionFileError(rawError: string | undefined, fileName: string): string {
    if (isMissingFileError(rawError)) return t('lmc.files.notFoundInWorkspace', { name: fileName });
    if (rawError && MISSING_SESSION_ENCRYPTION.test(rawError)) {
        const zh = getCurrentLanguage().toLowerCase().startsWith('zh');
        return zh ? '会话尚未就绪或当前账号无权访问，请刷新重试。' : 'Session is not ready or inaccessible. Please refresh and try again.';
    }
    return rawError || t('files.failedToRead');
}
