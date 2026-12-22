import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccessError, type AccountRole } from '../policy';
import { buildAuthorizeUrl, createDepartmentSyncCache, type DepartmentSyncCache, type DingtalkClient, type DingtalkCredentials, type DingtalkUserIdentity } from './client';
import type { DingtalkRuntime } from './config';

export const STATE_TTL_MS = 10 * 60_000;
export const DEPARTMENT_SYNC_BUDGET_MS = 10_000;
export const CALLBACK_PATH = '/v1/lmc/dingtalk/callback';
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const AUTH_CODE_RE = /^[\x21-\x7e]{1,512}$/;
export const DINGTALK_USER_ID_RE = /^[A-Za-z0-9_.@-]{1,128}$/;

export type DingtalkAccount = { id: string; role: AccountRole; enabled: boolean };
export type DingtalkBinding = {
    accountId: string;
    corpId: string;
    unionId: string;
    userId: string;
    boundById: string;
    createdAt: Date;
    lastCheckedAt: Date | null;
    offboardedAt: Date | null;
};
export type DingtalkStateRow = {
    stateHash: string;
    nonceHash: string;
    purpose: 'login' | 'bind';
    accountId: string | null;
    loginHash: string | null;
    returnPath: string;
    expiresAt: Date;
};
export type AuditEntry = { actorId: string; targetId: string; action: string; after?: Record<string, unknown> };

/** Persistence boundary. Production: Prisma (repo.ts). Tests: in-memory fake. */
export interface DingtalkRepo {
    getAccount(id: string): Promise<DingtalkAccount | null>;
    findBindingByAccount(accountId: string): Promise<DingtalkBinding | null>;
    findBindingByUnionId(unionId: string): Promise<DingtalkBinding | null>;
    listBindings(): Promise<Array<DingtalkBinding & { account: DingtalkAccount }>>;
    /** Must map unique-key violations, never throw them raw. */
    createBinding(row: Omit<DingtalkBinding, 'createdAt' | 'lastCheckedAt' | 'offboardedAt'>): Promise<'ok' | 'account_taken' | 'identity_taken'>;
    deleteBinding(accountId: string): Promise<boolean>;
    touchChecked(accountIds: string[], at: Date): Promise<void>;
    createState(row: DingtalkStateRow): Promise<void>;
    /** Atomic single use: succeeds once, only for the matching nonce and before expiry. */
    consumeState(stateHash: string, nonceHash: string, now: Date): Promise<DingtalkStateRow | null>;
    purgeStates(before: Date): Promise<void>;
    isWebLoginValid(loginHash: string, accountId: string, now: Date): Promise<boolean>;
    /** Same login record the password flow issues (kind 'web', 30 days). */
    issueWebLogin(accountId: string): Promise<string>;
    /** Disable + revoke every login + mark binding + audit, atomically. False when nothing changed. */
    suspendForOffboarding(accountId: string, detail: { trigger: 'sync' | 'login' }): Promise<boolean>;
    restoreOffboarded(actorId: string, accountId: string): Promise<boolean>;
    audit(entry: AuditEntry): Promise<void>;
    /**
     * Atomically creates a zero-permission member (unguessable random password, no grants),
     * its DingTalk binding and the pending-approval flag. Tries `usernames` in order.
     * `identity_taken` when the DingTalk identity got bound meanwhile (concurrent scan).
     */
    provisionPendingMember(input: PendingProvisionInput): Promise<PendingProvisionResult>;
}

export type PendingProvisionInput = {
    corpId: string;
    unionId: string;
    userId: string;
    usernames: string[];
    adminNote: string | null;
    requestedAt: number;
};
export type PendingProvisionResult =
    | { kind: 'created'; accountId: string; username: string }
    | { kind: 'identity_taken' }
    | { kind: 'unavailable' };

const USERNAME_RE = /^[\p{L}\p{N}_-]{3,64}$/u;

