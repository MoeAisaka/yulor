import { describe, expect, it } from 'vitest';
import { extractLiaisonResourceIds, tokenizeLiaisonText } from './liaisonLinks';

describe('liaisonLinks', () => {
    it('tokenizes full URLs, relative /resources/<id> paths, and bare res_ IDs while preserving surrounding prose', () => {
        const tokens = tokenizeLiaisonText(
            '请查看报告 /resources/res_abc12345，也可看 res_def67890。外部文档：https://docs.example.test/guide_(v2)！',
        );
        expect(tokens).toEqual([
            { kind: 'text', text: '请查看报告 ' },
            { kind: 'resource', text: '/resources/res_abc12345', resourceId: 'res_abc12345', href: '/resources/res_abc12345' },
            { kind: 'text', text: '，也可看 ' },
            { kind: 'resource', text: 'res_def67890', resourceId: 'res_def67890', href: '/resources/res_def67890' },
            { kind: 'text', text: '。外部文档：' },
            { kind: 'url', text: 'https://docs.example.test/guide_(v2)', href: 'https://docs.example.test/guide_(v2)' },
            { kind: 'text', text: '！' },
        ]);
    });

    it('detects resource IDs inside full http(s) resource center URLs and deduplicates across fields', () => {
        const ids = extractLiaisonResourceIds([
            '详见 https://hub.example.test/resources/res_11223344?from=liaison',
            '以及 /resources/res_11223344 和 res_55667788',
            '另外还有 res_9900aabb',
        ]);
        expect(ids).toEqual(['res_11223344', 'res_55667788', 'res_9900aabb']);
    });

    it('never linkifies unsafe javascript:/data: schemes or embedded word fragments', () => {
        const tokens = tokenizeLiaisonText('ignore javascript:alert(1) data:text/html,hi my_res_12345678 ok');
        expect(tokens).toEqual([{ kind: 'text', text: 'ignore javascript:alert(1) data:text/html,hi my_res_12345678 ok' }]);
        expect(extractLiaisonResourceIds(['my_res_12345678', 'javascript:alert(1)'])).toEqual([]);
    });

    it('trims long pathological trailing closing brackets in linear time without stalling', () => {
        const evil = `https://docs.example.test/page${')'.repeat(20_000)}`;
        const started = Date.now();
        const tokens = tokenizeLiaisonText(evil);
        expect(Date.now() - started).toBeLessThan(200);
        expect(tokens[0]).toEqual({
            kind: 'url',
            text: 'https://docs.example.test/page',
            href: 'https://docs.example.test/page',
        });
        expect(tokens[1]).toEqual({ kind: 'text', text: ')'.repeat(20_000) });
    });
});
