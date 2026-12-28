import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { accountsService } from './accounts';
import { OnboardingMachineGrantPresetSchema, OnboardingPresetSchema } from './onboarding';
import {
    MEMBER_DEPARTMENT_ID_RE,
    MEMBER_ROLE_PROFILE_ID_RE,
    MemberAdminNotePatchSchema,
    MemberGovernancePolicyPatchSchema,
} from './memberPolicies';
import {
    RoleProfileApplyInputSchema,
    RoleProfileFromMemberInputSchema,
    RoleProfileUpsertInputSchema,
    ROLE_PROFILE_ID_RE,
} from './roleProfiles';

/** Approve a pending member: every field optional, unknown keys refused. */
export const ApproveMemberBodySchema = z.object({
    useDefaultPreset: z.boolean().optional(),
    roleProfileId: z.string().regex(MEMBER_ROLE_PROFILE_ID_RE).optional(),
    grants: z.array(OnboardingMachineGrantPresetSchema).max(50).optional(),
    policy: MemberGovernancePolicyPatchSchema.optional(),
    extensions: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)).max(32).optional(),
    adminNote: z.string().max(128).nullable().optional(),
}).strict()
    .refine((body) => !body.grants || new Set(body.grants.map((g) => g.machineId)).size === body.grants.length, 'duplicate machine')
    .refine((body) => !body.extensions || new Set(body.extensions).size === body.extensions.length, 'duplicate extension');
import { AccessError } from './policy';

type Dependencies = { enabled: () => boolean; origin: string; accounts: typeof accountsService;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string } | null>;
    /** Optional feature flags; an empty object keeps the response byte-identical. */
    extraCapabilities?: () => Record<string, true>;
    /** Optional hook invoked when a pending member is approved or disabled via Web. */
    onMemberApprovalSettled?: (input: { actorId: string; targetAccountId: string; action: 'approved' | 'disabled' }) => void };
