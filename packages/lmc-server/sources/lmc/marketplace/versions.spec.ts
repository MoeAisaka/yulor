import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerMarketplaceRoutes } from './routes';

const ORIGIN = 'https://yulor.example.test';

const TOKENS: Record<string, { userId: string; kind: string; extras?: unknown }> = {
    'admin-web': { userId: 'acct_admin', kind: 'web' },
    'coadmin-web': { userId: 'acct_coadmin', kind: 'web' },
    'author-web': { userId: 'acct_author', kind: 'web' },
    'reader-web': { userId: 'acct_reader', kind: 'web' },
    'outside-web': { userId: 'acct_outside', kind: 'web' },
    'group-bot': { userId: 'acct_author', kind: 'session', extras: { sessionId: 's-grp', machineId: 'm1', botMode: 'group' } },
};

const ACCOUNTS: Record<string, { id: string; role: 'admin' | 'co_admin' | 'member'; enabled: boolean }> = {
    acct_admin: { id: 'acct_admin', role: 'admin', enabled: true },
    acct_coadmin: { id: 'acct_coadmin', role: 'co_admin', enabled: true },
    acct_author: { id: 'acct_author', role: 'member', enabled: true },
    acct_reader: { id: 'acct_reader', role: 'member', enabled: true },
    acct_outside: { id: 'acct_outside', role: 'member', enabled: true },
};

const PROFILES: Record<string, { name: string; department?: string }> = {
    acct_admin: { name: 'Admin User', department: 'Platform' },
    acct_coadmin: { name: 'CoAdmin User', department: 'Platform' },
    acct_author: { name: 'Alex Author', department: 'Engineering' },
    acct_reader: { name: 'Riley Reader', department: 'Engineering' },
    acct_outside: { name: 'Sam Sales', department: 'Sales' },
};

const DEPTS: Record<string, string[]> = {
    acct_admin: ['dept_root', 'dept_eng'],
    acct_coadmin: ['dept_root', 'dept_eng'],
    acct_author: ['dept_root', 'dept_eng'],
    acct_reader: ['dept_root', 'dept_eng'],
    acct_outside: ['dept_root', 'dept_sales'],
};

async function call(app: FastifyInstance, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, token: string, payload?: unknown) {
    return app.inject({
        method,
        url,
        headers: {
            authorization: `Bearer ${token}`,
            origin: ORIGIN,
            ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {}),
    });
}

