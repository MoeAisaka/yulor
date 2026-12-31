import { describe, expect, it } from 'vitest';
import { BUILTIN_MARKETPLACE_CATALOG as catalog } from './catalog';

describe('optional DingTalk services', () => {
    it.each(['todo', 'calendar', 'contacts', 'oa-approval', 'report', 'group-chat', 'robot-msg'])(
        'registers %s exactly once with private configuration and no preset credentials', suffix => {
            const id = 'dingtalk-' + suffix;
            const matches = catalog.filter(item => item.id === id || item.mcp?.serverName === id);
            expect(matches).toHaveLength(1);
            const service = matches[0];
            expect(service).toMatchObject({
                id, kind: 'mcp', defaultPolicy: 'optional', docsUrl: 'https://mcp.dingtalk.com/',
                name: expect.stringMatching(/^钉钉/), nameEn: expect.stringMatching(/^DingTalk /),
                description: expect.stringMatching(/[一-鿿]/), descriptionEn: expect.stringMatching(/^[^一-鿿]+$/),
                mcp: { serverName: id, transport: 'http' },
            });
            expect(service.mcp?.fields).toEqual([
                expect.objectContaining({ key: 'url', target: 'url', secret: true, required: true,
                    placeholder: 'https://mcp-gw.dingtalk.com/server/...' }),
                expect.objectContaining({ key: 'authHeader', target: 'header', targetName: 'Authorization',
                    secret: true, required: false, valuePrefix: 'Bearer ' }),
            ]);
            expect(service.mcp?.fields).toEqual(catalog.find(item => item.id === 'dingtalk-docs')?.mcp?.fields);
            for (const field of service.mcp!.fields) expect(field).not.toHaveProperty('defaultValue');
        },
    );
});
