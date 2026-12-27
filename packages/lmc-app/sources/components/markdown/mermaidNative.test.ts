// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { MERMAID_CDN_URL, NATIVE_SVG_SANITIZER, nativeMermaidHtml } from './mermaidNative';

const clean = new Function('markup', `${NATIVE_SVG_SANITIZER}; return cleanSvg(markup);`) as (markup: string) => SVGElement | null;

describe('the native Mermaid page', () => {
    it('loads one exact release', () => {
        expect(MERMAID_CDN_URL).toMatch(/mermaid@\d+\.\d+\.\d+\//);
        expect(nativeMermaidHtml({ content: 'graph TD; A', background: '#fff', dark: false })).toContain(`<script src="${MERMAID_CDN_URL}">`);
    });
    it('puts the drawing on the page only once it is clean, and the source never as markup', () => {
        const html = nativeMermaidHtml({ content: '</script><img src=x onerror=alert(1)>', background: '#fff', dark: true });
        expect(html).not.toContain('innerHTML');
        expect(html).not.toContain('</script><img');
        expect(html.indexOf('cleanSvg(svg)')).toBeLessThan(html.indexOf('document.importNode(safe'));
        // The page's own code still parses once it went through the template.
        const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
        expect(code).toHaveLength(1);
        expect(() => new Function(code[0])).not.toThrow();
    });
    it('takes out whatever could run or lead away', () => {
        const svg = clean('<svg onload="a()"><script>x()</script><foreignObject><iframe src="https://e.example"></iframe></foreignObject><g ONCLICK="b()"><a href="javascript:x()"><text>A</text></a><a xlink:href=" java\nscript:x()"><text>B</text></a><image href="data:image/svg+xml,x"/><use href="#m"/><a href="https://ok.example/"><text>C</text></a></g><object data="x"></object><embed src="x"><base href="//e"><meta http-equiv="refresh"><link rel="x" href="y"><animate attributeName="href" values="javascript:x()"/></svg>')!;
        const out = svg.outerHTML;
        expect(out).not.toMatch(/script|foreignObject|iframe|object|embed|<base|<meta|<link|animate|onload|onclick|data:/i);
        expect(svg.textContent).toBe('ABC');
        expect(out).toContain('href="#m"');
        expect(out).toContain('https://ok.example/');
        expect(clean('no drawing')).toBeNull();
    });
});
