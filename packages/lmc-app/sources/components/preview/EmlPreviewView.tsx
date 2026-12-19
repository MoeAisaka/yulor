import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/lmc/lmcColors';
import { fileSize } from '@/utils/fileSize';
import { parseMail } from '@/utils/lmc/emlPreview';
import { t } from '@/text';
import { MutedText, SandboxedHtml, Segmented, ToolButton, ViewerShell, downloadBytes } from './viewerParts';

/** Saved mail: headers, the message in a sandboxed frame or as plain text, and attachments to save. */
export function EmlPreviewView({ text, bytes, name, fill }: { text: string; bytes?: Uint8Array; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const mail = React.useMemo(() => parseMail(bytes ?? text), [bytes, text]);
    const [mode, setMode] = React.useState<'html' | 'text'>(mail.html ? 'html' : 'text');
    const date = mail.date && Number.isFinite(Date.parse(mail.date)) ? new Date(mail.date).toLocaleString() : mail.date;
    const fields = ([['from', mail.from], ['to', mail.to], ['cc', mail.cc], ['date', date]] as const).filter(([, value]) => value);
    const showHtml = Boolean(mail.html) && mode === 'html';
    return <ViewerShell fill={fill}>
        <div style={{ overflow: fill ? 'auto' : undefined, flex: fill ? 1 : undefined, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 0' }}>
            <header style={{ flexShrink: 0, border: `1px solid ${colors.border}`, borderRadius: 10, padding: '12px 16px', color: theme.colors.text }}>
                <div role="heading" aria-level={2} style={{ fontSize: 17, lineHeight: '24px', fontWeight: 600, marginBottom: 6, overflowWrap: 'anywhere' }}>{mail.subject || t('lmc.filePreview.noSubject')}</div>
                {fields.map(([key, value]) => <div key={key} style={{ display: 'flex', gap: 8, fontSize: 13, lineHeight: '20px' }}>
                    <span style={{ flexShrink: 0, minWidth: 52, color: theme.colors.textSecondary }}>{t(`lmc.filePreview.${key}`)}</span><span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{value}</span>
                </div>)}
            </header>
            {mail.html && mail.text && <div style={{ flexShrink: 0 }}><Segmented theme={theme} label={t('lmc.filePreview.viewMode')} value={mode} onChange={setMode} options={[{ id: 'html', label: t('lmc.filePreview.formatted') }, { id: 'text', label: t('lmc.filePreview.plainText') }]} /></div>}
            {showHtml
                ? <div style={{ flex: fill ? '1 0 320px' : undefined, minHeight: 0 }}><SandboxedHtml html={mail.html} title={mail.subject || name} fill={fill} /></div>
                : <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: theme.colors.text, fontSize: 14, lineHeight: 1.6 }}>{mail.text}</div>}
            {showHtml && /<img\b[^>]*\ssrc\s*=\s*["']?https?:/i.test(mail.html) && <MutedText theme={theme}>{t('lmc.filePreview.remoteBlocked')}</MutedText>}
            {mail.attachments.length > 0 && <section aria-label={t('lmc.filePreview.attachments')} style={{ flexShrink: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: theme.colors.text, marginBottom: 6 }}>{t('lmc.filePreview.attachments')} ({mail.attachments.length})</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{mail.attachments.map((item, index) => <ToolButton key={index} theme={theme} label={`${t('lmc.files.download')} ${item.name}`} onClick={() => downloadBytes(item.name, item.bytes)}>
                    <span style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>↓ {item.name} · {fileSize(item.bytes.length)}</span>
                </ToolButton>)}</div>
            </section>}
        </div>
    </ViewerShell>;
}
