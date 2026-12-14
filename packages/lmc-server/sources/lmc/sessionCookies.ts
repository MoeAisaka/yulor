import { timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_SESSION_COOKIE_CANDIDATES = 8;

/**
 * Extracts up to 8 unique valid-format `lmc_session` cookie values in header
 * order. Malformed values are skipped before the cap so junk cookies cannot
 * crowd out a valid session token.
 */
export function readSessionCookies(cookieHeader: unknown): string[] {
    if (typeof cookieHeader !== 'string' || !cookieHeader) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const part of cookieHeader.split(';')) {
        const trimmed = part.trim();
        if (!trimmed.startsWith('lmc_session=')) continue;
        const value = trimmed.slice('lmc_session='.length);
        if (!SESSION_COOKIE_TOKEN_RE.test(value) || seen.has(value)) continue;
        seen.add(value);
        out.push(value);
        if (out.length >= MAX_SESSION_COOKIE_CANDIDATES) break;
    }
    return out;
}

export function readSessionCookie(cookieHeader: unknown): string | null {
    return readSessionCookies(cookieHeader)[0] ?? null;
}

function secretsEqual(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Resolves browser session credentials when a browser sends multiple
 * `lmc_session` cookies (for example, a parent-domain cookie from a sibling
 * service alongside this host's own cookie, ordered oldest-first per RFC 6265).
 *
 * - Tokens unknown to this center are skipped.
 * - Multiple valid tokens for the same account (identical per-account secret)
 *   resolve to the last/newest valid candidate.
 * - Valid tokens belonging to different accounts fail closed (`null`).
 */
export async function resolveSessionCookieCredentials<T extends { token: string; secret: string }>(
    cookieHeader: unknown,
    lookup: (token: string) => Promise<T | null>,
): Promise<T | null> {
    const candidates = readSessionCookies(cookieHeader);
    let matched: T | null = null;
    for (const token of candidates) {
        const credentials = await lookup(token);
        if (!credentials) continue;
        if (matched && !secretsEqual(matched.secret, credentials.secret)) {
            return null;
        }
        matched = credentials;
    }
    return matched;
}
