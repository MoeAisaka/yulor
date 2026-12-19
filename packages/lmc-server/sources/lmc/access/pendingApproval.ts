import { multiAccountEnabled } from './features';
import { memberPolicyStore } from './memberPolicies';
import { readSessionCookie, readSessionCookies } from '../sessionCookies';

export { readSessionCookie, readSessionCookies };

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
    'GET /v1/lmc/auth/oidc/me',
    'GET /v1/account/profile',
    // Public routes that never depend on the caller's identity.
    'GET /v1/lmc/setup/status',
    'POST /v1/lmc/login',
    'POST /v1/lmc/dingtalk/login/start',
    'GET /v1/lmc/dingtalk/callback',
    'POST /v1/lmc/auth/oidc/login/start',
    'GET /v1/lmc/auth/oidc/callback',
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

const BEARER_AUTH_RE = /^Bearer[ \t]+(\S+)$/i;

/**
 * Single shared RFC 6750 Bearer parser used by both global authentication hooks
 * and route-local auth guards so scheme case or whitespace differences can never
 * bypass global runtimeScope / group-bot / pending-approval checks.
 */
export function parseBearerAuthorization(header: unknown): { isBearer: boolean; token: string | null } {
    if (typeof header !== 'string') return { isBearer: false, token: null };
    const trimmed = header.trim();
    if (!trimmed) return { isBearer: false, token: null };
    const match = BEARER_AUTH_RE.exec(trimmed);
    if (match) return { isBearer: true, token: match[1] };
    return { isBearer: false, token: null };
}

export function extractAuthorizationToken(header: unknown): string | null {
    if (typeof header !== 'string') return null;
    const trimmed = header.trim();
    if (!trimmed) return null;
    const parsed = parseBearerAuthorization(trimmed);
    if (parsed.isBearer) return parsed.token;
    // Preserve bare-token routes only when there is no scheme whitespace.
    return /\s/.test(trimmed) ? null : trimmed;
}

export type PendingGuardDeps = {
    verifyToken: (token: string) => Promise<{ userId: string } | null | undefined>;
    lookupRole: RoleLookup;
};

/**
 * Decides whether an HTTP request must be refused for a pending account.
 * `verifiedUserId` is the bearer identity when the caller already verified one; otherwise every
 * valid-format `lmc_session` cookie is checked for API paths while someone is pending at all.
 */
export async function shouldRefusePendingRequest(
    input: { method: string; url: string; verifiedUserId: string | null; hasBearer: boolean; cookie: unknown },
    deps: PendingGuardDeps,
): Promise<boolean> {
    if (!multiAccountEnabled() || !memberPolicyStore.hasAnyApprovalPending()) return false;
    const pathname = requestPathname(input.url);
    if (isPendingApprovalAllowedRoute(input.method, pathname)) return false;
    if (input.verifiedUserId) return isPendingApprovalBlocked(input.verifiedUserId, deps.lookupRole);
    // Even when a dummy/invalid Authorization header is supplied alongside a pending session cookie
    // (for example targeting cookie-authenticated `/v1/lmc/identity`), still check session cookies.
    if (!isApiPath(pathname)) return false;
    const tokens = readSessionCookies(input.cookie);
    if (tokens.length === 0) return false;
    for (const token of tokens) {
        let verified;
        try {
            verified = await deps.verifyToken(token);
        } catch {
            continue; // the route's own authentication still runs and refuses
        }
        if (verified && await isPendingApprovalBlocked(verified.userId, deps.lookupRole)) {
            return true;
        }
    }
    return false;
}
