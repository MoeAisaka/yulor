import { describe, expect, it } from 'vitest';
import { parsePatchDocument } from './diffPreview';
import { filterHar, parseHar } from './harPreview';
import { parseNotebook } from './ipynbPreview';
import { detectLogLevel, parseLog } from './logPreview';
import { parseStructured, visibleTreeRows, type TreeNode } from './structuredTreePreview';

/** Tree as plain data, for readable expectations. */
const plain = (node: TreeNode | null): any => (!node ? null : node.type === 'list' ? node.children!.map(plain)
    : node.children ? Object.fromEntries(node.children.map((child, i) => [child.key ?? i, plain(child)])) : node.type === 'string' || node.type === 'element' ? node.value : `${node.type}:${node.value}`);
const yaml = (text: string) => plain(parseStructured(text, 'a.yaml'));
const toml = (text: string) => plain(parseStructured(text, 'a.toml'));

describe('parseNotebook', () => {
    it('reads cells and each output type without trusting declared types', () => {
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]).toString('base64');
        const notebook = parseNotebook(JSON.stringify({
            metadata: { kernelspec: { language: 'python' } },
            cells: [
                { cell_type: 'markdown', source: ['# T\n', 'x'] },
                { cell_type: 'code', execution_count: 3, source: 'print(1)', outputs: [
                    { output_type: 'stream', name: 'stderr', text: ['\u001b[31mred\u001b[0m\n'] },
                    { output_type: 'error', ename: 'E', evalue: 'bad', traceback: ['\u001b[1mtb\u001b[0m'] },
                    { output_type: 'display_data', data: { 'image/png': png, 'text/plain': 'fig' } },
                    { output_type: 'display_data', data: { 'image/png': 'PHNjcmlwdD4=', 'text/plain': 'fallback' } },
                    { output_type: 'display_data', data: { 'image/svg+xml': '<svg xmlns="http://www.w3.org/2000/svg"/>' } },
                    { output_type: 'execute_result', data: { 'text/html': ['<b>', 'x</b>'], 'text/plain': 'x' } },
                ] },
            ],
        }))!;
        expect(notebook.language).toBe('python');
        expect(notebook.cells[0]).toEqual({ type: 'markdown', source: '# T\nx' });
        expect(notebook.cells[1]).toMatchObject({ count: 3, outputs: [
            { type: 'stream', stderr: true, text: 'red\n' }, { type: 'error', traceback: 'tb' }, { type: 'image', mime: 'image/png' }, { type: 'text', text: 'fallback' }, { type: 'image', mime: 'image/svg+xml' }, { type: 'html', html: '<b>x</b>' },
        ] });
    });

    it('reads nbformat 3 and rejects other JSON', () => {
        expect(parseNotebook(JSON.stringify({ worksheets: [{ cells: [{ cell_type: 'heading', level: 2, source: 'H' }, { cell_type: 'code', input: '1', prompt_number: 1, outputs: [{ output_type: 'pyout', text: '1' }] }] }] }))!.cells)
            .toEqual([{ type: 'markdown', source: '## H' }, { type: 'code', source: '1', count: 1, outputs: [{ type: 'text', text: '1' }] }]);
        expect(parseNotebook('{"a":1}')).toBeNull();
        expect(parseNotebook('nope')).toBeNull();
    });
});

