import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors } from '@/components/lmc/lmcColors';
import type { PptxPreview, SlidePreview } from '@/utils/lmc/pptxPreview';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { EmbeddedImage, PlainTable, RichText, StatusText, ToolButton, Toolbar, type PreviewTheme } from './previewChrome';

/** A slide's title, or its first line when the deck does not mark one. */
export function slideLabel(slide: SlidePreview): string {
    if (slide.title) return slide.title;
    for (const element of slide.elements) {
        if (element.type === 'text') return element.paragraphs[0]?.text ?? '';
    }
    return '';
}

/** Slide viewer for .pptx and .odp: one 16:9 stage, a slide list, and the speaker notes. */
export function PptxPreviewView({ file, name, fill }: { file: PptxPreview; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const [index, setIndex] = React.useState(0);
    const [notesOpen, setNotesOpen] = React.useState(true);
    const strip = React.useRef<HTMLDivElement | null>(null);
    const total = file.slides.length;
    const slide = file.slides[index];
    const goTo = (next: number) => setIndex(Math.min(Math.max(next, 0), total - 1));

    React.useEffect(() => {
        const item = strip.current?.children[index] as HTMLElement | undefined;
        item?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }, [index]);

    if (!slide) return <Text style={{ color: theme.colors.textSecondary }}>{copy.emptyDocument}</Text>;

    const onKeyDown = (event: React.KeyboardEvent) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        event.stopPropagation();
        goTo(index + (event.key === 'ArrowRight' ? 1 : -1));
    };

    return <div onKeyDown={onKeyDown} style={{ display: 'flex', flexDirection: 'column', height: fill ? '100%' : undefined, minHeight: 0, minWidth: 0, padding: fill ? '0 12px' : undefined }}>
        <Toolbar theme={theme}>
            <ToolButton theme={theme} label={t('lmc.filePreview.previousSlide')} disabled={index === 0} onClick={() => goTo(index - 1)}>‹</ToolButton>
            <StatusText theme={theme}>{t('lmc.filePreview.slidePosition', { current: index + 1, total })}</StatusText>
            <ToolButton theme={theme} label={t('lmc.filePreview.nextSlide')} disabled={index >= total - 1} onClick={() => goTo(index + 1)}>›</ToolButton>
            {slide.notes && <span style={{ marginLeft: 'auto' }}>
                <ToolButton theme={theme} label={t('lmc.filePreview.speakerNotes')} expanded={notesOpen} onClick={() => setNotesOpen(value => !value)} />
            </span>}
        </Toolbar>
        <div style={{ flex: fill ? 1 : undefined, minHeight: 0, overflowY: fill ? 'auto' : undefined, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <SlideStage key={index} slide={slide} number={index + 1} theme={theme} name={name} />
            {slide.notes && notesOpen && <section aria-label={t('lmc.filePreview.speakerNotes')} style={{
                width: '100%', maxWidth: 960, margin: '0 auto', boxSizing: 'border-box', padding: '10px 14px', borderRadius: 10, background: theme.colors.surfaceHigh,
                color: theme.colors.text, fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', flexShrink: 0,
            }}>
                <div style={{ fontSize: 12, color: theme.colors.textSecondary, marginBottom: 4 }}>{t('lmc.filePreview.speakerNotes')}</div>
                {slide.notes}
            </section>}
        </div>
        {total > 1 && <div ref={strip} role="tablist" aria-label={t('lmc.filePreview.slides')} style={{ display: 'flex', gap: 8, overflowX: 'auto', padding: '10px 0', flexShrink: 0 }}>
            {file.slides.map((item, i) => {
                const active = i === index;
                const label = slideLabel(item) || t('lmc.filePreview.untitledSlide');
                return <button key={i} type="button" role="tab" aria-selected={active} title={label} onClick={() => goTo(i)} style={{
                    flex: '0 0 132px', height: 74, padding: 8, borderRadius: 8, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', overflow: 'hidden',
                    display: 'flex', flexDirection: 'column', gap: 4, justifyContent: 'flex-start',
                    border: `1px solid ${active ? colors.brandInk : colors.border}`, background: active ? colors.brandSoft : theme.colors.surface, color: theme.colors.text,
                }}>
                    <span style={{ fontSize: 11, color: active ? colors.brandInk : theme.colors.textSecondary }}>{i + 1}</span>
                    <span style={{ fontSize: 12, lineHeight: '16px', maxHeight: 32, overflow: 'hidden', overflowWrap: 'anywhere' }}>{label}</span>
                </button>;
            })}
        </div>}
        {file.truncated && <div style={{ padding: '0 0 8px' }}><Text style={{ color: theme.colors.textSecondary, fontSize: 12 }}>{copy.truncated}</Text></div>}
    </div>;
}

function SlideStage({ slide, number, theme, name }: { slide: SlidePreview; number: number; theme: PreviewTheme; name: string }) {
    const colors = lmcColors(theme);
    const images = slide.elements.filter(element => element.type === 'image');
    const content = slide.elements.filter(element => element.type !== 'image');
    return <div tabIndex={0} role="group" aria-label={`${name} - ${number}`} style={{
        position: 'relative', width: '100%', maxWidth: 960, margin: '0 auto', boxSizing: 'border-box', aspectRatio: '16 / 9', overflow: 'auto', flexShrink: 0,
        padding: 'clamp(16px, 4%, 40px)', borderRadius: 12, border: `1px solid ${colors.border}`, background: theme.colors.surface, color: theme.colors.text,
        display: 'flex', flexDirection: 'column', gap: 12,
    }}>
        <span style={{ position: 'absolute', top: 10, right: 12, fontSize: 11, padding: '2px 8px', borderRadius: 999, background: theme.colors.surfaceHigh, color: theme.colors.textSecondary }}>{number}</span>
        {slide.title && <div role="heading" aria-level={2} style={{ fontSize: 'clamp(18px, 3vw, 28px)', lineHeight: 1.25, fontWeight: 600, paddingRight: 40, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{slide.title}</div>}
        {/* Pictures sit beside the text when there is room and below it when there is not. */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, flex: 1, minHeight: 0, alignItems: 'flex-start', paddingRight: slide.title ? 0 : 40 }}>
            {content.length > 0 && <div style={{ flex: '2 1 280px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {content.map((element, i) => element.type === 'table'
                    ? <div key={i} style={{ overflowX: 'auto', maxWidth: '100%' }}><PlainTable rows={element.rows} theme={theme} label={name} /></div>
                    : <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {element.paragraphs.map((paragraph, j) => <div key={j} style={{ display: 'flex', gap: 8, paddingLeft: paragraph.level * 18, fontSize: paragraph.level ? 14 : 16, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                            {paragraph.bullet && <span aria-hidden style={{ color: theme.colors.textSecondary }}>•</span>}
                            <span style={{ minWidth: 0 }}><RichText text={paragraph.text} runs={paragraph.runs} theme={theme} /></span>
                        </div>)}
                    </div>)}
            </div>}
            {images.length > 0 && <div style={{ flex: '1 1 200px', minWidth: 0, display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                {images.map((element, i) => <EmbeddedImage key={i} image={element.image} fallbackAlt={t('lmc.filePreview.imageAlt')} style={{ maxHeight: 360, borderRadius: 6 }} />)}
            </div>}
        </div>
    </div>;
}
