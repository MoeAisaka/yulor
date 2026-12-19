import { describe, expect, it } from 'vitest';
import { parseMarkdown } from './parseMarkdown';
import { parseMarkdownSpans, spansLength } from './parseMarkdownSpans';

const linked = (markdown: string) => parseMarkdownSpans(markdown, false)
    .filter((span) => span.url)
    .map((span) => span.url);

describe('parseMarkdownSpans file links', () => {
    it('links a path written into prose', () => {
        expect(linked('已写入 /Volumes/Work/cases.json，请查收')).toEqual(['/Volumes/Work/cases.json']);
    });

    it('links a path in backticks, and leaves a command alone', () => {
        expect(linked('run `pnpm test` on `packages/app/index.tsx`')).toEqual(['packages/app/index.tsx']);
    });

    it('links inline code only when it clearly names a project file', () => {
        expect(linked('open `home_tx_and_rx.pcap`, `example.json` or <code>output.txt</code>')).toEqual([]);
        expect(linked('see `package.json`, `a.ts:42` and <code>src/b.ts</code>')).toEqual(['package.json', 'a.ts#L42', 'src/b.ts']);
        expect(linked('[report](output.txt)')).toEqual(['output.txt']);
    });

    it('leaves bare format extensions in inline code as plain code instead of clickable file links', () => {
        expect(linked('图片格式兼容：包含 `.jpeg` (954)、`.png` (292)、`.jpg` (37)、`.gif` (24)、`.jfif` (2)')).toEqual([]);
        expect(linked('支持 `.xlsx`、`.docx`、`.md` 与 `.json`，详见 `assets/demo.png` 和 `.env`')).toEqual([
            'assets/demo.png',
            '.env',
        ]);
    });

    it('keeps a url a url', () => {
        expect(linked('see https://example.com/a.json for the shape')).toEqual(['https://example.com/a.json']);
    });

    it('carries an explicit markdown link target through unchanged', () => {
        expect(linked('[清单](data/cases.json)')).toEqual(['data/cases.json']);
    });

    it('leaves the surrounding text in place', () => {
        const spans = parseMarkdownSpans('见 src/a.ts 第二段', false);
        expect(spans.map((span) => span.text).join('')).toBe('见 src/a.ts 第二段');
    });

    it('recursively parses inline code inside markdown links without exposing raw backticks', () => {
        const spans = parseMarkdownSpans('请查看 [`libraryLifecycle`](file:///Volumes/Work/Agent%20Workspace/src/lifecycle.ts#L5-L12)', false);
        expect(spans).toEqual([
            { styles: [], text: '请查看 ', url: null },
            {
                styles: ['code'],
                text: 'libraryLifecycle',
                url: 'file:///Volumes/Work/Agent%20Workspace/src/lifecycle.ts#L5-L12',
            },
        ]);
    });

    it('recursively parses inline code and links nested inside bold, italic, and strikethrough', () => {
        const spans = parseMarkdownSpans('**方案 A（含 `game_expansions` 与 [设计稿](https://example.com/a_(b))）** ~~旧版~~', false);
        expect(spans).toEqual([
            { styles: ['bold'], text: '方案 A（含 ', url: null },
            { styles: ['bold', 'code'], text: 'game_expansions', url: null },
            { styles: ['bold'], text: ' 与 ', url: null },
            { styles: ['bold'], text: '设计稿', url: 'https://example.com/a_(b)' },
            { styles: ['bold'], text: '）', url: null },
            { styles: [], text: ' ', url: null },
            { styles: ['strikethrough'], text: '旧版', url: null },
        ]);
    });

    it('preserves snake_case identifiers and arithmetic asterisks as literal text', () => {
        expect(parseMarkdownSpans('字段 is_completed_at 与 game_play_plans，尺寸 3 * 4 = 12', false)).toEqual([
            { styles: [], text: '字段 is_completed_at 与 game_play_plans，尺寸 3 * 4 = 12', url: null },
        ]);
    });

    it('converts <br>, <br/>, and <br /> into clean line breaks while trimming surrounding horizontal spaces', () => {
        const spans = parseMarkdownSpans(
            '❌ **不能！** <br>Free 档在 Codex 仅开放桌面端入门小模型 `GPT-6 Luna`<br/>第二行 <BR /> 第三行',
            false
        );
        expect(spans).toEqual([
            { styles: [], text: '❌ ', url: null },
            { styles: ['bold'], text: '不能！', url: null },
            { styles: [], text: '\nFree 档在 Codex 仅开放桌面端入门小模型 ', url: null },
            { styles: ['code'], text: 'GPT-6 Luna', url: null },
            { styles: [], text: '\n第二行\n第三行', url: null },
        ]);
    });

    it('keeps <br> literal inside backtick code, backslash escapes, HTML entities, and generics', () => {
        expect(parseMarkdownSpans('代码 `<br>`、转义 \\<br>、实体 &lt;br&gt; 与泛型 Array<string> / Map<s, b>', false)).toEqual([
            { styles: [], text: '代码 ', url: null },
            { styles: ['code'], text: '<br>', url: null },
            { styles: [], text: '、转义 <br>、实体 <br> 与泛型 Array<string> / Map<s, b>', url: null },
        ]);
    });

    it('parses paired inline HTML formatting tags, autolinks, and inline lists in table prose', () => {
        const spans = parseMarkdownSpans(
            '<strong>重点</strong> <em>说明</em> <del>废弃</del> <code>a &amp;&amp; b</code> <a href="https://example.com">官网</a> <https://openai.com>',
            false
        );
        expect(spans).toEqual([
            { styles: ['bold'], text: '重点', url: null },
            { styles: [], text: ' ', url: null },
            { styles: ['italic'], text: '说明', url: null },
            { styles: [], text: ' ', url: null },
            { styles: ['strikethrough'], text: '废弃', url: null },
            { styles: [], text: ' ', url: null },
            { styles: ['code'], text: 'a && b', url: null },
            { styles: [], text: ' ', url: null },
            { styles: [], text: '官网', url: 'https://example.com' },
            { styles: [], text: ' ', url: null },
            { styles: [], text: 'https://openai.com', url: 'https://openai.com' },
        ]);

        const listSpans = parseMarkdownSpans('规则如下 <ul><li><b>第一条</b></li><li>第二条&#124;补充</li></ul>', false);
        expect(listSpans.map((s) => s.text).join('')).toBe('规则如下\n• 第一条\n• 第二条|补充');
    });

    it('measures spansLength by the widest visual line rather than summing across <br> line breaks', () => {
        const multiLine = parseMarkdownSpans('第一行<br>第二行更长一些<br>三', false);
        const longestSingleLine = parseMarkdownSpans('第二行更长一些', false);
        expect(spansLength(multiLine)).toBe(spansLength(longestSingleLine));
    });

    it('parses inline math ($...$, \\(...\\), $$...$$) including nested inside bold, italic, and links', () => {
        const spans = parseMarkdownSpans(
            String.raw`**加粗 $x_1 + x_2$** 与 *斜体 $a * b$*、链接 [$E=mc^2$](https://example.com) 及 \(\alpha + \beta\) 和行内 $$\sum_{i=1}^n i$$`,
            false
        );
        expect(spans).toEqual([
            { styles: ['bold'], text: '加粗 ', url: null },
            { styles: ['bold'], text: 'x_1 + x_2', url: null, math: 'inline' },
            { styles: [], text: ' 与 ', url: null },
            { styles: ['italic'], text: '斜体 ', url: null },
            { styles: ['italic'], text: 'a * b', url: null, math: 'inline' },
            { styles: [], text: '、链接 ', url: null },
            { styles: [], text: 'E=mc^2', url: 'https://example.com', math: 'inline' },
            { styles: [], text: ' 及 ', url: null },
            { styles: [], text: String.raw`\alpha + \beta`, url: null, math: 'inline' },
            { styles: [], text: ' 和行内 ', url: null },
            { styles: [], text: String.raw`\sum_{i=1}^n i`, url: null, math: 'display' },
        ]);
    });

    it('avoids false positives on currency amounts, shell variables, escaped dollars, code spans, and footnotes', () => {
        expect(
            parseMarkdownSpans('满月 $100，Batch 仅 $1.00 输入 / $0.05 缓存命中 / $5.00 输出 per 1M', false)
        ).toEqual([
            { styles: [], text: '满月 $100，Batch 仅 $1.00 输入 / $0.05 缓存命中 / $5.00 输出 per 1M', url: null },
        ]);

        // Currency earlier on the same line must NOT block a real formula later on the line
        expect(
            parseMarkdownSpans('满月额度 $100，计算公式为 $x + y = 100$。', false)
        ).toEqual([
            { styles: [], text: '满月额度 $100，计算公式为 ', url: null },
            { styles: [], text: 'x + y = 100', url: null, math: 'inline' },
            { styles: [], text: '。', url: null },
        ]);

        expect(parseMarkdownSpans('区间 $10~$20，月费 $10/mo | $20/mo', false)).toEqual([
            { styles: [], text: '区间 $10~$20，月费 $10/mo | $20/mo', url: null },
        ]);

        expect(parseMarkdownSpans('环境变量 $PATH:$HOME 与 ${FOO}/${BAR}，转义 \\$100，代码 `$x + y$`，脚注 \\[1\\]', false)).toEqual([
            { styles: [], text: '环境变量 $PATH:$HOME 与 ${FOO}/${BAR}，转义 $100，代码 ', url: null },
            { styles: ['code'], text: '$x + y$', url: null },
            { styles: [], text: '，脚注 [1]', url: null },
        ]);
    });

    it('measures spansLength of LaTeX math by rendered plain text instead of raw macro source', () => {
        const mathSpans = parseMarkdownSpans(String.raw`$\mathbf{36.5\text{cm}}$`, false);
        const plainSpans = parseMarkdownSpans('36.5cm', false);
        expect(spansLength(mathSpans)).toBe(spansLength(plainSpans));
    });

    it('parses <small> with nested inline code (table balance cell) and stops over-counting raw tags in spansLength', () => {
        const spans = parseMarkdownSpans('`$1,037.58`<br><small>（余额 `$1,062.94`）</small>', false);
        expect(spans).toEqual([
            { styles: ['code'], text: '$1,037.58', url: null },
            { styles: [], text: '\n', url: null },
            { styles: ['small'], text: '（余额 ', url: null },
            { styles: ['small', 'code'], text: '$1,062.94', url: null },
            { styles: ['small'], text: '）', url: null },
        ]);
        const plainEquiv = parseMarkdownSpans('`$1,037.58`<br>（余额 `$1,062.94`）', false);
        expect(spansLength(spans)).toBe(spansLength(plainEquiv));
    });

    it('parses additional safe inline HTML phrasing tags, styles, comments, and preserves dangerous tags literally', () => {
        const spans = parseMarkdownSpans(
            '<u>下划线</u> <ins>新增</ins> x<sup>2</sup> H<sub>2</sub>O <mark>重点</mark> <font color="red">异常</font> <abbr title="API">API</abbr> <samp>ok</samp> <var>n</var><wbr><!-- hidden -->',
            false,
        );
        expect(spans).toEqual([
            { styles: ['underline'], text: '下划线', url: null },
            { styles: [], text: ' ', url: null },
            { styles: ['underline'], text: '新增', url: null },
            { styles: [], text: ' x', url: null },
            { styles: ['sup'], text: '2', url: null },
            { styles: [], text: ' H', url: null },
            { styles: ['sub'], text: '2', url: null },
            { styles: [], text: 'O ', url: null },
            { styles: ['mark'], text: '重点', url: null },
            { styles: [], text: ' ', url: null },
            { styles: [], text: '异常', url: null, tone: 'danger' },
            { styles: [], text: ' API ', url: null },
            { styles: ['code'], text: 'ok', url: null },
            { styles: [], text: ' ', url: null },
            { styles: ['italic'], text: 'n', url: null },
        ]);

        const paragraphs = parseMarkdownSpans('<p>第一行</p><p>第二行</p>', false);
        expect(paragraphs).toEqual([{ styles: [], text: '第一行\n第二行', url: null }]);

        const unsafe = parseMarkdownSpans('<script>alert(1)</script> Array<small>', false);
        expect(unsafe).toEqual([{ styles: [], text: '<script>alert(1)</script> Array<small>', url: null }]);
    });

    it('decodes extended HTML named entities with case sensitivity for arrow variants', () => {
        const spans = parseMarkdownSpans(
            '误差 &plusmn;0.5&permil;，条件 x &ge; 1 &amp;&amp; y &le; 2 &rArr; 趋势 &uarr;/&darr;（&euro;10 &middot; &vert;）&rarr; OK',
            false,
        );
        expect(spans).toEqual([
            { styles: [], text: '误差 ±0.5‰，条件 x ≥ 1 && y ≤ 2 ⇒ 趋势 ↑/↓（€10 · |）→ OK', url: null },
        ]);
    });

    it('handles nested *** closing emphasis runs and avoids bolding spaced ** operators', () => {
        expect(parseMarkdownSpans('**粗体与*斜体***', false)).toEqual([
            { styles: ['bold'], text: '粗体与', url: null },
            { styles: ['bold', 'italic'], text: '斜体', url: null },
        ]);
        expect(parseMarkdownSpans('*斜体与**粗体***', false)).toEqual([
            { styles: ['italic'], text: '斜体与', url: null },
            { styles: ['italic', 'bold'], text: '粗体', url: null },
        ]);
        expect(parseMarkdownSpans('2 ** 3 + 4 ** 5 = 1032', false)).toEqual([
            { styles: [], text: '2 ** 3 + 4 ** 5 = 1032', url: null },
        ]);
    });
});

