import { multiAccountEnabled } from './features';
import { memberPolicyStore } from './memberPolicies';

/**
 * Pending-approval gate for self-onboarded accounts (DingTalk scan with `autoProvisionPending`).
 *
 * A pending account holds a valid web login but no permissions. Until an administrator approves
 * it, every authenticated HTTP route and the realtime socket are refused fail-closed, except the
 * handful of routes the waiting screen needs to show who is signed in and to sign out. Public,
 * unauthenticated routes are listed too so a stale session cookie or bearer never locks a waiting
 * user out of signing in again.
 */
export const PENDING_APPROVAL_CODE = 'pending_approval';
export const PENDING_APPROVAL_MESSAGE = '账号待管理员分配权限，暂不可用';
export const PENDING_APPROVAL_BODY = Object.freeze({ error: PENDING_APPROVAL_MESSAGE, code: PENDING_APPROVAL_CODE });

const ALLOWED_ROUTES: ReadonlySet<string> = new Set([
    // What the waiting screen needs.
    'GET /v1/lmc/session',
    'POST /v1/lmc/logout',
    'GET /v1/lmc/accounts/me',
    'GET /v1/lmc/dingtalk/me',
    'GET /v1/account/profile',
    // Public routes that never depend on the caller's identity.
    'GET /v1/lmc/setup/status',
    'POST /v1/lmc/login',
    'POST /v1/lmc/dingtalk/login/start',
    'GET /v1/lmc/dingtalk/callback',
]);

/**
 * Pure allowlist check. Exact match on the raw (still percent-encoded) pathname, so any
 * encoding trick, trailing slash or duplicate slash simply falls outside the list and is refused.
 */
export function isPendingApprovalAllowedRoute(method: string, pathname: string): boolean {
    if (typeof method !== 'string' || typeof pathname !== 'string') return false;
    const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
    return ALLOWED_ROUTES.has(`${verb} ${pathname}`);
}

export type RoleLookup = (accountId: string) => Promise<string | null | undefined>;

/**
 * True when the account must be refused. Admins are never held back even if the stored JSON
 * were tampered with; a failed role lookup refuses (fail closed). Costs one cached stat per call
 * and a database read only for accounts that are actually pending.
 */
export async function isPendingApprovalBlocked(accountId: string, lookupRole: RoleLookup): Promise<boolean> {
    if (!multiAccountEnabled()) return false;
    if (!memberPolicyStore.isApprovalPending(accountId)) return false;
    try {
        return (await lookupRole(accountId)) !== 'admin';
    } catch {
        return true;
    }
}

/** Raw pathname of a request URL (no query), without decoding. */
export function requestPathname(url: string): string {
    const raw = typeof url === 'string' ? url : '';
    const cut = raw.search(/[?#]/);
    return cut === -1 ? raw : raw.slice(0, cut);
}

/** API prefixes that a cookie-only request may reach; static web assets stay reachable. */
export function isApiPath(pathname: string): boolean {
    return /^\/v\d+\//.test(pathname);
}

export function extractAuthorizationToken(header: unknown): string | null {
    if (typeof header !== 'string') return null;
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : header.trim();
    return token.length > 0 ? token : null;
}

export function readSessionCookie(cookieHeader: unknown): string | null {
    if (typeof cookieHeader !== 'string' || !cookieHeader) return null;
    for (const part of cookieHeader.split(';')) {
        const trimmed = part.trim();
        if (trimmed.startsWith('lmc_session=')) {
            const value = trimmed.slice('lmc_session='.length);
            return value || null;
        }
    }
    return null;
}

export type PendingGuardDeps = {
    verifyToken: (token: string) => Promise<{ userId: string } | null | undefined>;
    lookupRole: RoleLookup;
};

/**
 * Decides whether an HTTP request must be refused for a pending account.
 * `verifiedUserId` is the bearer identity when the caller already verified one; otherwise the
 * `lmc_session` cookie is checked for API paths, but only while someone is pending at all.
 */
export async function shouldRefusePendingRequest(
    input: { method: string; url: string; verifiedUserId: string | null; hasBearer: boolean; cookie: unknown },
    deps: PendingGuardDeps,
): Promise<boolean> {
    if (!multiAccountEnabled() || !memberPolicyStore.hasAnyApprovalPending()) return false;
    const pathname = requestPathname(input.url);
    if (isPendingApprovalAllowedRoute(input.method, pathname)) return false;
    if (input.verifiedUserId) return isPendingApprovalBlocked(input.verifiedUserId, deps.lookupRole);
    if (input.hasBearer || !isApiPath(pathname)) return false;
    const token = readSessionCookie(input.cookie);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
    let verified;
    try {
        verified = await deps.verifyToken(token);
    } catch {
        return false; // the route's own authentication still runs and refuses
    }
    return verified ? isPendingApprovalBlocked(verified.userId, deps.lookupRole) : false;
}
