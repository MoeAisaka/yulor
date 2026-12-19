import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { labelLines, parseDrawio } from './drawioPreview';
import { parseExcalidraw } from './excalidrawPreview';
import { safeColor } from './svgSafety';
import { layoutMindmap, parseXmind, wrapText } from './xmindPreview';
import { zip } from './zipFixture';

describe('parseXmind', () => {
    it('reads content.json with notes, labels, safe links and several sheets', async () => {
        const content = [
            { title: 'Plan', rootTopic: { title: 'Root', notes: { plain: { content: 'why' } }, children: { attached: [{ title: 'A', labels: ['x'], href: 'https://example.com/' }, { title: 'B', href: 'javascript:1', children: { attached: [{ title: 'B1' }] } }], detached: [{ title: 'Free' }] } } },
            { title: 'Two', rootTopic: { title: 'R2' } },
        ];
        const { sheets, truncated } = await parseXmind(zip({ 'content.json': JSON.stringify(content) }));
        expect(truncated).toBe(false);
        expect(sheets.map(sheet => sheet.title)).toEqual(['Plan', 'Two']);
        expect(sheets[0].root).toMatchObject({ title: 'Root', notes: 'why' });
        expect(sheets[0].root.children.map(topic => [topic.title, topic.href, topic.labels])).toEqual([['A', 'https://example.com/', ['x']], ['B', undefined, undefined], ['Free', undefined, undefined]]);
    });

    it('falls back to the XMind 8 XML', async () => {
        const xml = '<xmap-content><sheet><topic><title>Root</title><notes><plain>n</plain></notes><children><topics type="attached"><topic xlink:href="https://example.com/"><title>A &amp; B</title><labels><label>l</label></labels></topic><topic><title>C</title></topic></topics></children></topic><title>Sheet</title></sheet></xmap-content>';
        const { sheets } = await parseXmind(zip({ 'content.xml': xml }));
        expect(sheets[0].title).toBe('Sheet');
        expect(sheets[0].root).toMatchObject({ title: 'Root', notes: 'n', children: [{ title: 'A & B', labels: ['l'], href: 'https://example.com/' }, { title: 'C' }] });
    });

    it('bounds depth and size', async () => {
        let topic: any = { title: 'leaf' };
        for (let i = 0; i < 200; i += 1) topic = { title: `t${i}`, children: { attached: [topic] } };
        expect((await parseXmind(zip({ 'content.json': JSON.stringify([{ rootTopic: topic }]) }))).truncated).toBe(true);
        await expect(parseXmind(zip({ 'content.json': '[]' }))).rejects.toThrow();
    });

    it('lays topics out left to right without overlaps, honouring folded ones', async () => {
        const { sheets } = await parseXmind(zip({ 'content.json': JSON.stringify([{ rootTopic: { title: 'Root\nwith\nmany\nlines', children: { attached: [{ title: 'A', children: { attached: [{ title: 'A1' }, { title: 'A2' }] } }, { title: 'B' }] } } }]) }));
        const layout = layoutMindmap(sheets[0].root, new Set());
        expect(layout.nodes).toHaveLength(5);
        for (const a of layout.nodes) for (const b of layout.nodes) if (a !== b) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
        expect(layoutMindmap(sheets[0].root, new Set([sheets[0].root.children[0].id])).nodes).toHaveLength(3);
        expect(wrapText('中文'.repeat(20), 100).length).toBeGreaterThan(1);
    });
});

describe('parseExcalidraw', () => {
    it('keeps visible shapes, and only raster pictures and plain colours', () => {
        const scene = parseExcalidraw(JSON.stringify({
            elements: [
                { type: 'rectangle', x: 10, y: 20, width: 100, height: 50, strokeColor: 'url(https://evil.example/x)', backgroundColor: 'transparent', strokeStyle: 'dashed' },
                { type: 'ellipse', x: 0, y: 0, width: 10, height: 10, isDeleted: true },
                { type: 'arrow', x: 0, y: 0, points: [[0, 0], [50, 50]] }, { type: 'line', x: 0, y: 0, points: [[0, 0], [-30, 10]], endArrowhead: null },
                { type: 'text', x: 0, y: 200, width: 40, height: 20, text: 'a\nb', fontSize: 16, textAlign: 'center' },
                { type: 'image', x: 0, y: 0, width: 5, height: 5, fileId: 'bad' }, { type: 'image', x: 0, y: 0, width: 5, height: 5, fileId: 'ok' }, { type: 'embeddable' },
            ],
            files: { bad: { dataURL: 'data:image/svg+xml;base64,AAAA' }, ok: { dataURL: 'data:image/png;base64,AAAA' } },
        }))!;
        expect(scene.shapes.map(shape => shape.type)).toEqual(['rectangle', 'arrow', 'line', 'text', 'image', 'image']);
        expect(scene.shapes[0]).toMatchObject({ stroke: '#1e1e1e', fill: 'none', dash: '8 6' });
        expect(scene.shapes.map(shape => shape.endArrow)).toEqual([undefined, true, false, undefined, undefined, undefined]);
        expect(scene.shapes.map(shape => shape.image)).toEqual([undefined, undefined, undefined, undefined, undefined, 'data:image/png;base64,AAAA']);
        expect(scene.bounds).toEqual({ x: -50, y: -20, width: 180, height: 260 });
        expect(parseExcalidraw('{')).toBeNull();
        expect(parseExcalidraw('{}')).toBeNull();
    });

    it('lets through colours and nothing that could fetch', () => {
        expect(['#fff', 'red', 'rgba(1, 2, 3, .5)'].map(color => safeColor(color, 'x'))).toEqual(['#fff', 'red', 'rgba(1, 2, 3, .5)']);
        expect(['url(#a)', 'var(--x)', 'red;fill:url(x)', 5].map(color => safeColor(color, 'x'))).toEqual(['x', 'x', 'x', 'x']);
    });
});