describe('parseHar', () => {
    const entry = (url: string, status: number, extra = {}) => ({ startedDateTime: '2025-01-01T00:00:00.000Z', time: 100, request: { method: 'get', url, headers: [{ name: 'A', value: 'b' }], queryString: [] }, response: { status, headers: [], content: { size: 10, mimeType: 'application/json; charset=utf-8', text: '{"a":1}' } }, timings: { blocked: -1, dns: 5, connect: 30, ssl: 20, send: 1, wait: 50, receive: 10 }, ...extra });
    it('reads entries, phases and bodies, and filters them', () => {
        const log = parseHar(JSON.stringify({ log: { entries: [entry('https://example.com/a?x=1', 200), entry('https://example.com/b', 404, { startedDateTime: '2025-01-01T00:00:01.000Z', response: { status: 404, content: { encoding: 'base64', mimeType: 'text/html', text: Buffer.from('<p>中</p>').toString('base64') } } }), entry('bad url', 503, { response: { status: 503, content: { encoding: 'base64', mimeType: 'image/png', text: 'AAAA' } } })] } }))!;
        expect(log.entries[0]).toMatchObject({ method: 'GET', host: 'example.com', path: '/a?x=1', status: 200, mime: 'application/json', size: 10, start: 0, responseBody: '{"a":1}' });
        expect(log.entries[0].phases.map(item => [item.phase, item.time])).toEqual([['dns', 5], ['connect', 10], ['ssl', 20], ['send', 1], ['wait', 50], ['receive', 10]]);
        expect(log.entries[1]).toMatchObject({ start: 1000, responseBody: '<p>中</p>' });
        expect(log.entries[2]).toMatchObject({ path: 'bad url', bodyOmitted: true, responseBody: '' });
        expect(log.duration).toBe(1100);
        expect(filterHar(log.entries, { query: '', status: '4xx', method: '' })).toHaveLength(1);
        expect(filterHar(log.entries, { query: '/A?', status: 'all', method: 'GET' })).toHaveLength(1);
        expect(parseHar('{}')).toBeNull();
    });
});

describe('parsePatchDocument', () => {
    it('totals several files and recognises binary ones', () => {
        const patch = parsePatchDocument(['diff --git a/x.ts b/x.ts', '--- a/x.ts', '+++ b/x.ts', '@@ -1,2 +1,3 @@ fn', ' a', '-b', '+c', '+d', 'diff --git a/p.png b/p.png', 'Binary files a/p.png and b/p.png differ', ''].join('\r\n'))!;
        expect(patch).toMatchObject({ additions: 2, deletions: 1 });
        expect(patch.files.map(file => [file.path, file.additions, file.deletions, file.binary || file.kind === 'binary'])).toEqual([['x.ts', 2, 1, false], ['p.png', 0, 0, true]]);
        expect(parsePatchDocument('hello')).toBeNull();
    });
});

describe('parseLog', () => {
    it('finds levels, times and continuation lines', () => {
        const log = parseLog('2025-01-01 10:00:00,123 ERROR boom\n  at foo()\nCaused by: x\n[warn] low\nlevel=info msg="no error here"\n{"level":"debug"}\nplain\n\u001b[32mINFO\u001b[0m ok');
        expect(log.lines.map(line => line.level)).toEqual(['error', 'error', 'error', 'warn', 'info', 'debug', null, 'info']);
        expect(log.counts).toEqual({ error: 3, warn: 1, info: 2, debug: 1 });
        expect(log.lines[0].time).toBe('2025-01-01 10:00:00,123');
        expect(log.lines[7].text).toBe('INFO ok');
        expect(detectLogLevel('the information was debugged')).toBeNull();
    });
    it('handles a large log quickly', () => {
        const started = Date.now();
        expect(parseLog('2025-01-01T00:00:00Z INFO request done\n'.repeat(200_000)).lines).toHaveLength(200_000);
        expect(Date.now() - started).toBeLessThan(3000);
    });
});

describe('YAML', () => {
    it('reads nested mappings, lists, scalars and comments', () => {
        expect(yaml(`# c\nname: app # trailing\nurl: http://x.y/#frag\nports:\n- 80\n- "443"\nenv:\n  A: yes\n  B: true\n  C: ~\n  D:\nsteps:\n  - name: build\n    run: make\n  - name: 'it''s'\n    with: {a: 1, "b c": [x, 'y']}\n  -\n    k: v\n  - - 1\n    - 2\nd: 2025-01-01\n`)).toEqual({
            name: 'app', url: 'http://x.y/#frag', ports: ['number:80', '443'], env: { A: 'yes', B: 'boolean:true', C: 'null:null', D: 'null:null' },
            steps: [{ name: 'build', run: 'make' }, { name: "it's", with: { a: 'number:1', 'b c': ['x', 'y'] } }, { k: 'v' }, ['number:1', 'number:2']], d: 'date:2025-01-01',
        });
    });
    it('reads block scalars, folded text, multi-line flow, anchors and several documents', () => {
        expect(yaml('a: |\n  x: 1\n\n    y\nb: >-\n  one\n  two\n\n  three\nc: first\n  second\nd: [1,\n  2]\ne: "q\\tz"\nf: last')).toEqual({ a: 'x: 1\n\n  y', b: 'one two\n\nthree', c: 'first second', d: ['number:1', 'number:2'], e: 'q\tz', f: 'last' });
        expect(yaml('base: &b\n  x: 1\nuse:\n  <<: *b\n  y: !!str 2')).toEqual({ base: { x: 'number:1' }, use: { '<<': '*b', y: 'number:2' } });
        expect(yaml('---\na: 1\n---\nb: 2\n')).toEqual([{ a: 'number:1' }, { b: 'number:2' }]);
    });
    it('gives up, rather than guessing, on what it does not know', () => {
        for (const text of ['just text', '# only\n**bold**', 'a: 1\n\tb: 2', '? complex\n: key', 'a: 1\n  b: 2', 'a: [1, 2', 'a: "open', '']) expect(yaml(text), text).toBeNull();
        expect(yaml('__proto__: 1\nconstructor: 2')).toEqual(Object.fromEntries([['__proto__', 'number:1'], ['constructor', 'number:2']]));
    });
});

