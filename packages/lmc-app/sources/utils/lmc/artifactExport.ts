export function buildStandaloneHtmlDocument(title: string, rawHtml: string): string {
    const trimmed = rawHtml.trim();
    if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
        return trimmed;
    }
    const safeTitle = (title || 'yulor-artifact').replace(/[<>]/g, '');
    return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1" />\n<title>${safeTitle}</title>\n</head>\n<body>\n${trimmed}\n</body>\n</html>\n`;
}

export function sanitizeHtmlFilename(title: string): string {
    const clean = (title || 'yulor-artifact')
        .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 64);
    return `${clean || 'yulor-artifact'}.html`;
}

export function downloadStandaloneHtml(title: string, rawHtml: string): boolean {
    if (
        typeof document === 'undefined'
        || typeof Blob === 'undefined'
        || typeof URL === 'undefined'
        || typeof URL.createObjectURL !== 'function'
    ) {
        return false;
    }
    const doc = buildStandaloneHtmlDocument(title, rawHtml);
    const blob = new Blob([doc], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = sanitizeHtmlFilename(title);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return true;
}
