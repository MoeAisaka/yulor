import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccessError, type AccountRole } from '../policy';
import { pkceChallengeS256, type OidcClient } from './client';
import { openOidcIdToken, sealOidcIdToken, type OidcCredentials, type OidcRuntime } from './config';
import { OidcTokenError } from './jwks';

export const OIDC_STATE_TTL_MS = 10 * 60_000;
export const OIDC_CALLBACK_PATH = '/v1/lmc/auth/oidc/callback';
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const AUTH_CODE_RE = /^[\x21-\x7e]{1,1024}$/;
const USERNAME_RE = /^[\p{L}\p{N}_-]{3,64}$/u;

export type OidcAccount = { id: string; role: AccountRole; enabled: boolean };

export type OidcBinding = {
    accountId: string;
    issuer: string;
    subject: string;
    preferredUsername: string | null;
    displayName: string | null;
    boundById: string;
    createdAt: Date;
    lastLoginAt: Date | null;
};

export type OidcStateRow = {
    stateHash: string;
    nonceHash: string;
    oidcNonce: string;
    codeVerifier: string;
    purpose: 'login' | 'bind';
    accountId: string | null;
    loginHash: string | null;
    returnPath: string;
    expiresAt: Date;
};

export type OidcAuditEntry = {
    actorId: string;
    targetId: string;
    action: string;
    after?: Record<string, unknown>;
};

export type OidcExternalDingtalkBinding = {
    corpId: string;
    userId: string;
    unionId: string;
};

export type OidcPendingProvisionInput = {
    issuer: string;
    subject: string;
    preferredUsername: string | null;
    displayName: string | null;
    usernames: string[];
    adminNote: string | null;
    requestedAt: number;
    dingtalkBinding?: OidcExternalDingtalkBinding | null;
};

export type OidcPendingProvisionResult =
    | { kind: 'created'; accountId: string; username: string }
    | { kind: 'identity_taken' }
    | { kind: 'unavailable' };

export type OidcSessionExtras = {
    authMethod: 'oidc';
    oidcIssuer: string;
    oidcIdTokenSealed: string;
};

export interface OidcRepo {
    getAccount(id: string): Promise<OidcAccount | null>;
    findBindingByAccount(accountId: string): Promise<OidcBinding | null>;
    findBindingBySubject(issuer: string, subject: string): Promise<OidcBinding | null>;
    listBindings(): Promise<Array<OidcBinding & { account: OidcAccount }>>;
    createBinding(row: Omit<OidcBinding, 'createdAt' | 'lastLoginAt'>): Promise<'ok' | 'account_taken' | 'identity_taken'>;
    touchLogin(accountId: string, meta: { preferredUsername: string | null; displayName: string | null; at: Date }): Promise<void>;
    deleteBinding(accountId: string): Promise<boolean>;
    createState(row: OidcStateRow): Promise<void>;
    consumeState(stateHash: string, nonceHash: string, now: Date): Promise<OidcStateRow | null>;
    purgeStates(before: Date): Promise<void>;
    isWebLoginValid(loginHash: string, accountId: string, now: Date): Promise<boolean>;
    issueWebLogin(accountId: string, extras: OidcSessionExtras): Promise<string>;
    audit(entry: OidcAuditEntry): Promise<void>;
    provisionPendingMember(input: OidcPendingProvisionInput): Promise<OidcPendingProvisionResult>;
}

export type OidcCallbackErrorCode =
    | 'not_enabled'
    | 'state_invalid'
    | 'cancelled'
    | 'upstream_error'
    | 'token_invalid'
    | 'not_bound'
    | 'account_unavailable'
    | 'identity_taken'
    | 'already_bound'
    | 'session_expired'
    | 'provision_failed';

export type OidcCallbackResult =
    | { kind: 'login'; accountId: string; token: string; returnPath: string; pendingApproval?: true }
    | { kind: 'bound'; returnPath: string }
    | { kind: 'error'; code: OidcCallbackErrorCode; returnPath: string };

export type ExternalMatchResult =
    | { kind: 'matched'; accountId: string; blocked?: boolean }
    | { kind: 'none' };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const safeEqualHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function sanitizeOidcReturnPath(raw: unknown): string {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return '/';
    if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/v1/')) return '/';
    if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return '/';
    try {
        const parsed = new URL(raw, 'http://placeholder.invalid');
        if (parsed.origin !== 'http://placeholder.invalid') return '/';
        // Re-validate after WHATWG dot-segment normalization (blocks `/.//evil.com//x` and `/./v1/...`).
        if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//') || parsed.pathname.startsWith('/v1/')) return '/';
        parsed.searchParams.delete('oidc');
        parsed.searchParams.delete('dingtalk');
        const normalized = parsed.pathname + parsed.search + parsed.hash;
        if (!normalized.startsWith('/') || normalized.startsWith('//') || normalized.length > 512) return '/';
        return normalized;
    } catch {
        return '/';
    }
}