describe('TOML', () => {
    it('reads tables, arrays of tables, inline tables and strings', () => {
        expect(toml(`title = "T\\u0041" # c\na.b = 1\n[owner]\nname = 'raw\\n'\ndob = 1979-05-27T07:32:00Z\nnums = [1, 2.5, # x\n  -3]\ntext = """\nline "q"\nnext"""\n[[p]]\nid = 1\n[p.sub]\nk = true\n[[p]]\nid = 2\npoint = { x = 1, "y z" = "2" }\n`)).toEqual({
            title: 'TA', a: { b: 'number:1' }, owner: { name: 'raw\\n', dob: 'date:1979-05-27T07:32:00Z', nums: ['number:1', 'number:2.5', 'number:-3'], text: 'line "q"\nnext' },
            p: [{ id: 'number:1', sub: { k: 'boolean:true' } }, { id: 'number:2', point: { x: 'number:1', 'y z': '2' } }],
        });
        for (const text of ['a = ', 'a = b', '[a', 'a = 1 b = 2', 'a']) expect(toml(text), text).toBeNull();
    });
});

describe('XML and plist', () => {
    it('reads elements, attributes and mixed text', () => {
        expect(plain(parseStructured('<?xml version="1.0"?><a x="1"><b>t &amp; u</b><c/>tail</a>', 'a.xml'))).toEqual({ a: { '@x': '1', b: 't & u', c: '', '#text': 'tail' } });
        expect(parseStructured('<a><b></a>', 'a.xml')).toBeNull();
    });
    it('unwraps property lists', () => {
        expect(plain(parseStructured('<?xml version="1.0"?><plist version="1.0"><dict><key>N</key><string>v</string><key>L</key><array><integer>1</integer><true/></array></dict></plist>', 'Info.plist'))).toEqual({ N: 'v', L: ['number:1', 'boolean:true'] });
    });
    it('stays linear on hostile long values', () => {
        const started = Date.now();
        for (const value of ['a'.repeat(1_000_000), '1'.repeat(1_000_000), `&${'a'.repeat(1_000_000)}`, `"${'\\\\'.repeat(400_000)}`, '['.repeat(99) + ' '.repeat(500_000)]) {
            parseStructured(`k: ${value}`, 'a.yaml');
            parseStructured(`k = ${value}`, 'a.toml');
        }
        expect(Date.now() - started).toBeLessThan(3000);
    });
    it('survives very deep nesting', () => {
        expect(parseStructured('<a>'.repeat(5000), 'a.xml')).toBeNull();
        expect(parseStructured(`a: ${'['.repeat(5000)}${']'.repeat(5000)}`, 'a.yaml')).toBeNull();
    });
});

describe('visibleTreeRows', () => {
    it('opens by state, or down to the matches while searching', () => {
        const root = parseStructured('a:\n  b: one\n  c: two\nd: three', 'a.yaml')!;
        expect(visibleTreeRows(root, () => false, '', 10).rows.map(row => row.label)).toEqual(['a', 'd']);
        expect(visibleTreeRows(root, () => true, '', 2)).toMatchObject({ more: true });
        const found = visibleTreeRows(root, () => false, 'TWO', 10);
        expect(found.rows.map(row => row.label)).toEqual(['a', 'c']);
        expect(found.matches).toBe(1);
    });
});