/**
 * Login names for a self-onboarded DingTalk member: `dt_<userId>` (unsafe characters folded to
 * `_`), then stable hash fallbacks `dt_<hash>` derived from the unionId. Every candidate matches
 * the account username rule; the `dt_` prefix keeps them apart from names admins hand out.
 */
export function pendingUsernameCandidates(userId: string, unionId: string): string[] {
    const slug = String(userId ?? '')
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/_{2,}/g, '_')
        .replace(/^[_-]+|[_-]+$/g, '')
        .slice(0, 61);
    const digest = createHash('sha256').update(`dingtalk-pending:${unionId}`).digest('hex');
    const candidates = [slug ? `dt_${slug}` : '', `dt_${digest.slice(0, 10)}`, `dt_${digest.slice(0, 20)}`];
    return Array.from(new Set(candidates.filter((name) => USERNAME_RE.test(name))));
}

export type CallbackResult =
    | { kind: 'login'; accountId: string; token: string; returnPath: string; pendingApproval?: true }
    | { kind: 'bound'; returnPath: string }
    | { kind: 'error'; code: CallbackErrorCode; returnPath: string };
export type CallbackErrorCode =
    | 'not_enabled' | 'state_invalid' | 'cancelled' | 'upstream_error' | 'corp_mismatch' | 'not_bound'
    | 'account_unavailable' | 'status_unknown' | 'not_member' | 'identity_taken' | 'already_bound' | 'session_expired';