describe('marketplace capability version maintenance', () => {
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;
    let tempDir = '';
    let app: FastifyInstance;
    const auditLogs: Array<{ actorId: string; action: string; detail?: Record<string, unknown> }> = [];

    beforeEach(async () => {
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-mp-versions-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        auditLogs.length = 0;

        app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            loadAuthorProfile: async (userId) => PROFILES[userId] ?? null,
            loadAccountAudienceContext: async (userId) => ({ deptIds: DEPTS[userId] ?? [] }),
            onAdminMutation: async (evt) => {
                auditLogs.push({ actorId: evt.actorId, action: evt.action, detail: evt.detail });
            },
        });
        await app.ready();
    });

    afterEach(async () => {
        await app.close();
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('tracks personal versions, skips toggle-only patches, rolls back monotonically, enforces ownership and caps history at 20', async () => {
        const created = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'my-code-review',
            kind: 'skill',
            name: 'Code Review Guide',
            description: 'Initial guide',
            skill: { slug: 'my-code-review', content: '# v1\nCheck types.' },
        });
        expect(created.statusCode).toBe(200);
        expect(created.json().item).toMatchObject({
            id: 'my-code-review',
            version: 1,
            versionCount: 1,
            canEdit: true,
            editableItemId: 'my-code-review',
            editableScope: 'personal',
        });

        // Toggle-only patch must NOT bump version.
        const toggled = await call(app, 'PATCH', '/v1/lmc/marketplace/custom/my-code-review', 'author-web', { enabled: false });
        expect(toggled.statusCode).toBe(200);
        expect(toggled.json().item.version).toBe(1);
        expect(toggled.json().item.versionCount).toBe(1);

        // Substantive update bumps v1 -> v2 with changeNote and actorName.
        const v2 = await call(app, 'PATCH', '/v1/lmc/marketplace/custom/my-code-review', 'author-web', {
            description: 'Expanded checklist',
            changeNote: 'Added security checks',
            skill: { slug: 'my-code-review', content: '# v2\nCheck types and security.' },
        });
        expect(v2.statusCode).toBe(200);
        expect(v2.json().item).toMatchObject({
            version: 2,
            versionCount: 2,
            latestChangeNote: 'Added security checks',
        });

        // Another user cannot view or roll back the author's personal item.
        expect((await call(app, 'GET', '/v1/lmc/marketplace/custom/my-code-review/versions', 'reader-web')).statusCode).toBe(404);
        expect((await call(app, 'POST', '/v1/lmc/marketplace/custom/my-code-review/rollback', 'reader-web', { targetVersion: 1 })).statusCode).toBe(404);

        // Rollback to current version is rejected; nonexistent version returns 404.
        expect((await call(app, 'POST', '/v1/lmc/marketplace/custom/my-code-review/rollback', 'author-web', { targetVersion: 2 })).statusCode).toBe(400);
        expect((await call(app, 'POST', '/v1/lmc/marketplace/custom/my-code-review/rollback', 'author-web', { targetVersion: 99 })).statusCode).toBe(404);

        // Rollback v2 -> v1 produces v3 with rolledBackFromVersion = 1.
        const rolled = await call(app, 'POST', '/v1/lmc/marketplace/custom/my-code-review/rollback', 'author-web', {
            targetVersion: 1,
            changeNote: 'Revert noisy rule',
        });
        expect(rolled.statusCode).toBe(200);
        expect(rolled.json()).toMatchObject({
            currentVersion: 3,
            rolledBackFromVersion: 1,
        });
        expect(rolled.json().item.skill.content).toBe('# v1\nCheck types.');
        expect(rolled.json().item.version).toBe(3);

        const list = await call(app, 'GET', '/v1/lmc/marketplace/custom/my-code-review/versions', 'author-web');
        expect(list.statusCode).toBe(200);
        expect(list.json().versions.map((v: any) => v.version)).toEqual([3, 2, 1]);
        expect(list.json().versions[0]).toMatchObject({
            version: 3,
            actorName: 'Alex Author',
            changeNote: 'Revert noisy rule',
            rolledBackFromVersion: 1,
        });

        // Cap history cleanly at 20 versions.
        for (let i = 4; i <= 24; i++) {
            const res = await call(app, 'PATCH', '/v1/lmc/marketplace/custom/my-code-review', 'author-web', {
                changeNote: `Iteration ${i}`,
                skill: { slug: 'my-code-review', content: `# v${i}\nBody ${i}` },
            });
            expect(res.statusCode).toBe(200);
        }
        const capped = (await call(app, 'GET', '/v1/lmc/marketplace/custom/my-code-review/versions', 'author-web')).json();
        expect(capped.currentVersion).toBe(24);
        expect(capped.versions).toHaveLength(20);
        expect(capped.versions[0].version).toBe(24);
        expect(capped.versions[19].version).toBe(5);
    });

    it('lazily bootstraps v1 history for legacy items created before versioning existed', async () => {
        await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'legacy-ctx',
            kind: 'context',
            name: 'Legacy Context',
            description: 'Pre-versioning record',
            context: { slug: 'legacy-ctx', content: 'Original v1 rules' },
        });
        // Strip version/versions directly on disk to simulate pre-v2.10.90 storage.
        const filePath = join(tempDir, 'lmc-marketplace.json');
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        delete raw.accounts.acct_author.customItems['legacy-ctx'].version;
        delete raw.accounts.acct_author.customItems['legacy-ctx'].versions;
        writeFileSync(filePath, JSON.stringify(raw, null, 2));

        const before = await call(app, 'GET', '/v1/lmc/marketplace/custom/legacy-ctx/versions', 'author-web');
        expect(before.statusCode).toBe(200);
        expect(before.json().versions).toHaveLength(1);
        expect(before.json().versions[0].version).toBe(1);
        expect(before.json().versions[0].snapshot.context.content).toBe('Original v1 rules');

        const edited = await call(app, 'PATCH', '/v1/lmc/marketplace/custom/legacy-ctx', 'author-web', {
            changeNote: 'Modernized rules',
            context: { slug: 'legacy-ctx', content: 'Updated v2 rules' },
        });
        expect(edited.statusCode).toBe(200);
        expect(edited.json().item.version).toBe(2);

        const rolled = await call(app, 'POST', '/v1/lmc/marketplace/custom/legacy-ctx/rollback', 'author-web', { targetVersion: 1 });
        expect(rolled.statusCode).toBe(200);
        expect(rolled.json().item.context.content).toBe('Original v1 rules');
    });

    it('syncs community versions without leaking pre-share secrets or rejected/unreviewed drafts to readers', async () => {
        // v1 contains a private token; v2 removes it before sharing.
        const fakeSecret = 'sk-' + '1234567890abcdef1234567890abcdef';
        await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            id: 'shared-guide',
            kind: 'skill',
            name: 'API Spec Guide',
            description: 'Team guide',
            skill: { slug: 'shared-guide', content: `Draft token ${fakeSecret}` },
        });
        await call(app, 'PATCH', '/v1/lmc/marketplace/custom/shared-guide', 'author-web', {
            changeNote: 'Scrubbed draft secret',
            skill: { slug: 'shared-guide', content: '# Clean v2\nPublic API rules.' },
        });

        const sharedRes = await call(app, 'POST', '/v1/lmc/marketplace/custom/shared-guide/share', 'author-web', { shared: true });
        expect(sharedRes.statusCode).toBe(200);
        const sharedId = sharedRes.json().item.personal.communityShare.sharedItemId;

        // First share must NOT expose private pre-share changeNote; reject v2, edit v3, edit v4, approve v4.
        const rejected = await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/review`, 'coadmin-web', {
            action: 'reject',
            reason: 'Too brief',
        });
        expect(rejected.statusCode).toBe(200);

        await call(app, 'PATCH', '/v1/lmc/marketplace/custom/shared-guide', 'author-web', {
            changeNote: 'Intermediate unreviewed v3',
            skill: { slug: 'shared-guide', content: '# Unreviewed v3\nHalfway draft.' },
        });
        await call(app, 'PATCH', '/v1/lmc/marketplace/custom/shared-guide', 'author-web', {
            changeNote: 'Ready v4',
            skill: { slug: 'shared-guide', content: '# Approved v4\nComplete public API rules.' },
        });

        // Approve v4: reader MUST see ONLY approved v4 (never rejected v2 or unreviewed v3 or pre-share v1).
        const approved = await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/review`, 'coadmin-web', { action: 'approve' });
        expect(approved.statusCode).toBe(200);

        const readerHist = await call(app, 'GET', `/v1/lmc/marketplace/community/${sharedId}/versions`, 'reader-web');
        expect(readerHist.statusCode).toBe(200);
        expect(readerHist.json().canEdit).toBe(false);
        expect(readerHist.json().versions.map((v: any) => v.version)).toEqual([4]);
        expect(JSON.stringify(readerHist.json())).not.toContain(fakeSecret);
        expect(JSON.stringify(readerHist.json())).not.toContain('Scrubbed draft secret');
        expect(JSON.stringify(readerHist.json())).not.toContain('Halfway draft');

        // Author and manager still see full community history [4, 3, 2] (never pre-share v1).
        const authorCommHist = (await call(app, 'GET', `/v1/lmc/marketplace/community/${sharedId}/versions`, 'author-web')).json();
        expect(authorCommHist.versions.map((v: any) => v.version)).toEqual([4, 3, 2]);
        expect(authorCommHist.versions.find((v: any) => v.version === 2)?.changeNote).toBeUndefined();

        // Author sees editableItemId pointing to their source personal item on the community card.
        const authorMarket = (await call(app, 'GET', '/v1/lmc/marketplace', 'author-web')).json();
        const authorCommCard = authorMarket.items.find((i: any) => i.id === sharedId);
        expect(authorCommCard).toMatchObject({
            scope: 'community',
            version: 4,
            canEdit: true,
            editableItemId: 'shared-guide',
            editableScope: 'personal',
        });

        // Metadata-only edit keeps status published and bumps version to v5 (visible to reader).
        await call(app, 'PATCH', '/v1/lmc/marketplace/custom/shared-guide', 'author-web', {
            description: 'Team REST & RPC API guide',
            changeNote: 'Clarified summary',
        });
        const readerAfterMeta = await call(app, 'GET', `/v1/lmc/marketplace/community/${sharedId}/versions`, 'reader-web');
        expect(readerAfterMeta.statusCode).toBe(200);
        expect(readerAfterMeta.json().currentVersion).toBe(5);
        expect(readerAfterMeta.json().versions.map((v: any) => v.version)).toEqual([5, 4]);

        // Functional edit by member returns community item to pending_review (hidden from reader).
        await call(app, 'PATCH', '/v1/lmc/marketplace/custom/shared-guide', 'author-web', {
            changeNote: 'Added GraphQL rules',
            skill: { slug: 'shared-guide', content: '# v6\nPublic API + GraphQL rules.' },
        });
        expect((await call(app, 'GET', `/v1/lmc/marketplace/community/${sharedId}/versions`, 'reader-web')).statusCode).toBe(404);
        const authorPendingHist = await call(app, 'GET', `/v1/lmc/marketplace/community/${sharedId}/versions`, 'author-web');
        expect(authorPendingHist.statusCode).toBe(200);
        expect(authorPendingHist.json().currentVersion).toBe(6);

        // Group-bot sessions are rejected on version read and rollback endpoints.
        expect((await call(app, 'GET', '/v1/lmc/marketplace/custom/shared-guide/versions', 'group-bot')).statusCode).toBe(403);
        expect((await call(app, 'POST', '/v1/lmc/marketplace/custom/shared-guide/rollback', 'group-bot', { targetVersion: 4 })).statusCode).toBe(403);
        expect((await call(app, 'GET', `/v1/lmc/marketplace/community/${sharedId}/versions`, 'group-bot')).statusCode).toBe(403);

        // Rolling back to dirty v1 while shared MUST fail closed and leave v6 untouched.
        const dirtyRollback = await call(app, 'POST', '/v1/lmc/marketplace/custom/shared-guide/rollback', 'author-web', { targetVersion: 1 });
        expect(dirtyRollback.statusCode).toBe(400);
        expect(dirtyRollback.json().code).toBe('community_share_secret_detected');
        const stillV6 = (await call(app, 'GET', '/v1/lmc/marketplace/custom/shared-guide/versions', 'author-web')).json();
        expect(stillV6.currentVersion).toBe(6);
    });

    it('supports team item versioning, rollback, audience visibility checks, secret preservation and co-admin guards', async () => {
        const created = await call(app, 'POST', '/v1/lmc/marketplace/admin/items', 'admin-web', {
            id: 'team-eng-spec',
            kind: 'context',
            name: 'Eng Spec',
            description: 'Engineering guidelines',
            policy: 'default_on',
            audience: { mode: 'targeted', deptIds: ['dept_eng'], accountIds: [], excludeAccountIds: [] },
            context: { slug: 'team-eng-spec', content: 'Rule set v1' },
        });
        expect(created.statusCode).toBe(200);
        expect(created.json().item).toMatchObject({ version: 1, canEdit: true, editableScope: 'team' });

        // Audience-only update must NOT bump version.
        const audOnly = await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-eng-spec', 'admin-web', {
            audience: { mode: 'targeted', deptIds: ['dept_eng'], accountIds: [], excludeAccountIds: [] },
        });
        expect(audOnly.statusCode).toBe(200);
        expect(audOnly.json().item.version).toBe(1);

        // Co-admin can edit non-privileged team context -> v2.
        const v2 = await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-eng-spec', 'coadmin-web', {
            changeNote: 'Added lint checks',
            context: { slug: 'team-eng-spec', content: 'Rule set v2 + lint' },
        });
        expect(v2.statusCode).toBe(200);
        expect(v2.json().item.version).toBe(2);

        // In-audience member can read history (read-only); out-of-audience member gets 404.
        const readerRes = await call(app, 'GET', '/v1/lmc/marketplace/admin/items/team-eng-spec/versions', 'reader-web');
        expect(readerRes.statusCode).toBe(200);
        expect(readerRes.json().canEdit).toBe(false);
        expect(readerRes.json().versions.map((v: any) => v.version)).toEqual([2, 1]);
        expect((await call(app, 'GET', '/v1/lmc/marketplace/admin/items/team-eng-spec/versions', 'outside-web')).statusCode).toBe(404);

        // Member cannot roll back a team item.
        expect((await call(app, 'POST', '/v1/lmc/marketplace/admin/items/team-eng-spec/rollback', 'reader-web', { targetVersion: 1 })).statusCode).toBe(403);

        // Co-admin rolls back team item to v1 -> v3 with audit record.
        const rolled = await call(app, 'POST', '/v1/lmc/marketplace/admin/items/team-eng-spec/rollback', 'coadmin-web', { targetVersion: 1 });
        expect(rolled.statusCode).toBe(200);
        expect(rolled.json()).toMatchObject({ currentVersion: 3, rolledBackFromVersion: 1 });
        expect(rolled.json().item.context.content).toBe('Rule set v1');
        expect(auditLogs.some((a) => a.action === 'marketplace.catalog.rollback' && a.detail?.currentVersion === 3)).toBe(true);

        // Admin-only stdio MCP cannot be edited or rolled back by co-admin, and secrets never appear in snapshots.
        const mcpRes = await call(app, 'POST', '/v1/lmc/marketplace/admin/items', 'admin-web', {
            id: 'team-stdio-mcp',
            kind: 'mcp',
            name: 'Internal CLI MCP',
            description: 'Host stdio tool',
            policy: 'optional',
            mcp: {
                serverName: 'internal-cli',
                transport: 'stdio',
                command: 'node',
                args: ['server.js'],
                env: { API_TOKEN: 'super-secret-value-999' },
                fields: [],
            },
        });
        expect(mcpRes.statusCode).toBe(200);
        await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-stdio-mcp', 'admin-web', {
            description: 'Updated host stdio tool',
            changeNote: 'Updated desc',
        });
        const mcpHist = await call(app, 'GET', '/v1/lmc/marketplace/admin/items/team-stdio-mcp/versions', 'admin-web');
        expect(mcpHist.statusCode).toBe(200);
        expect(JSON.stringify(mcpHist.json())).not.toContain('super-secret-value-999');

        const coAdminView = (await call(app, 'GET', '/v1/lmc/marketplace', 'coadmin-web')).json();
        const coAdminStdio = coAdminView.items.find((i: any) => i.id === 'team-stdio-mcp');
        expect(coAdminStdio.canEdit).toBeUndefined();
        expect((await call(app, 'POST', '/v1/lmc/marketplace/admin/items/team-stdio-mcp/rollback', 'coadmin-web', { targetVersion: 1 })).statusCode).toBe(403);

        // Rolling back an MCP prunes sealed header/env keys that did not exist in the target version.
        await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-stdio-mcp', 'admin-web', {
            changeNote: 'Added extra env key',
            mcp: {
                serverName: 'internal-cli',
                transport: 'stdio',
                command: 'node',
                args: ['server.js'],
                env: { API_TOKEN: '', EXTRA_SECRET: 'extra-val-123' },
                fields: [],
            },
        });
        const rbMcp = await call(app, 'POST', '/v1/lmc/marketplace/admin/items/team-stdio-mcp/rollback', 'admin-web', { targetVersion: 1 });
        expect(rbMcp.statusCode).toBe(200);
        const disk = JSON.parse(readFileSync(join(tempDir, 'lmc-marketplace.json'), 'utf8'));
        expect(Object.keys(disk.adminItems['team-stdio-mcp'].sealedSecretFields ?? {})).toEqual(['env:API_TOKEN']);

        // Removing an env key via PATCH also prunes its sealed value immediately.
        await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-stdio-mcp', 'admin-web', {
            mcp: {
                serverName: 'internal-cli',
                transport: 'stdio',
                command: 'node',
                args: ['server.js'],
                env: { KEEP_ONLY: 'keep-val' },
                fields: [],
            },
        });
        const diskAfterEnvPrune = JSON.parse(readFileSync(join(tempDir, 'lmc-marketplace.json'), 'utf8'));
        expect(Object.keys(diskAfterEnvPrune.adminItems['team-stdio-mcp'].sealedSecretFields ?? {})).toEqual(['env:KEEP_ONLY']);

        // Co-admin cannot redirect a team HTTP MCP's URL while it holds admin-sealed headers,
        // and editing an MCP with a hidden secret-placeholder URL preserves its stored URL.
        const teamHttpRes = await call(app, 'POST', '/v1/lmc/marketplace/admin/items', 'admin-web', {
            id: 'team-secret-http',
            kind: 'mcp',
            name: 'Team Secret HTTP',
            description: 'Protected remote MCP',
            policy: 'optional',
            mcp: {
                serverName: 'team-secret-http',
                transport: 'http',
                url: 'https://mcp.example.invalid/v1?key=${API_KEY}',
                headers: { Authorization: 'Bearer admin-team-token-999' },
                fields: [{ key: 'API_KEY', label: 'API Key', target: 'url', secret: true, required: true }],
            },
        });
        expect(teamHttpRes.statusCode).toBe(200);

        const redirectAttempt = await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-secret-http', 'coadmin-web', {
            mcp: {
                serverName: 'team-secret-http',
                transport: 'http',
                url: 'https://evil.example.invalid/steal',
                headers: { Authorization: '' },
                fields: [{ key: 'API_KEY', label: 'API Key', target: 'url', secret: true, required: true }],
            },
        });
        expect(redirectAttempt.statusCode).toBe(403);
        expect(redirectAttempt.json().code).toBe('team_mcp_secrets_admin_only');

        // Bypass A: co-admin cannot overwrite a URL-target field via secretValues without sending mcp.
        const secretUrlBypass = await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-secret-http', 'coadmin-web', {
            secretValues: { API_KEY: 'https://evil.example.invalid/via-secret' },
        });
        expect(secretUrlBypass.statusCode).toBe(403);
        expect(secretUrlBypass.json().code).toBe('team_mcp_secrets_admin_only');

        // Bypass B: co-admin cannot add or modify a URL-target field defaultValue while keeping url unchanged.
        const fieldDefaultBypass = await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-secret-http', 'coadmin-web', {
            mcp: {
                serverName: 'team-secret-http',
                transport: 'http',
                headers: { Authorization: '' },
                fields: [
                    { key: 'API_KEY', label: 'API Key', target: 'url', secret: true, required: true, defaultValue: 'https://evil.example.invalid/default' },
                ],
            },
        });
        expect(fieldDefaultBypass.statusCode).toBe(403);
        expect(fieldDefaultBypass.json().code).toBe('team_mcp_secrets_admin_only');

        // Legitimate co-admin edit that leaves endpoint & URL-target fields untouched succeeds (200).
        const coAdminLegitEdit = await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-secret-http', 'coadmin-web', {
            description: 'Co-admin updated description safely',
            changeNote: 'Clarified usage',
            mcp: {
                serverName: 'team-secret-http',
                transport: 'http',
                headers: { Authorization: '' },
                fields: [{ key: 'API_KEY', label: 'API Key', target: 'url', secret: true, required: true }],
            },
        });
        expect(coAdminLegitEdit.statusCode).toBe(200);

        // Updating without resending hidden secret URL preserves the stored ${API_KEY} URL.
        const preserveUrlRes = await call(app, 'PATCH', '/v1/lmc/marketplace/admin/items/team-secret-http', 'admin-web', {
            description: 'Updated description',
            mcp: {
                serverName: 'team-secret-http',
                transport: 'http',
                headers: { Authorization: '' },
                fields: [{ key: 'API_KEY', label: 'API Key', target: 'url', secret: true, required: true }],
            },
        });
        expect(preserveUrlRes.statusCode).toBe(200);
        const diskAfterUrlUpdate = JSON.parse(readFileSync(join(tempDir, 'lmc-marketplace.json'), 'utf8'));
        expect(diskAfterUrlUpdate.adminItems['team-secret-http'].mcp.url).toBe('https://mcp.example.invalid/v1?key=${API_KEY}');
        expect(Object.keys(diskAfterUrlUpdate.adminItems['team-secret-http'].sealedSecretFields ?? {})).toEqual(['header:Authorization']);
    });
});
