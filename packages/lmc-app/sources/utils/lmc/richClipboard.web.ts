/**
 * Writes both `text/html` and `text/plain` to the browser clipboard so pasting
 * into DingTalk Docs, Feishu, Notion, Word, Apple Notes, or email preserves
 * rich formatting. Falls back cleanly to a synthetic `copy` event when
 * `ClipboardItem` is unavailable (e.g. non-HTTPS contexts).
 */
export async function writeRichTextToClipboard(html: string, plainText: string): Promise<boolean> {
    if (typeof navigator !== 'undefined' && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        try {
            await navigator.clipboard.write([
                new ClipboardItem({
                    'text/html': new Blob([html], { type: 'text/html' }),
                    'text/plain': new Blob([plainText], { type: 'text/plain' }),
                }),
            ]);
            return true;
        } catch {
            // Fall through to execCommand('copy') with custom clipboardData below.
        }
    }

    if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
        let handled = false;
        const onCopy = (event: ClipboardEvent) => {
            if (!event.clipboardData) return;
            event.clipboardData.setData('text/html', html);
            event.clipboardData.setData('text/plain', plainText);
            event.preventDefault();
            handled = true;
        };
        document.addEventListener('copy', onCopy, true);
        try {
            const ok = document.execCommand('copy');
            if (ok && handled) return true;
        } catch {
            // Fall through to plain text clipboard.
        } finally {
            document.removeEventListener('copy', onCopy, true);
        }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(plainText);
            return true;
        } catch {
            return false;
        }
    }

    return false;
}

export async function writePlainTextToClipboard(text: string): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // Fall through to textarea fallback.
        }
    }
    if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', 'true');
        textarea.style.position = 'fixed';
        textarea.style.top = '-9999px';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        try {
            return document.execCommand('copy');
        } catch {
            return false;
        } finally {
            textarea.remove();
        }
    }
    return false;
}
