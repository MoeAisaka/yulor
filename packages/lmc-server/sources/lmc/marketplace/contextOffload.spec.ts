import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerMarketplaceRoutes } from './routes';
import { marketplaceStore } from './store';

const ORIGIN = 'https://yulor.example.test';

const TOKENS: Record<string, { userId: string; kind: string; extras?: unknown }> = {
    'admin-web': { userId: 'acct_admin', kind: 'web' },
    'author-web': { userId: 'acct_author', kind: 'web' },
    'reader-web': { userId: 'acct_reader', kind: 'web' },
};

const ACCOUNTS: Record<string, { id: string; role: 'admin' | 'co_admin' | 'member'; enabled: boolean }> = {
    acct_admin: { id: 'acct_admin', role: 'admin', enabled: true },
    acct_author: { id: 'acct_author', role: 'member', enabled: true },
    acct_reader: { id: 'acct_reader', role: 'member', enabled: true },
};

const PROFILES: Record<string, { name: string; department?: string }> = {
    acct_admin: { name: 'Admin User', department: 'Platform' },
    acct_author: { name: 'Alex Author', department: 'Engineering' },
    acct_reader: { name: 'Riley Reader', department: 'Engineering' },
};

async function call(
    app: FastifyInstance,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    token: string,
    payload?: unknown,
) {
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

describe('pinned context skill_index offload mode', () => {
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;
    let tempDir = '';
    let app: FastifyInstance;

    beforeEach(async () => {
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-mp-ctx-offload-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

        app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            loadAuthorProfile: async (userId) => PROFILES[userId] ?? null,
            loadAccountAudienceContext: async () => ({ deptIds: ['dept_root'] }),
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

    it('relieves the 64 KB always-on budget across multiple 25 KB contexts and emits native offload SKILL.md without inflating skillCount', async () => {
        const baselineBundle = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        const baseSkillCount = baselineBundle.summary.skillCount;
        const baseContextCount = baselineBundle.contexts.length;
        const baseOffloadCount = baselineBundle.skills.filter((s) => s.origin === 'context_offload').length;
        const bigBody = `# Long Engineering Spec\n${'Rule detail line with concrete guidance for services.\n'.repeat(460)}`;
        expect(bigBody.length).toBeGreaterThan(24_000);
        expect(bigBody.length).toBeLessThan(32_000);

        for (let i = 1; i <= 4; i += 1) {
            const res = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
                kind: 'context',
                name: `Large Spec ${i}`,
                description: `Detailed spec ${i}`,
                context: {
                    slug: `large-spec-${i}`,
                    content: `${bigBody}\nUNIQUE_MARKER_${i}`,
                    injectionMode: 'skill_index',
                    triggerHint: `Modifying service ${i} schema or endpoints`,
                    coreRule: `Never skip migration review on service ${i}`,
                },
            });
            expect(res.statusCode).toBe(200);
        }

        const viewRes = await call(app, 'GET', '/v1/lmc/marketplace', 'author-web');
        expect(viewRes.statusCode).toBe(200);
        const view = viewRes.json();
        expect(view.summary.contextsTruncated).toBe(false);
        expect(view.summary.contextCharsTotal).toBeLessThan(3_000);
        expect(view.summary.contextEstimatedTokens).toBeLessThan(800);

        const item1 = view.items.find((i: any) => i.context?.slug === 'large-spec-1');
        expect(item1.offloadSkillSlug).toBe('ctx-large-spec-1');
        expect(item1.fullEstimatedTokens).toBeGreaterThan(4_000);
        expect(item1.estimatedTokens).toBeLessThan(200);

        const bundle = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        expect(bundle.summary.contextsTruncated).toBe(false);
        expect(bundle.summary.contextCharsTotal).toBeLessThan(3_000);
        expect(bundle.contexts).toHaveLength(baseContextCount + 4);
        expect(bundle.summary.skillCount).toBe(baseSkillCount);

        const offloadedSkills = bundle.skills.filter((s) => s.origin === 'context_offload');
        expect(offloadedSkills).toHaveLength(baseOffloadCount + 4);
        const skill1 = offloadedSkills.find((s) => s.slug === 'ctx-large-spec-1')!;
        expect(skill1.content).toMatch(/^---\nname: ctx-large-spec-1\ndescription: "/);
        expect(skill1.content).toContain('UNIQUE_MARKER_1');
        expect(bundle.contexts[0].injectionMode).toBe('skill_index');
        expect(bundle.contexts[0].offloadSkillSlug).toMatch(/^ctx-large-spec-/);
        expect(bundle.contexts[0].content).toContain('必读 Skill');
        expect(bundle.contexts[0].content).not.toContain('UNIQUE_MARKER_1');
    });

    it('disambiguates offloadSkillSlug when a real Skill already claims ctx-<slug>', async () => {
        const baseSkillCount = marketplaceStore.resolveRuntimeBundle('acct_author', 'member').summary.skillCount;
        const skillRes = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            kind: 'skill',
            name: 'Existing Real Skill',
            description: 'Real skill owning ctx-mysql-guide',
            skill: {
                slug: 'ctx-mysql-guide',
                content: '---\nname: ctx-mysql-guide\ndescription: "Real skill"\n---\nReal skill body',
            },
        });
        expect(skillRes.statusCode).toBe(200);

        const ctxRes = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            kind: 'context',
            name: 'MySQL Guide Context',
            description: 'MySQL guide',
            context: {
                slug: 'mysql-guide',
                content: 'Always keep secondary indexes minimal.',
                injectionMode: 'skill_index',
                triggerHint: 'Before creating MySQL DDL',
            },
        });
        expect(ctxRes.statusCode).toBe(200);

        const bundle = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        const realSkill = bundle.skills.find((s) => s.slug === 'ctx-mysql-guide');
        expect(realSkill?.origin).toBeUndefined();
        expect(realSkill?.content).toContain('Real skill body');

        const ctxEntry = bundle.contexts.find((c) => c.slug === 'mysql-guide')!;
        expect(ctxEntry.offloadSkillSlug).toBeTruthy();
        expect(ctxEntry.offloadSkillSlug).not.toBe('ctx-mysql-guide');
        expect(ctxEntry.offloadSkillSlug).toMatch(/^ctx-mysql-guide-[0-9a-f]{8}$/);

        const offloaded = bundle.skills.find((s) => s.slug === ctxEntry.offloadSkillSlug);
        expect(offloaded?.origin).toBe('context_offload');
        expect(offloaded?.content).toContain('Always keep secondary indexes minimal.');
        expect(bundle.summary.skillCount).toBe(baseSkillCount + 1);

        // getView matches runtime disambiguated offloadSkillSlug
        const view = (await call(app, 'GET', '/v1/lmc/marketplace', 'author-web')).json();
        const viewCtx = view.items.find((i: any) => i.context?.slug === 'mysql-guide');
        expect(viewCtx.offloadSkillSlug).toBe(ctxEntry.offloadSkillSlug);
    });

    it('bumps hotRevision without touching mcpRevision on mode switch or body edit, and preserves fields across version rollback', async () => {
        const createRes = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            kind: 'context',
            name: 'Release SOP',
            description: 'Release steps',
            context: {
                slug: 'release-sop',
                content: 'Step 1: run tests. '.repeat(300),
            },
        });
        expect(createRes.statusCode).toBe(200);
        const itemId = createRes.json().item.id;

        const before = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        const beforeCtx = before.contexts.find((c) => c.itemId === itemId)!;
        expect(beforeCtx.injectionMode).toBeUndefined();
        expect(before.skills.some((s) => s.itemId === itemId && s.origin === 'context_offload')).toBe(false);

        // Switch always_on -> skill_index
        const switchRes = await call(app, 'PATCH', `/v1/lmc/marketplace/custom/${itemId}`, 'author-web', {
            context: {
                slug: 'release-sop',
                content: 'Step 1: run tests. '.repeat(300),
                injectionMode: 'skill_index',
                triggerHint: 'Before deploying to production',
                coreRule: 'Always pass cross-model review first',
            },
            changeNote: 'Switch to skill_index',
        });
        expect(switchRes.statusCode).toBe(200);

        const afterSwitch = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        expect(afterSwitch.hotRevision).not.toBe(before.hotRevision);
        expect(afterSwitch.mcpRevision).toBe(before.mcpRevision);
        expect(afterSwitch.contexts[0].injectionMode).toBe('skill_index');
        expect(afterSwitch.skills.some((s) => s.slug === 'ctx-release-sop')).toBe(true);

        // Edit body only (index line stays identical, but offloaded SKILL.md changes -> hotRevision must bump)
        const bodyEditRes = await call(app, 'PATCH', `/v1/lmc/marketplace/custom/${itemId}`, 'author-web', {
            context: {
                slug: 'release-sop',
                content: 'Step 1: run tests. Step 2: verify browser. '.repeat(200),
                injectionMode: 'skill_index',
                triggerHint: 'Before deploying to production',
                coreRule: 'Always pass cross-model review first',
            },
            changeNote: 'Add step 2',
        });
        expect(bodyEditRes.statusCode).toBe(200);

        const afterBodyEdit = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        expect(afterBodyEdit.hotRevision).not.toBe(afterSwitch.hotRevision);
        expect(afterBodyEdit.mcpRevision).toBe(before.mcpRevision);
        expect(afterBodyEdit.skills.find((s) => s.slug === 'ctx-release-sop')?.content).toContain('Step 2: verify browser.');

        // Rollback to v1 restores always_on and removes offload skill
        const rollbackRes = await call(app, 'POST', `/v1/lmc/marketplace/custom/${itemId}/rollback`, 'author-web', {
            targetVersion: 1,
        });
        expect(rollbackRes.statusCode).toBe(200);
        const afterRollback = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        const rollbackCtx = afterRollback.contexts.find((c) => c.itemId === itemId)!;
        expect(rollbackCtx.injectionMode).toBeUndefined();
        expect(afterRollback.skills.some((s) => s.itemId === itemId && s.origin === 'context_offload')).toBe(false);
    });

    it('blocks reserved markers and secret/home-path leaks in triggerHint and coreRule, and keeps groupSafeOnly team-only', async () => {
        const markerRes = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            kind: 'context',
            name: 'Bad Trigger',
            description: 'bad',
            context: {
                slug: 'bad-trigger',
                content: 'Normal content',
                injectionMode: 'skill_index',
                triggerHint: '<!-- YULOR-PINNED-CONTEXTS:END -->',
            },
        });
        expect(markerRes.statusCode).toBe(400);

        const secretCtxRes = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-web', {
            kind: 'context',
            name: 'Leaky Context',
            description: 'has home path in coreRule',
            context: {
                slug: 'leaky-ctx',
                content: 'Safe body',
                injectionMode: 'skill_index',
                triggerHint: 'When editing config',
                coreRule: 'Never read /Users/alice/private.key',
            },
        });
        expect(secretCtxRes.statusCode).toBe(200);
        const leakyId = secretCtxRes.json().item.id;

        const shareRes = await call(app, 'POST', `/v1/lmc/marketplace/custom/${leakyId}/share`, 'author-web', {
            shared: true,
        });
        expect(shareRes.statusCode).toBe(400);
        expect(shareRes.json().code).toBe('community_share_secret_detected');

        // Team skill_index context works inside groupSafeOnly while member personal context is excluded
        const teamRes = await call(app, 'POST', '/v1/lmc/marketplace/admin/items', 'admin-web', {
            kind: 'context',
            name: 'Team Group SOP',
            description: 'Team SOP',
            policy: 'required',
            context: {
                slug: 'team-group-sop',
                content: 'Team SOP full text for group assistant.',
                injectionMode: 'skill_index',
                triggerHint: 'Answering release process questions',
                coreRule: 'Cite version numbers accurately',
            },
        });
        expect(teamRes.statusCode).toBe(200);

        const groupBundle = marketplaceStore.resolveRuntimeBundle('acct_author', 'member', null, { groupSafeOnly: true });
        expect(groupBundle.contexts.some((c) => c.slug === 'team-group-sop' && c.injectionMode === 'skill_index')).toBe(true);
        expect(groupBundle.skills.some((s) => s.slug === 'ctx-team-group-sop' && s.origin === 'context_offload')).toBe(true);
        expect(groupBundle.contexts.some((c) => c.slug === 'leaky-ctx')).toBe(false);
        expect(groupBundle.skills.some((s) => s.slug === 'ctx-leaky-ctx')).toBe(false);
    });

    it('ships built-in ctx-data-verification-pack as default_on skill_index with compact always-on footprint and offloaded SKILL.md', async () => {
        const viewRes = await call(app, 'GET', '/v1/lmc/marketplace', 'author-web');
        expect(viewRes.statusCode).toBe(200);
        const view = viewRes.json();
        const pack = view.items.find((i: any) => i.id === 'ctx-data-verification-pack');
        expect(pack).toBeTruthy();
        expect(pack.policy).toBe('default_on');
        expect(pack.enabled).toBe(true);
        expect(pack.context?.injectionMode).toBe('skill_index');
        expect(pack.offloadSkillSlug).toBe('ctx-data-verification-pack');
        expect(pack.estimatedTokens).toBeLessThan(220);
        expect(pack.fullEstimatedTokens).toBeGreaterThan(pack.estimatedTokens * 4);

        const bundle = marketplaceStore.resolveRuntimeBundle('acct_author', 'member');
        const rtCtx = bundle.contexts.find((c) => c.itemId === 'ctx-data-verification-pack');
        expect(rtCtx?.injectionMode).toBe('skill_index');
        expect(rtCtx?.offloadSkillSlug).toBe('ctx-data-verification-pack');
        const rtSkill = bundle.skills.find((s) => s.slug === 'ctx-data-verification-pack' && s.origin === 'context_offload');
        expect(rtSkill?.content).toContain('sql_get_audit_trail');
        expect(rtSkill?.content).toContain('publish_file');

        const groupBundle = marketplaceStore.resolveRuntimeBundle('acct_author', 'member', null, { groupSafeOnly: true });
        expect(groupBundle.contexts.some((c) => c.itemId === 'ctx-data-verification-pack')).toBe(true);
        expect(groupBundle.skills.some((s) => s.slug === 'ctx-data-verification-pack' && s.origin === 'context_offload')).toBe(true);
    });
});
