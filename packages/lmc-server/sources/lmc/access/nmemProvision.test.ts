import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveSharedAccountSlug, provisionMemberNmemSpace } from './nmemProvision';

describe('nmemProvision', () => {
    let server: http.Server;
    let baseUrl = '';
    const spaces: Array<Record<string, unknown>> = [
        { id: 'default', key: 'default', name: 'Default', defaultRetrievalMode: 'strict', sharedSpaceIds: [] },
    ];
    const profiles: Array<Record<string, unknown>> = [];
    const rules: Array<Record<string, unknown>> = [];
    const receivedAuthHeaders: string[] = [];

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                const body = raw ? JSON.parse(raw) : null;
                if (req.headers['x-nmem-api-key']) {
                    receivedAuthHeaders.push(String(req.headers['x-nmem-api-key']));
                }
                const pathOnly = (req.url ?? '/').split('?')[0];
                if (pathOnly === '/spaces' && req.method === 'GET') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ enabled: true, spaces }));
                    return;
                }
                if (pathOnly === '/spaces' && req.method === 'POST') {
                    spaces.push(body);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ enabled: true, spaces }));
                    return;
                }
                if (pathOnly === '/settings/agent-profiles' && req.method === 'GET') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ agentProfiles: profiles }));
                    return;
                }
                if (pathOnly === '/settings/agent-profiles' && req.method === 'POST') {
                    profiles.push(body);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(body));
                    return;
                }
                if (pathOnly === '/settings/rules' && req.method === 'GET') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ rules }));
                    return;
                }
                if (pathOnly === '/settings/rules' && req.method === 'POST') {
                    rules.push(body);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(body));
                    return;
                }
                res.writeHead(404).end();
            });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('derives deterministic non-default slugs', () => {
        expect(deriveSharedAccountSlug('acct_123', 'alice')).toBe('alice');
        expect(deriveSharedAccountSlug('acct_123', 'default')).toMatch(/^u-default-[a-f0-9]{6}$/);
        expect(deriveSharedAccountSlug('acct_123', '测试成员')).toMatch(/^u-[a-f0-9]{6}$/);
    });

    it('provisions strict space, camelCase agent profile, and boundary rule idempotently', async () => {
        const res1 = await provisionMemberNmemSpace({
            accountId: 'acct_member_01',
            username: 'alice',
            apiUrl: baseUrl,
            apiKey: 'secret-test-key',
        });
        expect(res1).toEqual({
            provisioned: true,
            spaceId: 'member-alice',
            agentId: 'member-alice-helper',
            ruleId: 'space-member-alice-boundary',
        });
        expect(spaces.find((s) => s.id === 'member-alice')).toMatchObject({
            id: 'member-alice',
            name: 'alice',
            defaultRetrievalMode: 'strict',
            sharedSpaceIds: [],
        });
        expect(profiles.find((p) => p.id === 'member-alice-helper')).toMatchObject({
            id: 'member-alice-helper',
            displayName: 'alice Assistant',
            defaultSpaceId: 'member-alice',
        });
        expect(rules.find((r) => r.id === 'space-member-alice-boundary')).toMatchObject({
            id: 'space-member-alice-boundary',
            scope: 'space',
            spaceId: 'member-alice',
            status: 'active',
        });
        expect(receivedAuthHeaders.every((h) => h === 'secret-test-key')).toBe(true);

        // Second call is strictly idempotent (no duplicate writes).
        const spaceCountBefore = spaces.length;
        const profileCountBefore = profiles.length;
        const ruleCountBefore = rules.length;
        const res2 = await provisionMemberNmemSpace({
            accountId: 'acct_member_01',
            username: 'alice',
            apiUrl: baseUrl,
            apiKey: 'secret-test-key',
        });
        expect(res2.provisioned).toBe(true);
        expect(spaces.length).toBe(spaceCountBefore);
        expect(profiles.length).toBe(profileCountBefore);
        expect(rules.length).toBe(ruleCountBefore);
    });
});