describe('semantic text tones', () => {
    const tones = (markdown: string) => parseMarkdownSpans(markdown, false).map((span) => [span.text, span.tone]);

    it.each([
        ['<span data-tone="accent">x</span>', 'accent'],
        ['<span class="note tone-success">x</span>', 'success'],
        ['<font color="orange">x</font>', 'warning'],
        ["<span style='font-weight:700; COLOR : Crimson !important'>x</span>", 'danger'],
        ['<FONT color=grey>x</FONT>', 'muted'],
    ])('maps %s to %s', (markdown, tone) => {
        expect(tones(markdown)).toEqual([['x', tone]]);
    });

    it.each([
        '<span style="color:#ff0000">x</span>',
        '<span style="color:rgb(255,0,0)">x</span>',
        '<span style="background-color:red">x</span>',
        '<span style="background:red">x</span>',
        '<span style="color:var(--danger)">x</span>',
        '<font color="hotpink">x</font>',
        '<span data-color="red">x</span>',
        '<span data-tone="constructor">x</span>',
        '<b data-tone="danger">x</b>',
    ])('gives %s no colour', (markdown) => {
        expect(tones(markdown)).toEqual([['x', undefined]]);
    });

    it('tints nested bold, code and links, and lets an inner tone win', () => {
        expect(parseMarkdownSpans('a <span data-tone="accent">b **c** `d` [e](https://example.com) <span data-tone="danger">f</span></span> g', false)).toEqual([
            { styles: [], text: 'a ', url: null },
            { styles: [], text: 'b ', url: null, tone: 'accent' },
            { styles: ['bold'], text: 'c', url: null, tone: 'accent' },
            { styles: [], text: ' ', url: null, tone: 'accent' },
            { styles: ['code'], text: 'd', url: null, tone: 'accent' },
            { styles: [], text: ' ', url: null, tone: 'accent' },
            { styles: [], text: 'e', url: 'https://example.com', tone: 'accent' },
            { styles: [], text: ' ', url: null, tone: 'accent' },
            { styles: [], text: 'f', url: null, tone: 'danger' },
            { styles: [], text: ' g', url: null },
        ]);
        expect(parseMarkdownSpans('**a <span class="tone-warning">b</span>**', false)).toEqual([
            { styles: ['bold'], text: 'a ', url: null },
            { styles: ['bold'], text: 'b', url: null, tone: 'warning' },
        ]);
    });

    it('stays off for plain user text, in every kind of block', () => {
        const red = '<span data-tone="danger">x</span>';
        const markdown = [`# ${red}`, '', red, '', `- ${red}`, '', `1. ${red}`, '', '| a |', '| - |', `| ${red} |`, '', `<details><summary>${red}</summary>`, 'y', '</details>'].join('\n');
        const count = (allowTones?: boolean) => JSON.stringify(parseMarkdown(markdown, { allowTones })).match(/"tone":"danger"/g)?.length ?? 0;
        expect(count()).toBe(6);
        expect(count(false)).toBe(0);
    });
});
