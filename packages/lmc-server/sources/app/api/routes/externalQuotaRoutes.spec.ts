import { describe, it, expect, vi } from 'vitest';
import {
    parseExternalQuotaTabsEnv,
    fetchExternalQuotaWidget,
    type ExternalQuotaTabConfig,
} from './externalQuotaRoutes';

describe('externalQuotaRoutes', () => {
    it('parses valid MCP and HTTP external tab configs and ignores invalid entries', () => {
        const tabs = parseExternalQuotaTabsEnv(JSON.stringify([
            {
                id: 'carrier',
                label: 'Carrier Data',
                protocol: 'mcp',
                url: 'http://127.0.0.1:4195/mcp',
                tool: 'quota_widget',
                roles: ['admin'],
            },
            {
                id: 'missing-tool',
                label: 'Broken MCP',
                protocol: 'mcp',
                url: 'http://127.0.0.1:4195/mcp',
            },
            {
                id: 'billing',
                label: 'Cloud Credits',
                protocol: 'http',
                url: 'http://127.0.0.1:8080/quota',
                roles: ['admin', 'co_admin'],
            },
        ]));

        expect(tabs).toHaveLength(2);
        expect(tabs[0]).toMatchObject({
            id: 'carrier',
            label: 'Carrier Data',
            protocol: 'mcp',
            tool: 'quota_widget',
            roles: ['admin'],
            authMode: 'forward-bearer',
        });
        expect(tabs[1]).toMatchObject({
            id: 'billing',
            protocol: 'http',
        });
    });

    it('invokes MCP Streamable HTTP tools/call and validates structuredContent', async () => {
        const mockFetch = vi.fn(async (input: any, init: any) => {
            expect(input).toBe('http://127.0.0.1:4195/mcp');
            expect(init.method).toBe('POST');
            expect(init.headers.Authorization).toBe('Bearer secret-token');
            const parsed = JSON.parse(init.body);
            expect(parsed).toMatchObject({
                jsonrpc: '2.0',
                method: 'tools/call',
                params: { name: 'quota_widget', arguments: {} },
            });
            return new Response(JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                result: {
                    content: [{ type: 'text', text: 'SIM 1: 40 GB' }],
                    structuredContent: {
                        title: 'Carrier Data',
                        footnote: 'Measured separately per plan.',
                        updatedAt: 1796780000,
                        stale: false,
                        cards: [{
                            id: 'sim-1',
                            title: 'Primary SIM',
                            icon: 'phone-portrait-outline',
                            stale: false,
                            footerText: '12/9 10:00',
                            metrics: [{
                                id: 'm1',
                                label: '5G Plan',
                                remainingText: '40',
                                totalText: 'GB left / 60 GB',
                                percent: 66.7,
                                tone: 'normal',
                                metaLeft: 'National',
                                metaRight: 'Expires 12/31',
                            }],
                        }],
                    },
                    isError: false,
                },
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        const tab: ExternalQuotaTabConfig = {
            id: 'carrier',
            label: 'Carrier Data',
            protocol: 'mcp',
            url: 'http://127.0.0.1:4195/mcp',
            tool: 'quota_widget',
            roles: ['admin'],
            authMode: 'forward-bearer',
            timeoutMs: 3000,
        };

        const res = await fetchExternalQuotaWidget(tab, 'Bearer secret-token', mockFetch as any);
        expect(res.ok).toBe(true);
        if (res.ok) {
            expect(res.data.cards).toHaveLength(1);
            expect(res.data.cards[0].icon).toBe('phone-portrait-outline');
            expect(res.data.cards[0].metrics[0].remainingText).toBe('40');
        }
    });

    it('maps upstream 403 and JSON-RPC -32003 errors cleanly to 403', async () => {
        const tab: ExternalQuotaTabConfig = {
            id: 'carrier',
            label: 'Carrier Data',
            protocol: 'mcp',
            url: 'http://127.0.0.1:4195/mcp',
            tool: 'quota_widget',
            roles: ['admin'],
            authMode: 'forward-bearer',
            timeoutMs: 3000,
        };

        const res1 = await fetchExternalQuotaWidget(
            tab,
            'Bearer member-token',
            (async () => new Response('{}', { status: 403 })) as any,
        );
        expect(res1).toEqual({ ok: false, status: 403, error: 'Forbidden' });

        const res2 = await fetchExternalQuotaWidget(
            tab,
            'Bearer member-token',
            (async () => new Response(JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                error: { code: -32003, message: 'Forbidden' },
            }), { status: 200 })) as any,
        );
        expect(res2).toEqual({ ok: false, status: 403, error: 'Forbidden' });
    });
});
