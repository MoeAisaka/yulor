import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mcpRelayAuditStore } from './relayAudit';
import {
    classifyRelayTool,
    evaluateRelayToolCall,
    extractFigmaKeysFromString,
    extractResourceKeysFromArgs,
    inspectMcpRelayPostBody,
    normalizeRelayResourceKey,
} from './relayPolicy';
import { marketplaceStore, resetMarketplaceOAuthRuntimeStateForTests } from './store';
import type { McpRelayPolicy } from './types';

const FIGMA_POLICY: McpRelayPolicy = {
    enabled: true,
    preset: 'figma',
    defaultWritePolicy: 'deny',
    failClosedUnknownTools: true,
    requireResourceKeyForWrite: true,
    allowMemberPersonalResources: true,
    resourceRules: [
        {
            resourceKey: 'ProtDesignSys123',
            label: 'Design System Master',
            mode: 'read_only',
        },
        {
            resourceKey: 'TeamCamp456789',
            label: 'Campaign Workspace',
            mode: 'restricted_write',
            allowedAccountIds: ['designer-1'],
            allowedDepartments: ['Design'],
        },
    ],
};

describe('MCP Relay Policy (Figma shared-account governance Phase 1)', () => {
    let prevDataDir: string | undefined;
    let tempDir: string;

    beforeEach(() => {
        prevDataDir = process.env.DATA_DIR;
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-relay-policy-'));
        process.env.DATA_DIR = tempDir;
        resetMarketplaceOAuthRuntimeStateForTests();
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        resetMarketplaceOAuthRuntimeStateForTests();
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('classifies Figma preset read/write/blocked tools and fails closed on unknown tools', () => {
        expect(classifyRelayTool('get_design_context', FIGMA_POLICY)).toBe('read');
        expect(classifyRelayTool('figma_get_file_data', FIGMA_POLICY)).toBe('read');
        expect(classifyRelayTool('figma_take_screenshot', FIGMA_POLICY)).toBe('read');
        expect(classifyRelayTool('figma_set_text', FIGMA_POLICY)).toBe('write');
        expect(classifyRelayTool('figma_create_child', FIGMA_POLICY)).toBe('write');
        expect(classifyRelayTool('generate_figma_design', FIGMA_POLICY)).toBe('write');
        expect(classifyRelayTool('figma_execute', FIGMA_POLICY)).toBe('blocked');
        expect(classifyRelayTool('figma_execute_across_files', FIGMA_POLICY)).toBe('blocked');
        expect(classifyRelayTool('figma/figma_execute', FIGMA_POLICY)).toBe('blocked');
        expect(classifyRelayTool('mcp__figma__figma_execute', FIGMA_POLICY)).toBe('blocked');
        expect(classifyRelayTool('mystery_unlisted_tool', FIGMA_POLICY)).toBe('unknown');

        // Unknown tool is strictly denied even when defaultWritePolicy is allow_all or target is team_write!
        const permissivePolicy: McpRelayPolicy = {
            ...FIGMA_POLICY,
            defaultWritePolicy: 'allow_all',
            resourceRules: [{ resourceKey: 'OpenTeam12345', label: 'Open', mode: 'team_write' }],
        };
        const unkDeny = evaluateRelayToolCall(
            permissivePolicy,
            {},
            { accountId: 'alice', role: 'member', department: 'Engineering' },
            'mystery_unlisted_tool',
            { fileKey: 'OpenTeam12345' },
        );
        expect(unkDeny.allowed).toBe(false);
        expect(unkDeny.reason).toBe('unknown_tool_denied');

        // Deeply nested or malformed Figma URL args fail closed on write calls
        const deepNested = evaluateRelayToolCall(
            FIGMA_POLICY,
            { AlicePersonal01: { resourceKey: 'AlicePersonal01', label: 'A', ownerAccountId: 'alice', ownerName: 'Alice', createdAt: 1 } },
            { accountId: 'alice', role: 'member' },
            'figma_set_text',
            { fileKey: 'AlicePersonal01', a: { b: { c: { d: { e: { hidden: 'ProtDesignSys123' } } } } } },
        );
        expect(deepNested.allowed).toBe(false);
        expect(deepNested.reason).toBe('incomplete_resource_parse');

        const badFigmaUrl = evaluateRelayToolCall(
            FIGMA_POLICY,
            {},
            { accountId: 'alice', role: 'member' },
            'figma_set_text',
            { fileUrl: 'https://www.figma.com/unknown-path-no-key' },
        );
        expect(badFigmaUrl.allowed).toBe(false);
        expect(badFigmaUrl.reason).toBe('incomplete_resource_parse');

        // Valid Figma URL alongside a malformed second Figma URL or malformed /branch/ segment MUST still fail closed!
        const mixedValidAndBroken = evaluateRelayToolCall(
            FIGMA_POLICY,
            { AlicePersonal01: { resourceKey: 'AlicePersonal01', label: 'A', ownerAccountId: 'alice', ownerName: 'Alice', createdAt: 1 } },
            { accountId: 'alice', role: 'member' },
            'figma_set_text',
            { note: 'https://www.figma.com/design/AlicePersonal01/Ok and https://www.figma.com/unknown-path' },
        );
        expect(mixedValidAndBroken.allowed).toBe(false);
        expect(mixedValidAndBroken.reason).toBe('incomplete_resource_parse');

        const malformedBranch = evaluateRelayToolCall(
            FIGMA_POLICY,
            { AlicePersonal01: { resourceKey: 'AlicePersonal01', label: 'A', ownerAccountId: 'alice', ownerName: 'Alice', createdAt: 1 } },
            { accountId: 'alice', role: 'member' },
            'figma_set_text',
            { fileUrl: 'https://www.figma.com/design/AlicePersonal01/Ok/branch/bad' },
        );
        expect(malformedBranch.allowed).toBe(false);
        expect(malformedBranch.reason).toBe('incomplete_resource_parse');

        // Second /branch/ segment malformed after a valid first /branch/ segment must also fail closed!
        const secondMalformedBranch = evaluateRelayToolCall(
            FIGMA_POLICY,
            {
                AlicePersonal01: { resourceKey: 'AlicePersonal01', label: 'A', ownerAccountId: 'alice', ownerName: 'Alice', createdAt: 1 },
                ValidBranch123: { resourceKey: 'ValidBranch123', label: 'B', ownerAccountId: 'alice', ownerName: 'Alice', createdAt: 1 },
            },
            { accountId: 'alice', role: 'member' },
            'figma_set_text',
            { fileUrl: 'https://www.figma.com/design/AlicePersonal01/Ok/branch/ValidBranch123/branch/bad' },
        );
        expect(secondMalformedBranch.allowed).toBe(false);
        expect(secondMalformedBranch.reason).toBe('incomplete_resource_parse');
    });

    it('extracts canonical Figma fileKeys from direct args, URLs, branches, and nested arrays', () => {
        expect(extractFigmaKeysFromString('https://www.figma.com/design/AbCdEf123456/Home?node-id=1-2'))
            .toEqual(['AbCdEf123456']);
        expect(extractFigmaKeysFromString('https://www.figma.com/design/BaseKey12345/App/branch/BranchKey999/Page'))
            .toEqual(['BaseKey12345', 'BranchKey999']);
        expect(normalizeRelayResourceKey('https://www.figma.com/file/FileKey88888/Spec')).toBe('FileKey88888');
        expect(extractResourceKeysFromArgs({
            fileUrl: 'https://www.figma.com/design/ProtDesignSys123/Master',
            targetFileKey: 'PersonalKey777',
        }, FIGMA_POLICY)).toEqual(['ProtDesignSys123', 'PersonalKey777']);
    });

    it('enforces read-only protection, restricted department/account writes, personal claims, blocked tools, and full-admin override', () => {
        const claims = {
            AlicePersonal01: {
                resourceKey: 'AlicePersonal01',
                label: 'Alice Exploration',
                ownerAccountId: 'alice',
                ownerName: 'Alice',
                createdAt: 1000,
            },
        };
        const alice = { accountId: 'alice', role: 'member' as const, department: 'Engineering' };
        const bob = { accountId: 'bob', role: 'member' as const, department: 'Design' };
        const admin = { accountId: 'admin', role: 'admin' as const, department: 'Ops' };

        // Read allowed everywhere
        expect(evaluateRelayToolCall(FIGMA_POLICY, claims, alice, 'figma_get_file_data', { fileKey: 'ProtDesignSys123' }).allowed).toBe(true);

        // Read-only protected file blocks non-admin writes
        const roDeny = evaluateRelayToolCall(FIGMA_POLICY, claims, bob, 'figma_set_text', { fileKey: 'ProtDesignSys123' });
        expect(roDeny.allowed).toBe(false);
        expect(roDeny.reason).toBe('resource_read_only');

        // Restricted write allows Design dept (Bob), denies Engineering (Alice)
        expect(evaluateRelayToolCall(FIGMA_POLICY, claims, bob, 'figma_set_text', { fileKey: 'TeamCamp456789' }).allowed).toBe(true);
        const rwDeny = evaluateRelayToolCall(FIGMA_POLICY, claims, alice, 'figma_set_text', { fileKey: 'TeamCamp456789' });
        expect(rwDeny.allowed).toBe(false);
        expect(rwDeny.reason).toBe('resource_write_denied');

        // Personal claimed subproject: Alice can write, Bob cannot
        expect(evaluateRelayToolCall(FIGMA_POLICY, claims, alice, 'figma_create_child', { fileKey: 'AlicePersonal01' }).allowed).toBe(true);
        const otherDeny = evaluateRelayToolCall(FIGMA_POLICY, claims, bob, 'figma_create_child', { fileKey: 'AlicePersonal01' });
        expect(otherDeny.allowed).toBe(false);
        expect(otherDeny.reason).toBe('personal_resource_owned_by_other');

        // Cross-file smuggling (personal + protected in same args) is blocked!
        const smuggle = evaluateRelayToolCall(FIGMA_POLICY, claims, alice, 'figma_clone_node', {
            sourceFileKey: 'AlicePersonal01',
            targetFileKey: 'ProtDesignSys123',
        });
        expect(smuggle.allowed).toBe(false);
        expect(smuggle.reason).toBe('resource_read_only');

        // Write without fileKey fails closed
        const missingKey = evaluateRelayToolCall(FIGMA_POLICY, claims, alice, 'figma_set_text', { text: 'hi' });
        expect(missingKey.allowed).toBe(false);
        expect(missingKey.reason).toBe('missing_resource_key');

        // figma_execute blocked for members, allowed for full admin (audited)
        const execMember = evaluateRelayToolCall(FIGMA_POLICY, claims, bob, 'figma_execute', { code: '1+1' });
        expect(execMember.allowed).toBe(false);
        expect(execMember.reason).toBe('tool_blocked');
        const execAdmin = evaluateRelayToolCall(FIGMA_POLICY, claims, admin, 'figma_execute', { code: '1+1' });
        expect(execAdmin.allowed).toBe(true);
        expect(execAdmin.shouldAudit).toBe(true);
    });

    it('inspects JSON-RPC single and batch POST bodies and fails closed on invalid JSON or denied batch item', () => {
        const alice = { accountId: 'alice', role: 'member' as const, department: 'Engineering' };
        // Invalid JSON rejected 400 and audited!
        const bad = inspectMcpRelayPostBody(Buffer.from('{not-json'), FIGMA_POLICY, {}, alice);
        expect(bad.forward).toBe(false);
        expect(bad.httpStatus).toBe(400);
        expect(bad.auditedDecisions).toHaveLength(1);
        expect(bad.auditedDecisions[0].reason).toBe('invalid_json_rpc');

        // Empty body & non-object arguments fail closed and are audited!
        const emptyRes = inspectMcpRelayPostBody(Buffer.alloc(0), FIGMA_POLICY, {}, alice);
        expect(emptyRes.forward).toBe(false);
        expect(emptyRes.httpStatus).toBe(400);
        expect(emptyRes.auditedDecisions[0].reason).toBe('empty_json_rpc_body');

        const arrayArgRes = inspectMcpRelayPostBody(
            Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'figma_set_text', arguments: ['smuggled'] } })),
            FIGMA_POLICY,
            {},
            alice,
        );
        expect(arrayArgRes.forward).toBe(false);
        expect(arrayArgRes.auditedDecisions[0].reason).toBe('invalid_tool_arguments');

        // Batch containing one read and one unauthorized write rejects entire batch with JSON-RPC -32003
        const batchBody = Buffer.from(JSON.stringify([
            { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'figma_get_file_data', arguments: { fileKey: 'ProtDesignSys123' } } },
            { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'figma_set_text', arguments: { fileKey: 'ProtDesignSys123', text: 'hack' } } },
        ]));
        const batchRes = inspectMcpRelayPostBody(batchBody, FIGMA_POLICY, {}, alice);
        expect(batchRes.forward).toBe(false);
        expect(batchRes.httpStatus).toBe(200);
        expect(Array.isArray(batchRes.responseBody)).toBe(true);
        expect((batchRes.responseBody as any[])[0].error.code).toBe(-32003);
        expect(batchRes.auditedDecisions).toHaveLength(1);
        expect(batchRes.auditedDecisions[0].allowed).toBe(false);
    });

    it('persists personal claims with admin precedence and records bounded relay audit entries', () => {
        const created = marketplaceStore.createAdminCatalogItem('admin1', {
            kind: 'mcp',
            name: 'Shared Figma MCP',
            description: 'Team shared Figma MCP with proxy ACL',
            category: 'design',
            policy: 'optional',
            mcp: {
                serverName: 'team-figma',
                transport: 'http',
                url: 'https://mcp.figma.example/mcp',
                serverRelay: true,
                relayPolicy: FIGMA_POLICY,
                fields: [],
            },
        });

        // Member cannot claim an admin-protected project
        expect(() => marketplaceStore.claimPersonalRelayResource(
            created.id, 'alice', 'Alice', 'member', 'https://www.figma.com/design/ProtDesignSys123/Master', 'Hijack',
        )).toThrow(/已由管理员纳管/);

        // Member claims personal file via URL
        const claim = marketplaceStore.claimPersonalRelayResource(
            created.id, 'alice', 'Alice', 'member', 'https://www.figma.com/design/AliceOwn99988/Draft', 'My Draft',
        );
        expect(claim.resourceKey).toBe('AliceOwn99988');

        // Another member cannot hijack Alice's claim
        expect(() => marketplaceStore.claimPersonalRelayResource(
            created.id, 'bob', 'Bob', 'member', 'AliceOwn99988', 'Steal',
        )).toThrow(/已被其他成员登记/);

        // Audit store persists and filters entries
        mcpRelayAuditStore.append({
            itemId: created.id,
            serverName: 'team-figma',
            accountId: 'bob',
            displayName: 'Bob',
            department: 'Design',
            role: 'member',
            sessionId: 'sess-1',
            toolName: 'figma_set_text',
            category: 'write',
            resourceKeys: ['ProtDesignSys123'],
            decision: 'deny',
            reason: 'resource_read_only',
        });
        const denied = mcpRelayAuditStore.list({ itemId: created.id, decision: 'deny' });
        expect(denied).toHaveLength(1);
        expect(denied[0].reason).toBe('resource_read_only');
        expect(denied[0].entryHash).toMatch(/^[a-f0-9]{64}$/);
        expect(mcpRelayAuditStore.verifyChain()).toEqual({ ok: true, count: 1 });

        // Catalog view sanitizes sensitive relayPolicy ACL lists for members while keeping them for full admins
        const memberView = marketplaceStore.getView('alice', 'member');
        const memberFigma = memberView.items.find((it) => it.id === created.id);
        expect(memberFigma?.mcp?.relayPolicy?.enabled).toBe(true);
        expect(memberFigma?.mcp?.relayPolicy?.elevatedToolAccounts).toBeUndefined();
        expect(memberFigma?.mcp?.relayPolicy?.resourceRules?.[1]?.allowedAccountIds).toBeUndefined();
        expect(memberFigma?.mcp?.relayPolicy?.resourceRules?.[1]?.allowedDepartments).toBeUndefined();

        const adminView = marketplaceStore.getView('admin1', 'admin');
        const adminFigma = adminView.items.find((it) => it.id === created.id);
        expect(adminFigma?.mcp?.relayPolicy?.resourceRules?.[1]?.allowedAccountIds).toEqual(['designer-1']);

        // Deleting the catalog item purges all personal relay resource claims
        marketplaceStore.deleteAdminCatalogItem(created.id, 'admin');
        expect(() => marketplaceStore.listRelayResources(created.id, 'admin1', 'admin')).toThrow(/未找到/);
    });

    it('enforces MCP relay policy, personal resource claim routes, and admin-only audit route end-to-end via Fastify', async () => {
        const { default: Fastify } = await import('fastify');
        const { registerMarketplaceRoutes } = await import('./routes');
        const created = marketplaceStore.createAdminCatalogItem('admin1', {
            kind: 'mcp',
            name: 'Shared Figma MCP',
            description: 'Team Figma with relay ACL',
            category: 'design',
            policy: 'required',
            mcp: {
                serverName: 'team-figma',
                transport: 'http',
                url: 'https://mcp.figma.example/mcp',
                serverRelay: true,
                relayPolicy: FIGMA_POLICY,
                fields: [],
            },
        });

        const app = Fastify({ logger: false });
        const ADMIN_WEB = 'A'.repeat(43);
        const ALICE_WEB = 'B'.repeat(43);
        const ALICE_SESS = 'C'.repeat(43);
        registerMarketplaceRoutes(app, {
            origin: 'https://yulor.example.com',
            verifyToken: async (tok) => {
                if (tok === ADMIN_WEB) return { userId: 'admin1', kind: 'web' };
                if (tok === ALICE_WEB) return { userId: 'alice', kind: 'web' };
                if (tok === ALICE_SESS) return { userId: 'alice', kind: 'session', extras: { sessionId: 'sess-alice-1' } };
                return null;
            },
            loadAccountRole: async (id) => {
                if (id === 'admin1') return { id: 'admin1', role: 'admin', enabled: true };
                if (id === 'alice') return { id: 'alice', role: 'member', enabled: true };
                return null;
            },
            loadAccountIdentity: async (id) => ({
                accountId: id,
                displayName: id === 'alice' ? 'Alice' : 'Admin',
                topDeptName: id === 'alice' ? 'Engineering' : 'Ops',
                deptPath: id === 'alice' ? 'Engineering/Web' : 'Ops',
            }),
        });

        try {
            // 1. Member claims personal Figma project via web route
            const claimRes = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/items/${created.id}/relay-resources`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
                payload: { resourceKey: 'https://www.figma.com/design/AliceFile12345/Mock', label: 'Alice Mock' },
            });
            expect(claimRes.statusCode).toBe(200);
            expect(claimRes.json().claim.resourceKey).toBe('AliceFile12345');

            // 2. Member lists relay resources (sees own personal claim + protected rules without admin ACL member list)
            const listRes = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/items/${created.id}/relay-resources`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
            });
            expect(listRes.statusCode).toBe(200);
            expect(listRes.json().personalClaims).toHaveLength(1);
            expect(listRes.json().protectedRules[1].allowedAccountIds).toBeUndefined();

            // 3. Session POST to mcp-relay writing to read-only protected file short-circuits with JSON-RPC -32003 before upstream!
            const relayDeny = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/mcp-relay/${created.id}`,
                headers: { authorization: `Bearer ${ALICE_SESS}`, 'content-type': 'application/json' },
                payload: {
                    jsonrpc: '2.0',
                    id: 99,
                    method: 'tools/call',
                    params: { name: 'figma_set_text', arguments: { fileKey: 'ProtDesignSys123', text: 'bad' } },
                },
            });
            expect(relayDeny.statusCode).toBe(200);
            expect(relayDeny.json()).toMatchObject({
                jsonrpc: '2.0',
                id: 99,
                error: { code: -32003, data: { code: 'resource_read_only', toolName: 'figma_set_text' } },
            });

            // 4. Member cannot read admin relay audit; full admin sees the denied write attempt
            const memberAudit = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/admin/relay-audit',
                headers: { authorization: `Bearer ${ALICE_WEB}` },
            });
            expect(memberAudit.statusCode).toBe(403);

            const adminAudit = await app.inject({
                method: 'GET',
                url: `/v1/lmc/marketplace/admin/relay-audit?itemId=${created.id}`,
                headers: { authorization: `Bearer ${ADMIN_WEB}` },
            });
            expect(adminAudit.statusCode).toBe(200);
            expect(adminAudit.json().entries).toHaveLength(1);
            expect(adminAudit.json().entries[0]).toMatchObject({
                accountId: 'alice',
                sessionId: 'sess-alice-1',
                toolName: 'figma_set_text',
                decision: 'deny',
                reason: 'resource_read_only',
            });

            // 5. Member releases own personal claim
            const delRes = await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/marketplace/items/${created.id}/relay-resources/AliceFile12345`,
                headers: { authorization: `Bearer ${ALICE_WEB}` },
            });
            expect(delRes.statusCode).toBe(200);
            expect(delRes.json().removed).toBe(true);
        } finally {
            await app.close();
        }
    });
});