describe('parseDrawio', () => {
    const model = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
        <mxCell id="lane" value="Lane" style="swimlane;startSize=30;" vertex="1" parent="1"><mxGeometry x="100" y="100" width="200" height="200" as="geometry"/></mxCell>
        <mxCell id="a" value="&lt;b&gt;Start&lt;/b&gt;&lt;br&gt;now&lt;script&gt;" style="rounded=1;html=1;fillColor=#dae8fc;" vertex="1" parent="lane"><mxGeometry x="10" y="40" width="80" height="40" as="geometry"/></mxCell>
        <object id="b" label="Choice"><mxCell style="rhombus;" vertex="1" parent="1"><mxGeometry x="400" y="140" width="80" height="80" as="geometry"/></mxCell></object>
        <mxCell id="e" style="endArrow=classic;" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="300" y="160"/></Array></mxGeometry></mxCell>
        <mxCell id="l" value="yes" style="edgeLabel;html=1;" vertex="1" connectable="0" parent="e"><mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel>`;

    it('reads plain and compressed pages alike', async () => {
        const packed = Buffer.from(deflateRawSync(Buffer.from(encodeURIComponent(model)))).toString('base64');
        const pages = await parseDrawio(`<mxfile><diagram name="P &amp; 1">${model}</diagram><diagram name="P2">${packed}</diagram></mxfile>`);
        expect(pages.map(page => page.name)).toEqual(['P & 1', 'P2']);
        expect(pages[1].nodes).toEqual(pages[0].nodes);
        const [lane, start, choice] = pages[0].nodes;
        expect(lane).toMatchObject({ shape: 'swimlane', headerSize: 30 });
        expect(start).toMatchObject({ x: 110, y: 140, shape: 'rounded', lines: ['Start', 'now'], fill: '#dae8fc' });
        expect(choice).toMatchObject({ shape: 'diamond', lines: ['Choice'] });
        expect(pages[0].edges).toHaveLength(1);
        expect(pages[0].edges[0]).toMatchObject({ lines: ['yes'], endArrow: true });
        // The line ends on the outlines, not in the middle of the shapes.
        expect(pages[0].edges[0].points[0]).toEqual([190, 160]);
        expect(pages[0].edges[0].points[2][0]).toBeGreaterThanOrEqual(400);
    });

    it('stops a deflate bomb, cumulative multi-page bombs, parent cycles and foreign files', async () => {
        const bomb = Buffer.from(deflateRawSync(Buffer.alloc(9 * 1024 * 1024, 65))).toString('base64');
        await expect(parseDrawio(`<mxfile><diagram>${bomb}</diagram></mxfile>`)).rejects.toThrow(/too far/);
        // Cumulative budget across multiple pages (5 x 7 MiB = 35 MiB > 32 MiB cap).
        const page7m = Buffer.from(deflateRawSync(Buffer.alloc(7 * 1024 * 1024, 65))).toString('base64');
        const multiBomb = `<mxfile>${Array.from({ length: 6 }, (_, i) => `<diagram name="p${i}">${page7m}</diagram>`).join('')}</mxfile>`;
        await expect(parseDrawio(multiBomb)).rejects.toThrow(/too far/);
        const cycle = '<mxGraphModel><root><mxCell id="a" parent="b" vertex="1"><mxGeometry x="1" y="1" width="5" height="5"/></mxCell><mxCell id="b" parent="a" vertex="1"><mxGeometry x="1" y="1" width="5" height="5"/></mxCell></root></mxGraphModel>';
        expect((await parseDrawio(cycle))[0].nodes).toHaveLength(2);
        await expect(parseDrawio('<svg/>')).rejects.toThrow();
        expect(labelLines('<div>a&nbsp;b</div><div>c</div>', true)).toEqual(['a b', 'c']);
    });
});
