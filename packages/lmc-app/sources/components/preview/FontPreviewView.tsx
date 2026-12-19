import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/lmc/lmcColors';
import { t } from '@/text';
import { MutedText, StatusText, Toolbar, ViewerBody, ViewerShell } from './viewerParts';

/** Specimens, not interface copy: each shows a range of glyphs, whatever the app's language. */
const SAMPLES = [
    'The quick brown fox jumps over the lazy dog',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz',
    '天地玄黄，宇宙洪荒。日月盈昃，辰宿列张。',
    '0123456789 $€£¥ +−×÷= %‰ 1/2 3.14',
    'const sum = (a, b) => a + b; // {}[]()<>!=&&||',
];
let counter = 0;

/** Font specimen. The face is registered from memory under a private name and removed on close. */
export function FontPreviewView({ data, name, fill }: { data: ArrayBuffer; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const [family, setFamily] = React.useState<string | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [size, setSize] = React.useState(32);
    const [custom, setCustom] = React.useState('');
    React.useEffect(() => {
        let active = true;
        let face: FontFace | null = null;
        counter += 1;
        const id = `yulor-font-preview-${counter}`;
        setFamily(null);
        setFailed(false);
        void (async () => {
            try {
                // Loading consumes the buffer in some browsers; a copy keeps the preview reusable.
                face = new FontFace(id, data.slice(0));
                await face.load();
                if (!active) return;
                document.fonts.add(face);
                setFamily(id);
            } catch {
                if (active) setFailed(true);
            }
        })();
        return () => {
            active = false;
            if (face) document.fonts?.delete(face);
        };
    }, [data]);
    if (failed) return <MutedText theme={theme}>{t('lmc.filePreview.fontFailed')}</MutedText>;
    if (!family) return <MutedText theme={theme}>{t('lmc.filePreview.loadingDocument')}</MutedText>;
    const sample: React.CSSProperties = { fontFamily: `"${family}"`, lineHeight: 1.35, color: theme.colors.text, overflowWrap: 'anywhere' };
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <input aria-label={t('lmc.filePreview.fontSample')} placeholder={t('lmc.filePreview.fontSample')} value={custom} maxLength={500} onChange={event => setCustom(event.target.value)} style={{ flex: '1 1 180px', minWidth: 0, height: 34, boxSizing: 'border-box', padding: '0 10px', borderRadius: 8, border: `1px solid ${lmcColors(theme).border}`, background: theme.colors.surface, color: theme.colors.text, fontSize: 14, fontFamily: 'inherit' }} />
            <input type="range" min={14} max={72} value={size} aria-label={t('lmc.filePreview.fontSize')} onChange={event => setSize(Number(event.target.value))} style={{ flex: '0 1 160px', minWidth: 100 }} />
            <StatusText theme={theme}>{size}px</StatusText>
        </Toolbar>
        <ViewerBody fill={fill} label={name}>
            {custom && <div style={{ ...sample, fontSize: size, padding: '8px 0 16px' }}>{custom}</div>}
            {SAMPLES.map(text => <div key={text} style={{ ...sample, fontSize: size, padding: '10px 0', borderTop: `1px solid ${theme.colors.divider}` }}>{text}</div>)}
            <div style={{ borderTop: `1px solid ${theme.colors.divider}`, paddingTop: 12 }}>{[12, 16, 20, 28, 40, 56].map(px => <div key={px} style={{ display: 'flex', alignItems: 'baseline', gap: 12, padding: '4px 0' }}>
                <span style={{ width: 32, flexShrink: 0, fontSize: 11, color: theme.colors.textSecondary }}>{px}</span><span style={{ ...sample, fontSize: px, minWidth: 0 }}>{custom || 'Ag 永 123'}</span>
            </div>)}</div>
        </ViewerBody>
    </ViewerShell>;
}
