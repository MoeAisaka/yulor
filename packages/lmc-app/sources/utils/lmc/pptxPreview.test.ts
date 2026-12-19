import { describe, expect, it } from 'vitest';
import { parsePptx } from './pptxPreview';
import { zip } from './zipFixture';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const text = (value: string, pPr = '') => `<a:p>${pPr}<a:r><a:t>${value}</a:t></a:r></a:p>`;
const shape = (placeholder: string, body: string) => `<p:sp><p:nvSpPr><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr><p:txBody>${body}</p:txBody></p:sp>`;
const slide = (body: string) => `<p:sld><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
const rel = (id: string, target: string) => `<Relationship Id="${id}" Target="${target}"/>`;
const deck = {
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="1" r:id="r2"/><p:sldId id="2" r:id="r1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': `<Relationships>${rel('r1', 'slides/slide1.xml')}${rel('r2', 'slides/slide2.xml')}</Relationships>`,
    'ppt/slides/slide1.xml': slide(shape('<p:ph type="title"/>', text('Second'))),
    'ppt/slides/slide2.xml': slide([
        shape('<p:ph type="ctrTitle"/>', text('Intro &lt;b&gt;')),
        shape('<p:ph idx="1"/>', text('Point') + text('Nested', '<a:pPr lvl="1"/>') + text('Plain', '<a:pPr><a:buNone/></a:pPr>')),
        shape('', text('Free box')),
        shape('<p:ph type="sldNum"/>', text('7')),
        '<p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody>' + text('A') + '</a:txBody></a:tc><a:tc><a:txBody>' + text('B') + '</a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame>',
        '<p:pic><p:cNvPr descr="Logo"/><a:blip r:embed="img"/></p:pic><p:pic><a:blip r:embed="bad"/></p:pic>',
    ].join('')),
    'ppt/slides/_rels/slide2.xml.rels': `<Relationships>${rel('img', '../media/image1.png')}${rel('bad', '../media/bad.png')}${rel('n', '../notesSlides/notesSlide1.xml')}</Relationships>`,
    'ppt/notesSlides/notesSlide1.xml': `<p:notes>${shape('<p:ph type="sldImg"/>', '')}${shape('<p:ph type="body"/>', text('Say hello'))}${shape('<p:ph type="sldNum"/>', text('1'))}</p:notes>`,
    'ppt/media/image1.png': PNG,
    'ppt/media/bad.png': 'not a picture',
};

describe('parsePptx', () => {
    it('reads slides in presentation order with text, tables, pictures and notes', async () => {
        const preview = await parsePptx(zip(deck));
        expect(preview.slides.map(item => item.title)).toEqual(['Intro <b>', 'Second']);
        const [first] = preview.slides;
        expect(first.notes).toBe('Say hello');
        expect(first.elements).toEqual([
            { type: 'text', paragraphs: [{ text: 'Point', level: 0, bullet: true }, { text: 'Nested', level: 1, bullet: true }, { text: 'Plain', level: 0, bullet: false }] },
            { type: 'text', paragraphs: [{ text: 'Free box', level: 0, bullet: false }] },
            { type: 'table', rows: [['A', 'B']] },
            { type: 'image', image: { blob: expect.any(Blob), mime: 'image/png', alt: 'Logo' } },
        ]);
        expect(preview.truncated).toBe(false);
    });

    it('falls back to numeric file order when the slide list is missing', async () => {
        const files: Record<string, string> = { 'ppt/presentation.xml': '<p:presentation/>' };
        for (const n of [10, 2, 1]) files[`ppt/slides/slide${n}.xml`] = slide(shape('<p:ph type="title"/>', text(`S${n}`)));
        expect((await parsePptx(zip(files))).slides.map(item => item.title)).toEqual(['S1', 'S2', 'S10']);
    });

    it('rejects other archives', async () => {
        await expect(parsePptx(zip({ 'word/document.xml': '<x/>' }))).rejects.toThrow(/Missing presentation/);
    });
});
