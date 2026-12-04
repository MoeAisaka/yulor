import React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { readTableSample, staticHtmlPreview, type FilePreviewData } from '@/utils/lmc/filePreview';
import { t } from '@/text';

export function RichFilePreview({ file, name, fill = false }: { file: FilePreviewData; name: string; fill?: boolean }) {
    const { theme } = useUnistyles();
    const [imageFailed, setImageFailed] = React.useState(false);
    const body = React.useMemo(() => {
        if (file.kind === 'html') return staticHtmlPreview(file.text);
        if (file.kind === 'csv' || file.kind === 'tsv') return readTableSample(file.text, file.kind === 'csv' ? ',' : '\t');
        return null;
    }, [file]);
    const unsupported = () => <Text style={{ color: theme.colors.textSecondary }}>{t('lmc.savedFiles.previewUnsupported')}</Text>;
    const frameStyle: React.CSSProperties = { display: 'block', width: '100%', height: fill ? '100%' : 'min(60vh, 560px)', border: 0, background: 'white' };

    if (file.kind === 'image') return imageFailed ? unsupported() : React.createElement('img', {
        src: file.url, alt: name, onError: () => setImageFailed(true),
        style: { width: '100%', height: fill ? '100%' : undefined, maxHeight: fill ? undefined : 600, objectFit: 'contain' },
    });
    if (file.kind === 'pdf') return globalThis.navigator?.pdfViewerEnabled === false ? unsupported()
        : React.createElement('iframe', { src: file.url, title: name, referrerPolicy: 'no-referrer', style: frameStyle });
    if (typeof body === 'string') return React.createElement('iframe', {
        srcDoc: body, title: name, sandbox: '', referrerPolicy: 'no-referrer', style: frameStyle,
    });
    if (!body) return null;

    return React.createElement('div', {
        style: { overflow: 'auto', maxWidth: '100%', maxHeight: fill ? '100%' : 'min(60vh, 560px)' },
    },
    React.createElement('table', { 'aria-label': name, style: { width: '100%', borderCollapse: 'collapse', fontSize: 13 } },
        <tbody>{body.rows.map((row, index) => <tr key={index}>{row.map((cell, column) =>
            <td key={column} style={{
                border: `1px solid ${theme.colors.divider}`, padding: '8px 12px', verticalAlign: 'top',
                minWidth: '6ch', maxWidth: '48ch', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
            }}>{cell}</td>,
        )}</tr>)}</tbody>,
    ),
    body.truncated && <Text style={{ color: theme.colors.textSecondary }}>{t('lmc.savedFiles.previewTableSample')}</Text>);
}
