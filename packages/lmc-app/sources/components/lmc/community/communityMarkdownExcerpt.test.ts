import { describe, expect, it } from 'vitest';
import { stripMarkdownExcerpt } from './communityMarkdownExcerpt';

describe('stripMarkdownExcerpt', () => {
    it('strips headings, emphasis, inline code, links, lists, quotes, and code fences into clean single-line prose', () => {
        const input = [
            '### 使用痛点',
            '在输入框里想调用 `datawork-agent` 或 **核心技能** 时，需要手打名称。',
            '',
            '1. **最近使用**：优先展示近期技能',
            '- [x] 查看 [文档说明](https://example.com/docs)',
            '> 引用说明',
            '```ts',
            'const x = 1;',
            '```',
        ].join('\n');
        const out = stripMarkdownExcerpt(input);
        expect(out).not.toContain('###');
        expect(out).not.toContain('**');
        expect(out).not.toContain('`');
        expect(out).not.toContain('https://example.com/docs');
        expect(out).toContain('使用痛点');
        expect(out).toContain('datawork-agent');
        expect(out).toContain('核心技能');
        expect(out).toContain('文档说明');
        expect(out).toContain('引用说明');
    });

    it('handles empty or nullish input cleanly', () => {
        expect(stripMarkdownExcerpt('')).toBe('');
        expect(stripMarkdownExcerpt(null)).toBe('');
        expect(stripMarkdownExcerpt(undefined)).toBe('');
    });

    it('preserves math operators, SQL stars, and underscored code identifiers', () => {
        expect(stripMarkdownExcerpt('2 * 3 * 4 = 24')).toBe('2 * 3 * 4 = 24');
        expect(stripMarkdownExcerpt('SELECT * FROM a, b * c')).toBe('SELECT * FROM a, b * c');
        expect(stripMarkdownExcerpt('在 `__init__` 里调用 *x* 和 _y_')).toBe('在 __init__ 里调用 x 和 y');
    });
});