const idParams = z.object({ id: z.string().min(1).max(191) }).strict();
const memberParams = z.object({ accountId: z.string().min(1).max(191) }).strict();
const profileParams = z.object({ profileId: z.string().regex(ROLE_PROFILE_ID_RE) }).strict();
const departmentBody = z.object({ deptId: z.string().regex(MEMBER_DEPARTMENT_ID_RE).nullable() }).strict();
const role = z.enum(['admin', 'executive', 'co_admin', 'member']);
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new AccessError(400, 'invalid_input', '输入无效');
    return parsed.data;
}
/** Injectable routes: contract tests never import a production database. */
export function registerAccountRoutes(app: FastifyInstance, deps: Dependencies) {
    const attempts = new Map<string, { count: number; expires: number }>();
    app.register(async scope => {
        scope.removeContentTypeParser('application/json');
        scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
            const text = typeof body === 'string' ? body.trim() : '';
            if (!text) return done(null, undefined);
            try { done(null, JSON.parse(text)); }
            catch { done(new AccessError(400, 'invalid_input', '输入无效')); }
        });
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (!deps.enabled()) return reply.code(404).send({ error: '多账号功能尚未启用', code: 'not_enabled' });
            if (req.headers.origin && req.headers.origin !== deps.origin) return reply.code(403).send({ error: '请求来源无效' });
        });
        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) return reply.code(error.status).send({ error: error.message, code: error.code });
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '账号操作失败，请稍后重试', code: 'account_error' });
        });
        const user = async (req: FastifyRequest) => {
            const header = req.headers.authorization;
            const verified = await deps.verifyToken(header?.startsWith('Bearer ') ? header.slice(7) : '');
            if (!verified || verified.kind !== 'web') throw new AccessError(401, 'web_required', '请使用 LMC 网页账号登录');
            return verified.userId;
        };
        const renameAttempts = new Map<string, { count: number; expires: number }>();
        const checkRenameRate = (actorId: string) => {
            const now = Date.now();
            const bucket = renameAttempts.get(actorId);
            if (!bucket || bucket.expires <= now) {
                renameAttempts.set(actorId, { count: 1, expires: now + 15 * 60_000 });
                return;
            }
            if (bucket.count >= 10) {
                throw new AccessError(429, 'rate_limited', '修改用户名过于频繁，请稍后再试');
            }
            bucket.count += 1;
        };
        scope.get('/v1/lmc/accounts/me', async req => ({ account: await deps.accounts.me(await user(req)), capabilities: { version: 3, fileSharing: true, sessionSharing: true, sharedExecution: true, deviceSharing: true, modelIdentity: 'device', ...(deps.extraCapabilities?.() ?? {}) } }));
        scope.patch('/v1/lmc/accounts/me/username', { bodyLimit: 1024 }, async req => {
            const actorId = await user(req);
            checkRenameRate(actorId);
            const body = parse(z.object({ username: z.string().min(1).max(128) }).strict(), req.body);
            return { account: await deps.accounts.updateOwnUsername(actorId, body.username) };
        });
        scope.get('/v1/lmc/accounts', async req => ({ accounts: await deps.accounts.list(await user(req)) }));
        scope.get('/v1/lmc/accounts/directory', async req => ({ accounts: await deps.accounts.directory(await user(req)) }));
        scope.patch('/v1/lmc/accounts/:id/username', { bodyLimit: 1024 }, async req => {
            const actorId = await user(req);
            const { id } = parse(idParams, req.params);
            const body = parse(z.object({ username: z.string().min(1).max(128) }).strict(), req.body);
            return { account: await deps.accounts.updateMemberUsername(actorId, id, body.username) };
        });
        scope.patch('/v1/lmc/accounts/:id', { bodyLimit: 2048 }, async req => {
            const actorId = await user(req);
            const { id } = parse(idParams, req.params);
            const patch = parse(z.object({ role, enabled: z.boolean(), version: z.number().int().nonnegative() }).strict(), req.body);
            const account = await deps.accounts.update(actorId, id, patch);
            if (!patch.enabled) {
                deps.onMemberApprovalSettled?.({ actorId, targetAccountId: id, action: 'disabled' });
            }
            return { account };
        });
        scope.put('/v1/lmc/accounts/:id/note', { bodyLimit: 2048 }, async req => {
            const actorId = await user(req);
            const { id } = parse(idParams, req.params);
            const body = parse(MemberAdminNotePatchSchema, req.body);
            return deps.accounts.setMemberNote(actorId, id, body.note);
        });
        scope.get('/v1/lmc/accounts/:id/policy', async req => {
            const actorId = await user(req);
            const { id } = parse(idParams, req.params);
            return deps.accounts.getMemberPolicy(actorId, id);
        });
        scope.put('/v1/lmc/accounts/:id/policy', { bodyLimit: 16 * 1024 }, async req => {
            const actorId = await user(req);
            const { id } = parse(idParams, req.params);
            const patch = parse(MemberGovernancePolicyPatchSchema, req.body);
            return deps.accounts.setMemberPolicy(actorId, id, patch);
        });
        // v2.10.50 member governance paths. They share the handlers above: the list carries each
        // member's department and compute pool, and the policy patch takes robot permissions.
        scope.get('/v1/lmc/access/members', async req => ({ members: await deps.accounts.list(await user(req)) }));
        scope.get('/v1/lmc/access/model-upgrades', async req => {
            const actorId = await user(req);
            if (typeof deps.accounts.listModelUpgrades !== 'function') return { entries: [] };
            return deps.accounts.listModelUpgrades(actorId);
        });
        scope.post('/v1/lmc/access/model-upgrades/reconcile', { bodyLimit: 1024 }, async req => {
            const actorId = await user(req);
            if (typeof deps.accounts.reconcileModelUpgrades !== 'function') {
                throw new AccessError(501, 'not_supported', '当前服务端版本暂不支持手动同步模型版本');
            }
            return deps.accounts.reconcileModelUpgrades(actorId);
        });
        const patchMemberPolicy = async (req: FastifyRequest) => {
            const actorId = await user(req);
            const { accountId } = parse(memberParams, req.params);
            const patch = parse(MemberGovernancePolicyPatchSchema, req.body);
            return deps.accounts.setMemberPolicy(actorId, accountId, patch);
        };
        scope.patch('/v1/lmc/access/members/:accountId/policy', { bodyLimit: 16 * 1024 }, patchMemberPolicy);
        scope.put('/v1/lmc/access/members/:accountId/policy', { bodyLimit: 16 * 1024 }, patchMemberPolicy);
        const putMemberDepartment = async (actorId: string, accountId: string, body: unknown) =>
            deps.accounts.setMemberDepartment(actorId, accountId, parse(departmentBody, body).deptId);
        scope.put('/v1/lmc/access/members/:accountId/department', { bodyLimit: 1024 }, async req =>
            putMemberDepartment(await user(req), parse(memberParams, req.params).accountId, req.body));
        scope.put('/v1/lmc/accounts/:id/department', { bodyLimit: 1024 }, async req =>
            putMemberDepartment(await user(req), parse(idParams, req.params).id, req.body));
        scope.get('/v1/lmc/accounts/:id/machine-grants', async req => {
            const actorId = await user(req);
            const { id } = parse(idParams, req.params);
            return deps.accounts.getMemberMachineGrants(actorId, id);
        });
        scope.put('/v1/lmc/accounts/:id/machine-grants', { bodyLimit: 32 * 1024 }, async req => {
            const actorId = await user(req);
            const { id } = parse(idParams, req.params);
            const body = parse(z.object({ grants: z.array(OnboardingMachineGrantPresetSchema).max(50) }).strict(), req.body);
            return deps.accounts.setMemberMachineGrants(actorId, id, body.grants);
        });
        scope.post('/v1/lmc/accounts/:id/approve', { bodyLimit: 32 * 1024 }, async req => {
            const actorId = await user(req);
            const { id } = parse(idParams, req.params);
            const body = parse(ApproveMemberBodySchema, req.body ?? {});
            const result = await deps.accounts.approveMember(actorId, id, body);
            deps.onMemberApprovalSettled?.({ actorId, targetAccountId: id, action: 'approved' });
            return result;
        });
        scope.get('/v1/lmc/onboarding/defaults', async req => deps.accounts.getOnboardingDefaults(await user(req)));
        scope.put('/v1/lmc/onboarding/defaults', { bodyLimit: 32 * 1024 }, async req => {
            const actorId = await user(req);
            const body = parse(z.object({ preset: OnboardingPresetSchema }).strict(), req.body);
            return deps.accounts.setOnboardingDefaults(actorId, body.preset);
        });
        // ── Reusable Role Profiles (admin-only governance & machine-grant templates) ──
        scope.get('/v1/lmc/access/role-profiles', async req => deps.accounts.listRoleProfiles(await user(req)));
        scope.post('/v1/lmc/access/role-profiles', { bodyLimit: 32 * 1024 }, async req => {
            const actorId = await user(req);
            const body = parse(RoleProfileUpsertInputSchema, req.body);
            return deps.accounts.createRoleProfile(actorId, body);
        });
        scope.post('/v1/lmc/access/role-profiles/from-member/:accountId', { bodyLimit: 8 * 1024 }, async req => {
            const actorId = await user(req);
            const { accountId } = parse(memberParams, req.params);
            const body = parse(RoleProfileFromMemberInputSchema, req.body);
            return deps.accounts.createRoleProfileFromMember(actorId, accountId, body);
        });
        scope.put('/v1/lmc/access/role-profiles/:profileId', { bodyLimit: 32 * 1024 }, async req => {
            const actorId = await user(req);
            const { profileId } = parse(profileParams, req.params);
            const body = parse(RoleProfileUpsertInputSchema, req.body);
            return deps.accounts.updateRoleProfile(actorId, profileId, body);
        });
        scope.delete('/v1/lmc/access/role-profiles/:profileId', async req => {
            const actorId = await user(req);
            const { profileId } = parse(profileParams, req.params);
            return deps.accounts.deleteRoleProfile(actorId, profileId);
        });
        scope.post('/v1/lmc/access/role-profiles/:profileId/apply', { bodyLimit: 16 * 1024 }, async req => {
            const actorId = await user(req);
            const { profileId } = parse(profileParams, req.params);
            const body = parse(RoleProfileApplyInputSchema, req.body);
            return deps.accounts.applyRoleProfile(actorId, profileId, body);
        });
        scope.post('/v1/lmc/access/role-profiles/:profileId/sync', { bodyLimit: 2048 }, async req => {
            const actorId = await user(req);
            const { profileId } = parse(profileParams, req.params);
            return deps.accounts.syncRoleProfileMembers(actorId, profileId);
        });
        scope.get('/v1/lmc/invitations', async req => ({ invitations: await deps.accounts.invitations(await user(req)) }));
        scope.post('/v1/lmc/invitations', { bodyLimit: 32 * 1024 }, async req => {
            const actorId = await user(req);
            if (req.body === undefined) return deps.accounts.invite(actorId);
            const body = parse(z.object({ preset: OnboardingPresetSchema.optional() }).strict(), req.body);
            return body.preset !== undefined ? deps.accounts.invite(actorId, body.preset) : deps.accounts.invite(actorId);
        });
        scope.delete('/v1/lmc/invitations/:id', async req => {
            const actorId = await user(req);
            await deps.accounts.revokeInvitation(actorId, parse(idParams, req.params).id);
            return { success: true };
        });
        scope.post('/v1/lmc/invitations/accept', { bodyLimit: 4096 }, async (req, reply) => {
            if (req.headers.origin !== deps.origin) return reply.code(403).send({ error: '请求来源无效' });
            const now = Date.now();
            if (attempts.size > 1000) {
                for (const [ip, value] of attempts) if (value.expires <= now) attempts.delete(ip);
            }
            const existingAttempt = attempts.get(req.ip);
            const attempt = existingAttempt && existingAttempt.expires > now
                ? existingAttempt
                : { count: 0, expires: now + 15 * 60_000 };
            if (attempt.count >= 60) throw new AccessError(429, 'rate_limit', '尝试次数过多，请稍后重试');
            const rawBody = parse(z.object({
                token: z.string(),
                username: z.string(),
                password: z.string(),
            }).strict(), req.body);
            const trimmedUsername = rawBody.username.trim();
            if (!/^[\p{L}\p{N}_-]{3,64}$/u.test(trimmedUsername)) {
                throw new AccessError(400, 'invalid_username', '用户名需为 3–64 位，仅支持字母、数字、汉字、下划线或连字符');
            }
            if (rawBody.password.length < 12) {
                throw new AccessError(400, 'password_too_short', '密码至少需要 12 位字符，建议混合字母、数字与符号');
            }
            if (rawBody.password.length > 256) {
                throw new AccessError(400, 'password_too_long', '密码长度不能超过 256 位');
            }
            // Count only once username/password format passes so simple typos do not burn invite attempts,
            // while token brute-force attempts remain strictly rate-limited. Evict oldest entries on cap
            // instead of locking out all legitimate users globally.
            if (!attempts.has(req.ip) && attempts.size >= 10000) {
                const oldestKey = attempts.keys().next().value;
                if (oldestKey !== undefined) attempts.delete(oldestKey);
            }
            attempt.count++;
            attempts.delete(req.ip);
            attempts.set(req.ip, attempt);
            if (!/^[A-Za-z0-9_-]{43}$/.test(rawBody.token)) {
                throw new AccessError(400, 'invalid_invite_token', '邀请链接无效或已损坏，请联系管理员重新生成邀请');
            }
            return deps.accounts.accept(rawBody.token, trimmedUsername, rawBody.password);
        });
    });
}