export function pendingOidcUsernameCandidates(preferredUsername: string | null, issuer: string, subject: string): string[] {
    const slug = String(preferredUsername ?? '')
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/_{2,}/g, '_')
        .replace(/^[_-]+|[_-]+$/g, '')
        .slice(0, 60);
    const digest = createHash('sha256').update(`oidc-pending:${issuer}\u0000${subject}`).digest('hex');
    const candidates = [slug ? `sso_${slug}` : '', `sso_${digest.slice(0, 10)}`, `sso_${digest.slice(0, 20)}`];
    return Array.from(new Set(candidates.filter((name) => USERNAME_RE.test(name))));
}

export function createOidcService(deps: {
    repo: OidcRepo;
    runtime: () => OidcRuntime;
    clientFor: (credentials: OidcCredentials) => OidcClient;
    origin: string;
    now?: () => number;
    isApprovalPending?: (accountId: string) => boolean;
    onPendingProvisioned?: (accountId: string) => void;
    /** Optional hook to auto-link existing accounts via verified external directory identifiers (e.g. DingTalk). */
    matchExistingAccount?: (hint: { dingtalkUserId: string | null; dingtalkUnionId: string | null }) => Promise<ExternalMatchResult>;
    /** Optional hook to attach a verified external directory binding when provisioning a new pending account. */
    resolveExternalDingtalkBinding?: (hint: { dingtalkUserId: string | null; dingtalkUnionId: string | null }) => Promise<OidcExternalDingtalkBinding | null>;
    /** Optional check (e.g. offboarded directory binding) that fails closed on OIDC login. */
    isAccountBlocked?: (accountId: string) => Promise<boolean>;
    log?: (message: string) => void;
}) {
    const now = deps.now ?? Date.now;
    const log = deps.log ?? (() => {});

    function requireActive(): { runtime: OidcRuntime; credentials: OidcCredentials; client: OidcClient } {
        const runtime = deps.runtime();
        if (!runtime.active || !runtime.credentials) throw new AccessError(404, 'not_enabled', '统一登录尚未启用');
        return { runtime, credentials: runtime.credentials, client: deps.clientFor(runtime.credentials) };
    }

    async function requireAdmin(actorId: string): Promise<OidcAccount> {
        const actor = await deps.repo.getAccount(actorId);
        if (!actor?.enabled) throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
        if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
        return actor;
    }

    async function requireUser(accountId: string): Promise<OidcAccount> {
        const account = await deps.repo.getAccount(accountId);
        if (!account?.enabled) throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
        return account;
    }

    async function passwordLoginAllowed(account: { id: string; role: AccountRole }): Promise<boolean> {
        const runtime = deps.runtime();
        if (!runtime.active || runtime.allowPasswordLogin) return true;
        if (account.role === 'admin') return true;
        return (await deps.repo.findBindingByAccount(account.id)) === null;
    }

    async function startAuthorization(
        input: { purpose: 'login' } | { purpose: 'bind'; accountId: string; bearerToken: string },
        rawReturnPath: unknown,
    ) {
        const { client } = requireActive();
        let accountId: string | null = null;
        let loginHash: string | null = null;
        if (input.purpose === 'bind') {
            await requireUser(input.accountId);
            if (await deps.repo.findBindingByAccount(input.accountId)) {
                throw new AccessError(409, 'already_bound', '当前账号已绑定统一登录');
            }
            accountId = input.accountId;
            loginHash = sha256(input.bearerToken);
        }
        const state = randomBytes(32).toString('base64url');
        const nonce = randomBytes(32).toString('base64url');
        const oidcNonce = randomBytes(32).toString('base64url');
        const codeVerifier = randomBytes(32).toString('base64url');
        const codeChallenge = pkceChallengeS256(codeVerifier);
        const at = now();

        let authorizeUrl: string;
        try {
            authorizeUrl = await client.buildAuthorizeUrl({
                redirectUri: deps.origin + OIDC_CALLBACK_PATH,
                state,
                oidcNonce,
                codeChallenge,
            });
        } catch {
            throw new AccessError(502, 'upstream_error', '无法连接统一登录服务，请稍后重试');
        }

        await deps.repo.purgeStates(new Date(at - 60 * 60_000)).catch(() => {});
        await deps.repo.createState({
            stateHash: sha256(state),
            nonceHash: sha256(nonce),
            oidcNonce,
            codeVerifier,
            purpose: input.purpose,
            accountId,
            loginHash,
            returnPath: sanitizeOidcReturnPath(rawReturnPath),
            expiresAt: new Date(at + OIDC_STATE_TTL_MS),
        });
        return { authorizeUrl, nonce };
    }

    async function handleCallback(input: {
        state: unknown;
        code: unknown;
        error: unknown;
        nonce: string | null;
    }): Promise<OidcCallbackResult> {
        const fail = (code: OidcCallbackErrorCode, returnPath = '/'): OidcCallbackResult => ({ kind: 'error', code, returnPath });
        let active;
        try {
            active = requireActive();
        } catch {
            return fail('not_enabled');
        }
        const { runtime, credentials, client } = active;
        if (typeof input.state !== 'string' || !TOKEN_RE.test(input.state) || !input.nonce || !TOKEN_RE.test(input.nonce)) {
            return fail('state_invalid');
        }
        const row = await deps.repo.consumeState(sha256(input.state), sha256(input.nonce), new Date(now()));
        if (!row || !safeEqualHex(row.nonceHash, sha256(input.nonce)) || row.expiresAt.getTime() <= now()) {
            return fail('state_invalid');
        }
        const returnPath = row.returnPath;
        if (input.error !== undefined && input.error !== null && input.error !== '') {
            return fail('cancelled', returnPath);
        }
        if (typeof input.code !== 'string' || !AUTH_CODE_RE.test(input.code)) {
            return fail('state_invalid', returnPath);
        }

        let exchange;
        try {
            exchange = await client.exchangeCode({
                code: input.code,
                redirectUri: deps.origin + OIDC_CALLBACK_PATH,
                codeVerifier: row.codeVerifier,
                expectedNonce: row.oidcNonce,
            });
        } catch (error) {
            return fail(error instanceof OidcTokenError ? 'token_invalid' : 'upstream_error', returnPath);
        }

        let userInfo;
        try {
            userInfo = await client.fetchUserInfo({
                accessToken: exchange.accessToken,
                expectedSub: exchange.verified.sub,
                claims: {
                    usernameClaim: runtime.usernameClaim,
                    displayNameClaim: runtime.displayNameClaim,
                    dingtalkUserIdClaim: runtime.dingtalkUserIdClaim,
                    dingtalkUnionIdClaim: runtime.dingtalkUnionIdClaim,
                },
            });
        } catch (error) {
            return fail(error instanceof OidcTokenError ? 'token_invalid' : 'upstream_error', returnPath);
        }

        const sub = exchange.verified.sub;
        const claimStr = (key: string | null) => {
            if (!key) return null;
            const v = exchange.verified.rawClaims[key];
            return typeof v === 'string' && v.trim() ? v.trim().slice(0, 128) : null;
        };
        const preferredUsername = userInfo.preferredUsername ?? claimStr(runtime.usernameClaim) ?? claimStr('preferred_username');
        const displayName = userInfo.displayName ?? claimStr(runtime.displayNameClaim) ?? claimStr('name');
        const dingtalkUserId = userInfo.dingtalkUserId ?? claimStr(runtime.dingtalkUserIdClaim);
        const dingtalkUnionId = userInfo.dingtalkUnionId ?? claimStr(runtime.dingtalkUnionIdClaim);

        if (row.purpose === 'login') {
            let binding = await deps.repo.findBindingBySubject(credentials.issuer, sub);

            if (!binding && deps.matchExistingAccount && (dingtalkUserId || dingtalkUnionId)) {
                const matched = await deps.matchExistingAccount({ dingtalkUserId, dingtalkUnionId });
                if (matched.kind === 'matched') {
                    if (matched.blocked) return fail('account_unavailable', returnPath);
                    const existingAccount = await deps.repo.getAccount(matched.accountId);
                    if (!existingAccount?.enabled) return fail('account_unavailable', returnPath);
                    // Privileged accounts (admin and co-admin) never auto-link from external claims and never
                    // fall through into duplicate pending accounts: an IdP claim alone must not grant management rights.
                    if (existingAccount.role === 'admin' || existingAccount.role === 'executive' || existingAccount.role === 'co_admin') return fail('not_bound', returnPath);
                    const linkResult = await deps.repo.createBinding({
                        accountId: existingAccount.id,
                        issuer: credentials.issuer,
                        subject: sub,
                        preferredUsername,
                        displayName,
                        boundById: 'system',
                    });
                    if (linkResult === 'ok') {
                        await deps.repo.audit({
                            actorId: 'system',
                            targetId: existingAccount.id,
                            action: 'oidc.bind.auto_link',
                            after: { issuer: credentials.issuer, subject: sub },
                        });
                    } else if (linkResult === 'account_taken') {
                        return fail('already_bound', returnPath);
                    }
                    binding = await deps.repo.findBindingBySubject(credentials.issuer, sub);
                }
            }

            if (!binding) {
                if (!runtime.autoProvisionPending) return fail('not_bound', returnPath);
                let externalDt: OidcExternalDingtalkBinding | null = null;
                if (deps.resolveExternalDingtalkBinding && (dingtalkUserId || dingtalkUnionId)) {
                    externalDt = await deps.resolveExternalDingtalkBinding({ dingtalkUserId, dingtalkUnionId }).catch(() => null);
                }
                const created = await deps.repo.provisionPendingMember({
                    issuer: credentials.issuer,
                    subject: sub,
                    preferredUsername,
                    displayName,
                    usernames: pendingOidcUsernameCandidates(preferredUsername, credentials.issuer, sub),
                    adminNote: displayName ?? preferredUsername ?? null,
                    requestedAt: now(),
                    dingtalkBinding: externalDt,
                });
                if (created.kind === 'created') {
                    await deps.repo.audit({
                        actorId: 'system',
                        targetId: created.accountId,
                        action: 'oidc.provision.pending',
                        after: { issuer: credentials.issuer, subject: sub, username: created.username },
                    });
                    try {
                        deps.onPendingProvisioned?.(created.accountId);
                    } catch {
                        log('OIDC pending-approval notification failed');
                    }
                    const token = await deps.repo.issueWebLogin(created.accountId, {
                        authMethod: 'oidc',
                        oidcIssuer: credentials.issuer,
                        oidcIdTokenSealed: sealOidcIdToken(exchange.idToken, created.accountId),
                    });
                    await deps.repo.audit({
                        actorId: created.accountId,
                        targetId: created.accountId,
                        action: 'oidc.login',
                        after: { pendingApproval: true },
                    });
                    return { kind: 'login', accountId: created.accountId, token, returnPath, pendingApproval: true };
                }
                if (created.kind === 'identity_taken') {
                    binding = await deps.repo.findBindingBySubject(credentials.issuer, sub);
                    if (!binding) return fail('identity_taken', returnPath);
                } else {
                    return fail('provision_failed', returnPath);
                }
            }

            const account = await deps.repo.getAccount(binding.accountId);
            if (!account?.enabled) return fail('account_unavailable', returnPath);
            if (account.role !== 'admin' && deps.isAccountBlocked && (await deps.isAccountBlocked(account.id))) {
                return fail('account_unavailable', returnPath);
            }
            await deps.repo.touchLogin(account.id, { preferredUsername, displayName, at: new Date(now()) }).catch(() => {});
            const token = await deps.repo.issueWebLogin(account.id, {
                authMethod: 'oidc',
                oidcIssuer: credentials.issuer,
                oidcIdTokenSealed: sealOidcIdToken(exchange.idToken, account.id),
            });
            await deps.repo.audit({ actorId: account.id, targetId: account.id, action: 'oidc.login' });
            const pending = account.role !== 'admin' && deps.isApprovalPending?.(account.id) === true;
            return { kind: 'login', accountId: account.id, token, returnPath, ...(pending ? { pendingApproval: true as const } : {}) };
        }

        // Self-service binding: initiating web login must still be alive.
        if (!row.accountId || !row.loginHash || !(await deps.repo.isWebLoginValid(row.loginHash, row.accountId, new Date(now())))) {
            return fail('session_expired', returnPath);
        }
        const account = await deps.repo.getAccount(row.accountId);
        if (!account?.enabled) return fail('session_expired', returnPath);
        if (await deps.repo.findBindingByAccount(account.id)) return fail('already_bound', returnPath);
        if (await deps.repo.findBindingBySubject(credentials.issuer, sub)) return fail('identity_taken', returnPath);

        const created = await deps.repo.createBinding({
            accountId: account.id,
            issuer: credentials.issuer,
            subject: sub,
            preferredUsername,
            displayName,
            boundById: account.id,
        });
        if (created === 'account_taken') return fail('already_bound', returnPath);
        if (created === 'identity_taken') return fail('identity_taken', returnPath);
        await deps.repo.audit({
            actorId: account.id,
            targetId: account.id,
            action: 'oidc.bind.self',
            after: { issuer: credentials.issuer, subject: sub },
        });
        return { kind: 'bound', returnPath };
    }

    async function buildSessionLogoutUrl(accountId: string, extras: unknown): Promise<string | null> {
        if (!extras || typeof extras !== 'object' || Array.isArray(extras)) return null;
        const record = extras as Record<string, unknown>;
        if (record.authMethod !== 'oidc') return null;
        const runtime = deps.runtime();
        if (!runtime.active || !runtime.credentials) return null;
        if (record.oidcIssuer !== runtime.credentials.issuer) return null;
        if (typeof record.oidcIdTokenSealed !== 'string') return null;
        const idToken = openOidcIdToken(record.oidcIdTokenSealed, accountId);
        if (!idToken) return null;
        try {
            const client = deps.clientFor(runtime.credentials);
            return await client.buildLogoutUrl({
                idTokenHint: idToken,
                postLogoutRedirectUri: runtime.credentials.postLogoutRedirectUri,
            });
        } catch {
            return null;
        }
    }

    async function me(accountId: string) {
        const { runtime } = requireActive();
        const account = await requireUser(accountId);
        const binding = await deps.repo.findBindingByAccount(account.id);
        const isAdmin = account.role === 'admin';
        return {
            enabled: true as const,
            displayName: runtime.displayName,
            bound: binding !== null,
            boundAt: binding ? binding.createdAt.toISOString() : null,
            preferredUsername: binding?.preferredUsername ?? null,
            oidcDisplayName: binding?.displayName ?? null,
            allowPasswordLogin: runtime.allowPasswordLogin,
            passwordLoginBlocked: binding !== null && !runtime.allowPasswordLogin && !isAdmin,
            canSelfUnbind: binding !== null && (runtime.allowPasswordLogin || isAdmin),
        };
    }

    async function unbindSelf(accountId: string) {
        const { runtime } = requireActive();
        const account = await requireUser(accountId);
        if (!runtime.allowPasswordLogin && account.role !== 'admin') {
            throw new AccessError(403, 'unbind_requires_admin', '当前仅允许统一登录，解绑请联系管理员');
        }
        if (!(await deps.repo.deleteBinding(account.id))) {
            throw new AccessError(404, 'not_bound', '当前账号未绑定统一登录');
        }
        await deps.repo.audit({ actorId: account.id, targetId: account.id, action: 'oidc.unbind.self' });
        return { bound: false };
    }

    async function adminList(actorId: string) {
        requireActive();
        await requireAdmin(actorId);
        const rows = await deps.repo.listBindings();
        return rows.map((row) => ({
            accountId: row.accountId,
            issuer: row.issuer,
            subject: row.subject,
            preferredUsername: row.preferredUsername,
            displayName: row.displayName,
            boundAt: row.createdAt.toISOString(),
            boundById: row.boundById,
            lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
        }));
    }

    async function adminUnbind(actorId: string, accountId: string) {
        requireActive();
        await requireAdmin(actorId);
        if (!(await deps.repo.deleteBinding(accountId))) {
            throw new AccessError(404, 'not_bound', '该账号未绑定统一登录');
        }
        await deps.repo.audit({ actorId, targetId: accountId, action: 'oidc.unbind.admin' });
        return { accountId, bound: false };
    }

    async function adminTestConfig(actorId: string) {
        await requireAdmin(actorId);
        const runtime = deps.runtime();
        if (!runtime.credentials) {
            throw new AccessError(400, 'incomplete_config', '测试前请填写完整的 Issuer、Client ID 与 Client Secret');
        }
        try {
            const summary = await deps.clientFor(runtime.credentials).testDiscovery();
            return { ok: true as const, ...summary };
        } catch (error) {
            const code = error instanceof Error ? error.message : 'discovery_failed';
            throw new AccessError(502, 'upstream_error', `OIDC 发现或 JWKS 验证失败 (${code})`);
        }
    }

    return {
        active: () => deps.runtime().active,
        displayName: () => deps.runtime().displayName,
        assertAdmin: requireAdmin,
        passwordLoginAllowed,
        startAuthorization,
        handleCallback,
        buildSessionLogoutUrl,
        me,
        unbindSelf,
        adminList,
        adminUnbind,
        adminTestConfig,
    };
}

export type OidcService = ReturnType<typeof createOidcService>;
