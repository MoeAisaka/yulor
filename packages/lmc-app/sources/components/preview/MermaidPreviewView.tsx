import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { MermaidRenderer } from '@/components/markdown/MermaidRenderer';
import { t } from '@/text';
import { CodeTextPreview } from './CodeTextPreview';
import { Segmented, Toolbar, ViewerBody, ViewerShell } from './viewerParts';

/** A Mermaid file, drawn by the same renderer as diagrams in the transcript (copy and full screen included). */
export function MermaidPreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const [mode, setMode] = React.useState<'diagram' | 'source'>('diagram');
    // Some tools save the Markdown fence along with the diagram.
    const diagram = React.useMemo(() => /^\s*```mermaid[^\n]*\n([\s\S]*?)```\s*$/.exec(text)?.[1] ?? text.replace(/^\uFEFF/, ''), [text]);
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <Segmented theme={theme} label={t('lmc.filePreview.viewMode')} value={mode} onChange={setMode} options={[{ id: 'diagram', label: t('lmc.filePreview.diagram') }, { id: 'source', label: t('lmc.filePreview.source') }]} />
        </Toolbar>
        {mode === 'diagram' ? <ViewerBody fill={fill} label={name}><MermaidRenderer content={diagram} /></ViewerBody>
            : <div style={{ flex: fill ? 1 : undefined, minHeight: 0 }}><CodeTextPreview text={text} name={name} fill={fill} /></div>}
    </ViewerShell>;
}