export type SyncReport = { skipped?: true; running?: true; checked: number; active: number; gone: number; unknown: number; suspended: number; aborted: boolean };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const safeEqualHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Same-origin relative path only; anything else falls back to the app root. */
export function sanitizeReturnPath(raw: unknown): string {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return '/';
    if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/v1/')) return '/';
    if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return '/';
    if (/(?:^|\/)\.\.?(?:\/|$)/.test(raw.split(/[?#]/, 1)[0] ?? '')) return '/';
    try {
        const parsed = new URL(raw, 'http://placeholder.invalid');
        if (parsed.origin !== 'http://placeholder.invalid') return '/';
        if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//') || parsed.pathname.startsWith('/v1/')) return '/';
        parsed.searchParams.delete('dingtalk');
        return parsed.pathname + parsed.search + parsed.hash;
    } catch {
        return '/';
    }
}

/** Abort a sync run that would suspend suspiciously many people at once. */
export function massOffboardingThreshold(checked: number): number {
    return Math.max(3, Math.floor(checked * 0.2));
}

export function createDingtalkService(deps: {
    repo: DingtalkRepo;
    runtime: () => DingtalkRuntime;
    clientFor: (credentials: DingtalkCredentials) => DingtalkClient;
    origin: string;
    now?: () => number;
    onSuspended?: (accountId: string) => void;
    /** Pending-approval lookup (memberPolicyStore in production); absent ⇒ never pending. */
    isApprovalPending?: (accountId: string) => boolean;
    /** Best-effort admin notification after a pending account was created. */
    onPendingProvisioned?: (accountId: string) => void;
    /**
     * When manual approval is switched off (`autoApproveByDepartment: true`), resolves a newly
     * provisioned DingTalk employee's department against bound Role Profiles and activates them.
     * Any false/null answer or thrown error fails closed so the account remains pending approval.
     */
    tryAutoApproveByDepartment?: (input: {
        accountId: string;
        corpId: string;
        userId: string;
        displayName: string | null;
        deptIds?: readonly string[];
        client?: DingtalkClient;
    }) => Promise<{ approved: boolean; roleProfileId?: string; roleProfileName?: string; matchedDeptId?: string; reason?: string }>;
    /**
     * Stores a member's department path (departments.ts in production). Always best effort: a
     * failure or an ambiguous DingTalk answer never fails a sign-in, a bind or a sync run.
     */
    syncDepartment?: (input: {
        client: DingtalkClient;
        corpId: string;
        accountId: string;
        deptIds: readonly string[] | undefined;
        cache?: DepartmentSyncCache;
    }) => Promise<unknown>;
    /** Full DingTalk department tree walk (best-effort during sync and explicit admin sync). */
    syncDepartmentTree?: (input: {
        client: DingtalkClient;
        corpId: string;
    }) => Promise<{ syncedCount: number; complete: boolean; truncated: boolean }>;
    /** Robot permissions shown to the member (memberPolicyStore in production); absent ⇒ admins only. */
    botAccess?: (accountId: string, role: AccountRole) => { companyBot: boolean; personalBot: boolean };
    log?: (message: string) => void;
}) {
    const now = deps.now ?? Date.now;
    const log = deps.log ?? (() => {});
    let syncRunning = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let timerMinutes = 0;
    const departmentSyncs = new Set<Promise<void>>();

    /** Never throws and never waits longer than `DEPARTMENT_SYNC_BUDGET_MS`. */
    async function syncDepartmentSafely(
        client: DingtalkClient,
        corpId: string,
        accountId: string,
        deptIds: readonly string[] | undefined,
        cache?: DepartmentSyncCache,
    ): Promise<void> {
        if (!deps.syncDepartment || !deptIds || deptIds.length === 0) return;
        let budget: ReturnType<typeof setTimeout> | null = null;
        try {
            await Promise.race([
                deps.syncDepartment({ client, corpId, accountId, deptIds, ...(cache ? { cache } : {}) }),
                new Promise<void>((resolve) => {
                    budget = setTimeout(resolve, DEPARTMENT_SYNC_BUDGET_MS);
                    budget.unref?.();
                }),
            ]);
        } catch {
            log('DingTalk department sync failed');
        } finally {
            if (budget) clearTimeout(budget);
        }
    }

    /** Sign-in path: runs in the background so the redirect never waits for the directory. */
    function syncDepartmentInBackground(client: DingtalkClient, corpId: string, accountId: string, deptIds?: readonly string[]): void {
        if (!deps.syncDepartment) return;
        const run = (async () => {
            let ids = deptIds;
            if (!ids) {
                // Admins skip the membership check at sign-in, so their departments are read here.
                const binding = await deps.repo.findBindingByAccount(accountId).catch(() => null);
                if (!binding) return;
                const status = await client.memberStatus(binding.userId, binding.unionId).catch(() => null);
                ids = status?.kind === 'active' ? status.deptIds : undefined;
            }
            await syncDepartmentSafely(client, corpId, accountId, ids);
        })().catch(() => {});
        departmentSyncs.add(run);
        void run.finally(() => departmentSyncs.delete(run));
    }

    function requireActive(): { runtime: DingtalkRuntime; credentials: DingtalkCredentials; client: DingtalkClient } {
        const runtime = deps.runtime();
        if (!runtime.active || !runtime.credentials) throw new AccessError(404, 'not_enabled', '钉钉登录尚未启用');
        return { runtime, credentials: runtime.credentials, client: deps.clientFor(runtime.credentials) };
    }

    async function requireAdmin(actorId: string): Promise<DingtalkAccount> {
        const actor = await deps.repo.getAccount(actorId);
        if (!actor?.enabled) throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
        if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
        return actor;
    }

    async function requireUser(accountId: string): Promise<DingtalkAccount> {
        const account = await deps.repo.getAccount(accountId);
        if (!account?.enabled) throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
        return account;
    }

    /** Members bound to DingTalk lose password sign-in while the admin switch is off; admins never do. */
    async function passwordLoginAllowed(account: { id: string; role: AccountRole }): Promise<boolean> {
        const runtime = deps.runtime();
        if (!runtime.active || runtime.allowPasswordLogin) return true;
        if (account.role === 'admin') return true;
        return (await deps.repo.findBindingByAccount(account.id)) === null;
    }

    async function startAuthorization(input: { purpose: 'login' } | { purpose: 'bind'; accountId: string; bearerToken: string }, rawReturnPath: unknown) {
        const { credentials } = requireActive();
        let accountId: string | null = null;
        let loginHash: string | null = null;
        if (input.purpose === 'bind') {
            await requireUser(input.accountId);
            if (await deps.repo.findBindingByAccount(input.accountId)) throw new AccessError(409, 'already_bound', '当前账号已绑定钉钉');
            accountId = input.accountId;
            loginHash = sha256(input.bearerToken);
        }
        const state = randomBytes(32).toString('base64url');
        const nonce = randomBytes(32).toString('base64url');
        const at = now();
        await deps.repo.purgeStates(new Date(at - 60 * 60_000)).catch(() => {});
        await deps.repo.createState({
            stateHash: sha256(state),
            nonceHash: sha256(nonce),
            purpose: input.purpose,
            accountId,
            loginHash,
            returnPath: sanitizeReturnPath(rawReturnPath),
            expiresAt: new Date(at + STATE_TTL_MS),
        });
        return {
            authorizeUrl: buildAuthorizeUrl({ appKey: credentials.appKey, corpId: credentials.corpId, redirectUri: deps.origin + CALLBACK_PATH, state }),
            nonce,
        };
    }

    /**
     * Unbound employee scanned in while `autoProvisionPending` is on: confirm the organisation
     * membership with DingTalk, then create a zero-permission member that waits for an admin.
     * Returns null when the identity was bound concurrently (caller retries as a bound login).
     */
    async function provisionPending(
        client: DingtalkClient,
        credentials: DingtalkCredentials,
        identity: DingtalkUserIdentity,
        returnPath: string,
        autoApproveByDepartment: boolean,
    ): Promise<CallbackResult | null> {
        const fail = (code: CallbackErrorCode): CallbackResult => ({ kind: 'error', code, returnPath });
        const lookup = await client.userIdByUnionId(identity.unionId);
        if (lookup.kind === 'not_found') return fail('not_member');
        if (lookup.kind !== 'found' || !DINGTALK_USER_ID_RE.test(lookup.userId)) return fail('status_unknown');
        const status = await client.memberStatus(lookup.userId, identity.unionId);
        if (status.kind === 'gone') return fail('not_member');
        if (status.kind !== 'active') return fail('status_unknown');
        const displayName = status.name ?? identity.nick ?? null;
        const created = await deps.repo.provisionPendingMember({
            corpId: credentials.corpId,
            unionId: identity.unionId,
            userId: lookup.userId,
            usernames: pendingUsernameCandidates(lookup.userId, identity.unionId),
            adminNote: displayName,
            requestedAt: now(),
        });
        if (created.kind === 'identity_taken') return null;
        if (created.kind !== 'created') return fail('status_unknown');
        if (autoApproveByDepartment && deps.tryAutoApproveByDepartment) {
            await syncDepartmentSafely(client, credentials.corpId, created.accountId, status.deptIds ?? []);
            let autoResult: { approved: boolean; roleProfileId?: string; roleProfileName?: string; matchedDeptId?: string; reason?: string } | null = null;
            try {
                autoResult = await deps.tryAutoApproveByDepartment({
                    accountId: created.accountId,
                    corpId: credentials.corpId,
                    userId: lookup.userId,
                    displayName,
                    deptIds: status.deptIds ?? [],
                    client,
                });
            } catch {
                log('DingTalk department auto-approval failed; keeping account pending');
            }
            if (autoResult?.approved) {
                await deps.repo.audit({
                    actorId: 'system',
                    targetId: created.accountId,
                    action: 'dingtalk.provision.auto_approved',
                    after: {
                        userId: lookup.userId,
                        username: created.username,
                        roleProfileId: autoResult.roleProfileId ?? null,
                        roleProfileName: autoResult.roleProfileName ?? null,
                        matchedDeptId: autoResult.matchedDeptId ?? null,
                    },
                });
                const token = await deps.repo.issueWebLogin(created.accountId);
                await deps.repo.audit({
                    actorId: created.accountId,
                    targetId: created.accountId,
                    action: 'dingtalk.login',
                    after: { pendingApproval: false, autoApprovedByDepartment: true },
                });
                return { kind: 'login', accountId: created.accountId, token, returnPath };
            }
        } else {
            syncDepartmentInBackground(client, credentials.corpId, created.accountId, status.deptIds ?? []);
        }
        await deps.repo.audit({ actorId: 'system', targetId: created.accountId, action: 'dingtalk.provision.pending', after: { userId: lookup.userId, username: created.username } });
        try {
            deps.onPendingProvisioned?.(created.accountId);
        } catch {
            log('DingTalk pending-approval notification failed');
        }
        const token = await deps.repo.issueWebLogin(created.accountId);
        await deps.repo.audit({ actorId: created.accountId, targetId: created.accountId, action: 'dingtalk.login', after: { pendingApproval: true } });
        return { kind: 'login', accountId: created.accountId, token, returnPath, pendingApproval: true };
    }

    async function handleCallback(input: { state: unknown; authCode: unknown; error: unknown; nonce: string | null }): Promise<CallbackResult> {
        const fail = (code: CallbackErrorCode, returnPath = '/'): CallbackResult => ({ kind: 'error', code, returnPath });
        let active;
        try {
            active = requireActive();
        } catch {
            return fail('not_enabled');
        }
        const { credentials, client } = active;
        if (typeof input.state !== 'string' || !TOKEN_RE.test(input.state) || !input.nonce || !TOKEN_RE.test(input.nonce)) return fail('state_invalid');
        const row = await deps.repo.consumeState(sha256(input.state), sha256(input.nonce), new Date(now()));
        if (!row || !safeEqualHex(row.nonceHash, sha256(input.nonce)) || row.expiresAt.getTime() <= now()) return fail('state_invalid');
        const returnPath = row.returnPath;
        if (input.error !== undefined && input.error !== null && input.error !== '') return fail('cancelled', returnPath);
        if (typeof input.authCode !== 'string' || !AUTH_CODE_RE.test(input.authCode)) return fail('state_invalid', returnPath);

        let identity;
        try {
            identity = await client.identify(input.authCode);
        } catch {
            return fail('upstream_error', returnPath);
        }
        if (!identity.corpId || identity.corpId !== credentials.corpId) return fail('corp_mismatch', returnPath);

        if (row.purpose === 'login') {
            let binding = await deps.repo.findBindingByUnionId(identity.unionId);
            if (!binding) {
                // Default (switch off): byte-identical "bind first" answer.
                if (!active.runtime.autoProvisionPending) return fail('not_bound', returnPath);
                const provisioned = await provisionPending(
                    client,
                    credentials,
                    identity,
                    returnPath,
                    active.runtime.autoApproveByDepartment === true,
                );
                if (provisioned) return provisioned;
                // Someone else's concurrent scan bound this identity first: continue as a bound login.
                binding = await deps.repo.findBindingByUnionId(identity.unionId);
                if (!binding) return fail('status_unknown', returnPath);
            }
            if (binding.corpId !== credentials.corpId) return fail('not_bound', returnPath);
            const account = await deps.repo.getAccount(binding.accountId);
            if (!account?.enabled) return fail('account_unavailable', returnPath);
            if (account.role !== 'admin') {
                // Pending (not yet approved) members are checked too, so leavers never get in.
                const status = await client.memberStatus(binding.userId, binding.unionId);
                if (status.kind === 'gone') {
                    if (await deps.repo.suspendForOffboarding(account.id, { trigger: 'login' })) deps.onSuspended?.(account.id);
                    return fail('account_unavailable', returnPath);
                }
                if (status.kind !== 'active') return fail('status_unknown', returnPath);
                await deps.repo.touchChecked([account.id], new Date(now()));
                syncDepartmentInBackground(client, credentials.corpId, account.id, status.deptIds ?? []);
            } else {
                syncDepartmentInBackground(client, credentials.corpId, account.id);
            }
            const token = await deps.repo.issueWebLogin(account.id);
            await deps.repo.audit({ actorId: account.id, targetId: account.id, action: 'dingtalk.login' });
            const pending = account.role !== 'admin' && deps.isApprovalPending?.(account.id) === true;
            return { kind: 'login', accountId: account.id, token, returnPath, ...(pending ? { pendingApproval: true as const } : {}) };
        }

        // Self-service binding: the starting web login must still be alive.
        if (!row.accountId || !row.loginHash || !(await deps.repo.isWebLoginValid(row.loginHash, row.accountId, new Date(now())))) {
            return fail('session_expired', returnPath);
        }
        const account = await deps.repo.getAccount(row.accountId);
        if (!account?.enabled) return fail('session_expired', returnPath);
        if (await deps.repo.findBindingByAccount(account.id)) return fail('already_bound', returnPath);
        const taken = await deps.repo.findBindingByUnionId(identity.unionId);
        if (taken) return fail('identity_taken', returnPath);
        const lookup = await client.userIdByUnionId(identity.unionId);
        if (lookup.kind === 'not_found') return fail('not_member', returnPath);
        if (lookup.kind !== 'found') return fail('status_unknown', returnPath);
        const status = await client.memberStatus(lookup.userId, identity.unionId);
        if (status.kind === 'gone') return fail('not_member', returnPath);
        if (status.kind !== 'active') return fail('status_unknown', returnPath);
        const created = await deps.repo.createBinding({
            accountId: account.id, corpId: credentials.corpId, unionId: identity.unionId, userId: lookup.userId, boundById: account.id,
        });
        if (created === 'account_taken') return fail('already_bound', returnPath);
        if (created === 'identity_taken') return fail('identity_taken', returnPath);
        await syncDepartmentSafely(client, credentials.corpId, account.id, status.deptIds);
        await deps.repo.audit({ actorId: account.id, targetId: account.id, action: 'dingtalk.bind.self', after: { userId: lookup.userId } });
        return { kind: 'bound', returnPath };
    }

    async function me(accountId: string) {
        const { runtime } = requireActive();
        const account = await requireUser(accountId);
        const binding = await deps.repo.findBindingByAccount(account.id);
        const isAdmin = account.role === 'admin';
        return {
            enabled: true as const,
            bound: binding !== null,
            boundAt: binding ? binding.createdAt.toISOString() : null,
            allowPasswordLogin: runtime.allowPasswordLogin,
            passwordLoginBlocked: binding !== null && !runtime.allowPasswordLogin && !isAdmin,
            canSelfUnbind: binding !== null && (runtime.allowPasswordLogin || isAdmin),
            // Without a lookup the defaults apply: the company robot is on for everyone, a personal
            // robot only for admins (see `resolveDingtalkBotAccess`).
            botAccess: deps.botAccess?.(account.id, account.role) ?? { companyBot: true, personalBot: isAdmin },
        };
    }

    async function unbindSelf(accountId: string) {
        const { runtime } = requireActive();
        const account = await requireUser(accountId);
        if (!runtime.allowPasswordLogin && account.role !== 'admin') {
            throw new AccessError(403, 'unbind_requires_admin', '当前仅允许钉钉登录，解绑请联系管理员');
        }
        if (!(await deps.repo.deleteBinding(account.id))) throw new AccessError(404, 'not_bound', '当前账号未绑定钉钉');
        await deps.repo.audit({ actorId: account.id, targetId: account.id, action: 'dingtalk.unbind.self' });
        return { bound: false };
    }

    async function adminList(actorId: string) {
        requireActive();
        await requireAdmin(actorId);
        const rows = await deps.repo.listBindings();
        return rows.map((row) => ({
            accountId: row.accountId,
            userId: row.userId,
            boundAt: row.createdAt.toISOString(),
            boundById: row.boundById,
            lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
            offboarded: row.offboardedAt !== null && !row.account.enabled,
            offboardedAt: row.offboardedAt ? row.offboardedAt.toISOString() : null,
        }));
    }

    async function adminBind(actorId: string, accountId: string, userId: string) {
        const { credentials, client } = requireActive();
        await requireAdmin(actorId);
        if (!DINGTALK_USER_ID_RE.test(userId)) throw new AccessError(400, 'invalid_input', '输入无效');
        const target = await deps.repo.getAccount(accountId);
        if (!target) throw new AccessError(404, 'not_found', '账号不存在');
        if (await deps.repo.findBindingByAccount(accountId)) throw new AccessError(409, 'already_bound', '该账号已绑定钉钉');
        const status = await client.memberStatus(userId);
        if (status.kind === 'gone') throw new AccessError(404, 'not_member', '企业通讯录中找不到该成员');
        if (status.kind !== 'active' || !status.unionId) throw new AccessError(503, 'status_unknown', '暂时无法确认该成员信息，请稍后重试');
        if (await deps.repo.findBindingByUnionId(status.unionId)) throw new AccessError(409, 'identity_taken', '该钉钉身份已绑定其他账号');
        const created = await deps.repo.createBinding({ accountId, corpId: credentials.corpId, unionId: status.unionId, userId, boundById: actorId });
        if (created === 'account_taken') throw new AccessError(409, 'already_bound', '该账号已绑定钉钉');
        if (created === 'identity_taken') throw new AccessError(409, 'identity_taken', '该钉钉身份已绑定其他账号');
        await syncDepartmentSafely(client, credentials.corpId, accountId, status.deptIds);
        await deps.repo.audit({ actorId, targetId: accountId, action: 'dingtalk.bind.admin', after: { userId } });
        return { accountId, bound: true };
    }

    async function adminUnbind(actorId: string, accountId: string) {
        requireActive();
        await requireAdmin(actorId);
        if (!(await deps.repo.deleteBinding(accountId))) throw new AccessError(404, 'not_bound', '该账号未绑定钉钉');
        await deps.repo.audit({ actorId, targetId: accountId, action: 'dingtalk.unbind.admin' });
        return { accountId, bound: false };
    }

    async function adminRestore(actorId: string, accountId: string) {
        requireActive();
        await requireAdmin(actorId);
        if (!(await deps.repo.restoreOffboarded(actorId, accountId))) throw new AccessError(409, 'not_offboarded', '该账号不是因离职停用');
        return { accountId, enabled: true };
    }

    async function runMembershipSync(): Promise<SyncReport> {
        const empty = { checked: 0, active: 0, gone: 0, unknown: 0, suspended: 0, aborted: false };
        const runtime = deps.runtime();
        if (!runtime.active || !runtime.credentials) return { ...empty, skipped: true };
        if (syncRunning) return { ...empty, running: true };
        syncRunning = true;
        try {
            const client = deps.clientFor(runtime.credentials);
            const corpId = runtime.credentials.corpId;
            if (deps.syncDepartmentTree) {
                await deps.syncDepartmentTree({ client, corpId }).catch(() => null);
            }
            const bindings = (await deps.repo.listBindings()).filter((row) => row.account.enabled && row.corpId === corpId);
            const candidates = bindings.filter((row) => row.account.role !== 'admin');
            const activeIds: string[] = [];
            const goneIds: string[] = [];
            let unknown = 0;
            // One cache for the whole run: colleagues share departments, so each is asked for once.
            const departmentCache = deps.syncDepartment ? createDepartmentSyncCache() : undefined;
            for (const row of candidates) {
                const status = await client.memberStatus(row.userId, row.unionId);
                if (status.kind === 'active') {
                    activeIds.push(row.accountId);
                    await syncDepartmentSafely(client, corpId, row.accountId, status.deptIds, departmentCache);
                } else if (status.kind === 'gone') goneIds.push(row.accountId);
                else unknown += 1;
            }
            if (deps.syncDepartment) {
                // Admins are never part of the membership check; their department is read for accounting only.
                for (const row of bindings.filter((item) => item.account.role === 'admin')) {
                    const status = await client.memberStatus(row.userId, row.unionId).catch(() => null);
                    if (status?.kind === 'active') await syncDepartmentSafely(client, corpId, row.accountId, status.deptIds, departmentCache);
                }
            }
            if (activeIds.length) await deps.repo.touchChecked(activeIds, new Date(now()));
            const report = { checked: candidates.length, active: activeIds.length, gone: goneIds.length, unknown, suspended: 0, aborted: false };
            if (goneIds.length > massOffboardingThreshold(candidates.length)) {
                report.aborted = true;
                await deps.repo.audit({ actorId: 'system', targetId: 'dingtalk', action: 'dingtalk.sync.aborted', after: { checked: report.checked, gone: report.gone } });
                log(`DingTalk membership sync aborted: ${report.gone}/${report.checked} reported gone`);
                return report;
            }
            for (const id of goneIds) {
                if (await deps.repo.suspendForOffboarding(id, { trigger: 'sync' })) {
                    report.suspended += 1;
                    deps.onSuspended?.(id);
                }
            }
            log(`DingTalk membership sync: checked=${report.checked} active=${report.active} gone=${report.gone} unknown=${report.unknown} suspended=${report.suspended}`);
            return report;
        } finally {
            syncRunning = false;
        }
    }

    async function adminRunSync(actorId: string) {
        requireActive();
        await requireAdmin(actorId);
        return runMembershipSync();
    }

    async function adminSyncDepartmentTree(actorId: string) {
        requireActive();
        await requireAdmin(actorId);
        const runtime = deps.runtime();
        if (!runtime.credentials || !deps.syncDepartmentTree) {
            return { syncedCount: 0, complete: false, truncated: false };
        }
        const client = deps.clientFor(runtime.credentials);
        return deps.syncDepartmentTree({ client, corpId: runtime.credentials.corpId });
    }

    /** Starts, retunes or stops the periodic check. Inactive feature ⇒ no timer at all. */
    function reconcileScheduler() {
        const runtime = deps.runtime();
        const minutes = runtime.active ? runtime.syncIntervalMinutes : 0;
        if (minutes === timerMinutes) return;
        if (timer) clearInterval(timer);
        timer = null;
        timerMinutes = minutes;
        if (!minutes) return;
        timer = setInterval(() => {
            void runMembershipSync().catch(() => log('DingTalk membership sync failed'));
        }, minutes * 60_000);
        timer.unref?.();
    }

    function stopScheduler() {
        if (timer) clearInterval(timer);
        timer = null;
        timerMinutes = 0;
    }

    return {
        active: () => deps.runtime().active,
        assertAdmin: requireAdmin,
        passwordLoginAllowed,
        startAuthorization,
        handleCallback,
        me,
        unbindSelf,
        adminList,
        adminBind,
        adminUnbind,
        adminRestore,
        adminRunSync,
        adminSyncDepartmentTree,
        runMembershipSync,
        reconcileScheduler,
        stopScheduler,
        schedulerMinutes: () => timerMinutes,
        /** Resolves once every background department sync started so far has finished (tests, shutdown). */
        async whenDepartmentSyncIdle(): Promise<void> {
            while (departmentSyncs.size > 0) await Promise.all([...departmentSyncs]);
        },
    };
}

export type DingtalkService = ReturnType<typeof createDingtalkService>;
