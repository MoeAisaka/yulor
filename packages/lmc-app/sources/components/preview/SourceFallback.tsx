import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { CodeTextPreview } from './CodeTextPreview';
import { MutedText, ViewerShell } from './viewerParts';

/** The file's own text, with a line saying why it is not a preview. */
export function SourceFallback({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    return <ViewerShell fill={fill}>
        <MutedText theme={theme}>{t('lmc.filePreview.sourceOnly')}</MutedText>
        <div style={{ flex: fill ? 1 : undefined, minHeight: 0 }}><CodeTextPreview text={text} name={name} fill={fill} /></div>
    </ViewerShell>;
}
