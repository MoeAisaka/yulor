import { describe, expect, it } from 'vitest';
import { parseMarketplaceRecommendBlock } from './parseMarketplaceRecommend';
import { parseMarkdown } from './parseMarkdown';

describe('parseMarketplaceRecommendBlock', () => {
    it('parses structured items object, trims whitespace, deduplicates by case-insensitive id, and caps at 5', () => {
        const raw = JSON.stringify({
            items: [
                { id: 'community-skill-a', reason: '  Accelerates SQL\nqueries  ' },
                { id: 'COMMUNITY-SKILL-A', reason: 'duplicate' },
                { slug: 'host-mcp-b', reason: 'Direct schema lookup' },
                'skill-c',
                { id: 'skill-d' },
                { id: 'skill-e' },
                { id: 'skill-f-over-cap' },
            ],
        });
        expect(parseMarketplaceRecommendBlock(raw, true)).toEqual([
            { id: 'community-skill-a', reason: 'Accelerates SQL queries' },
            { id: 'host-mcp-b', reason: 'Direct schema lookup' },
            { id: 'skill-c' },
            { id: 'skill-d' },
            { id: 'skill-e' },
        ]);
    });

    it('returns null while streaming (unclosed), on invalid JSON, or on unsafe ids', () => {
        expect(parseMarketplaceRecommendBlock('{"items":[{"id":"skill-a"}]}', false)).toBeNull();
        expect(parseMarketplaceRecommendBlock('{not-json', true)).toBeNull();
        expect(parseMarketplaceRecommendBlock('{"items":[{"id":"<script>alert(1)</script>"}]}', true)).toBeNull();
        expect(parseMarketplaceRecommendBlock('{"items":[]}', true)).toBeNull();
    });

    it('gates yulor-recommend and lmc-ui parsing strictly via MarkdownParseOptions', () => {
        const md = [
            'Intro text',
            '',
            '```yulor-recommend',
            '{"items":[{"id":"datawork-agent","reason":"Fast warehouse query"}]}',
            '```',
            '',
            '```lmc-ui id=demo title="Demo"',
            '<p>Hi</p>',
            '```',
        ].join('\n');

        const assistantBlocks = parseMarkdown(md, { allowRecommendations: true, allowInteractive: true });
        expect(assistantBlocks.some((b) => b.type === 'marketplace-recommend')).toBe(true);
        expect(assistantBlocks.some((b) => b.type === 'interactive')).toBe(true);

        const communityBlocks = parseMarkdown(md, { allowRecommendations: false, allowInteractive: false });
        expect(communityBlocks.some((b) => b.type === 'marketplace-recommend')).toBe(false);
        expect(communityBlocks.some((b) => b.type === 'interactive')).toBe(false);
    });
});
