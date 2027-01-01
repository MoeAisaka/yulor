import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import nacl from 'tweetnacl';
import { db } from '@/storage/db';
import { Prisma } from '@/generated/client';
import { accessTransaction } from './access/transaction';
import { rewrapFileKey, unwrapResourceKey, wrapResourceKey, resourcePublicKey } from './access/fileKeys';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const derive = (password: string, salt: string) => new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key));
});
function masterKey() {
    const value = process.env.LMC_MASTER_KEY;
    if (!value || !/^[a-f0-9]{64}$/i.test(value)) throw new Error('LMC_MASTER_KEY must contain 32 random bytes encoded as hex');
    return Buffer.from(value, 'hex');
}
function seal(secret: Buffer, accountId: string) {
    const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', masterKey(), nonce);
    cipher.setAAD(Buffer.from(accountId));
    return Buffer.concat([nonce, cipher.update(secret), cipher.final(), cipher.getAuthTag()]).toString('base64');
}
function open(value: string, accountId: string) {
    const raw = Buffer.from(value, 'base64'), decipher = createDecipheriv('aes-256-gcm', masterKey(), raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(accountId)); decipher.setAuthTag(raw.subarray(-16));
    return Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]).toString('base64url');
}
export const authRevocations = new EventEmitter();
authRevocations.setMaxListeners(0); // One bounded subscription per live socket; removed on disconnect.
export const PERMANENT_LOGIN_EXPIRES_AT = new Date('9999-12-31T23:59:59.000Z');

const DISALLOWED_USERNAME_CHARS_RE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const RESERVED_SPECIALIST_USERNAME_PREFIX = '__specialist__';
const isReservedSpecialistUsername = (raw: string | null | undefined): boolean =>
    typeof raw === 'string' && raw.startsWith(RESERVED_SPECIALIST_USERNAME_PREFIX);
const CONSECUTIVE_MARK_RE = /\p{M}{2,}/u;
const BAD_SEPARATOR_SEQ_RE = /(?:\.\.|  | \.|\. )/;
/**
 * Accepts multilingual Unicode usernames across scripts (CJK, Latin, Cyrillic,
 * Kana/Hangul, Arabic, etc.) plus digits, at most one combining mark per base
 * letter/digit, `.`, `_`, `-`, and single internal spaces (2..64 chars after NFC
 * + trim). Rejects control, format, and Default_Ignorable_Code_Point invisible
 * characters (Hangul fillers, CGJ, variation selectors, ZWSP, bidi marks),
 * leading/trailing punctuation or spaces, consecutive dots/spaces, and path
 * separators.
 */
export const LMC_MULTILINGUAL_USERNAME_RE = /^[\p{L}\p{N}]\p{M}?(?:(?:[\p{L}\p{N}]\p{M}?)|[._-]| (?=[\p{L}\p{N}])){0,62}[\p{L}\p{N}]\p{M}?$/u;

export function normalizeAndValidateUsername(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const normalized = raw.normalize('NFC').trim();
    if (normalized.length < 2 || normalized.length > 64) return null;
    if (isReservedSpecialistUsername(normalized)) return null;
    if (DISALLOWED_USERNAME_CHARS_RE.test(normalized)) return null;
    if (CONSECUTIVE_MARK_RE.test(normalized)) return null;
    if (BAD_SEPARATOR_SEQ_RE.test(normalized)) return null;
    if (!LMC_MULTILINGUAL_USERNAME_RE.test(normalized)) return null;
    return normalized;
}

/** Case- and compatibility-folded uniqueness key (NFKC + lowercase) blocking case/fullwidth spoofing. */
export function foldUsernameForUniqueness(raw: string): string {
    return raw.normalize('NFKC').trim().toLowerCase();
}

/** Expensive password work happens before the short permission transaction. */
export async function prepareLmcAccount(username: string, password: string, opts?: { role?: 'admin' | 'executive' | 'co_admin' | 'member' }) {
    if (
        typeof username !== 'string'
        || isReservedSpecialistUsername(username)
        || DISALLOWED_USERNAME_CHARS_RE.test(username)
        || !/^[\p{L}\p{N}_-]{3,64}$/u.test(username)
        || password.length < 12
        || password.length > 256
    ) throw new Error('Invalid username or password');
    const salt = randomBytes(16).toString('hex'), key = await derive(password, salt), secret = randomBytes(32);
    const publicKey = Buffer.from(nacl.sign.keyPair.fromSeed(secret).publicKey).toString('hex');
    return async (tx: Prisma.TransactionClient) => {
        const account = await tx.account.create({
            data: {
                username,
                publicKey,
                lmcPasswordHash: `${salt}:${key.toString('hex')}`,
                ...(opts?.role ? { role: opts.role } : {}),
            },
        });
        await tx.account.update({ where: { id: account.id }, data: { lmcSecret: seal(secret, account.id) } });
        secret.fill(0);
        return account.id;
    };
}
export const lmcAuth = {
    async init() { masterKey(); },
    /**
     * `extraScope` adds server-decided restrictions (for example `botMode`) to the session credential.
     * `sessionId` / `machineId` always win, so a caller can never widen or redirect the scope with it.
     */
    async createSessionToken(tx: Prisma.TransactionClient, accountId: string, sessionId: string, machineId: string, extraScope?: Record<string, unknown>) {
        const token = randomBytes(32).toString('base64url');
        const extras = { ...(extraScope ?? {}), sessionId, machineId } as Prisma.InputJsonObject;
        // Specialist service session tokens carry a bounded 24h TTL as defense-in-depth (in addition to explicit revocation on run end).
        const expiresAt = extraScope?.specialistService === true
            ? new Date(Date.now() + 24 * 60 * 60_000)
            : PERMANENT_LOGIN_EXPIRES_AT;
        await tx.lmcLogin.create({ data: { hash: hashToken(token), accountId, kind: 'session', extras, expiresAt } });
        return token;
    },
    async resourcePublicKey(tx: Prisma.TransactionClient, accountId: string) {
        const account = await tx.account.findUnique({ where: { id: accountId }, select: { lmcSecret: true } });
        if (!account?.lmcSecret) throw new Error('Account key unavailable');
        const secret = Buffer.from(open(account.lmcSecret, accountId), 'base64url');
        try { return Buffer.from(resourcePublicKey(secret)).toString('base64'); } finally { secret.fill(0); }
    },
    /** Internal resource adapter only, after checking ACL in the same transaction. */
    async withResourceKey<T>(tx: Prisma.TransactionClient, resource: { accountId: string; ownerKey: Uint8Array; keyMode: string }, work: (key: Uint8Array) => Promise<T> | T): Promise<T> {
        const owner = await tx.account.findUnique({ where: { id: resource.accountId }, select: { lmcSecret: true } });
        if (!owner?.lmcSecret) throw new Error('Account key unavailable');
        const secret = Buffer.from(open(owner.lmcSecret, resource.accountId), 'base64url');
        let key: Uint8Array | undefined;
        try { key = unwrapResourceKey(secret, resource.ownerKey, resource.keyMode); return await work(key); }
        finally { key?.fill(0); secret.fill(0); }
    },
    async wrapNewResourceKey(tx: Prisma.TransactionClient, accountId: string, key: Uint8Array) {
        const owner = await tx.account.findUnique({ where: { id: accountId }, select: { lmcSecret: true, enabled: true } });
        if (!owner?.lmcSecret || !owner.enabled) throw new Error('Account key unavailable');
        const secret = Buffer.from(open(owner.lmcSecret, accountId), 'base64url');
        try { return wrapResourceKey(secret, key); } finally { secret.fill(0); }
    },
    /** Internal only: caller has checked the resource ACL before rewrapping. */
    async rewrapResourceKey(tx: Pick<Prisma.TransactionClient, 'account'>, file: { accountId: string; ownerKey: Uint8Array; keyMode: string }, recipientId: string) {
        const owner = await tx.account.findUnique({ where: { id: file.accountId }, select: { lmcSecret: true } });
        const recipient = await tx.account.findUnique({ where: { id: recipientId }, select: { lmcSecret: true, enabled: true } });
        if (!owner?.lmcSecret || !recipient?.lmcSecret || !recipient.enabled) throw new Error('Account key unavailable');
        const ownerSecret = Buffer.from(open(owner.lmcSecret, file.accountId), 'base64url');
        const recipientSecret = Buffer.from(open(recipient.lmcSecret, recipientId), 'base64url');
        try { return rewrapFileKey(ownerSecret, recipientSecret, file.ownerKey, file.keyMode); }
        finally { ownerSecret.fill(0); recipientSecret.fill(0); }
    },
    async createServiceAccount(opts: { username: string; firstName: string; lastName?: string | null }): Promise<string> {
        if (!isReservedSpecialistUsername(opts.username) || !/^__specialist__sp_[a-z0-9]{8,24}$/.test(opts.username)) {
            throw new Error('Invalid specialist service account username');
        }
        const secret = randomBytes(32);
        const publicKey = Buffer.from(nacl.sign.keyPair.fromSeed(secret).publicKey).toString('hex');
        try {
            return await db.$transaction(async (tx) => {
                const account = await tx.account.create({
                    data: {
                        username: opts.username,
                        publicKey,
                        role: 'member',
                        enabled: true,
                        lmcPasswordHash: null,
                        firstName: opts.firstName.trim().slice(0, 64) || '数字专员',
                        ...(opts.lastName?.trim() ? { lastName: opts.lastName.trim().slice(0, 64) } : {}),
                    },
                });
                await tx.account.update({ where: { id: account.id }, data: { lmcSecret: seal(secret, account.id) } });
                return account.id;
            });
        } finally {
            secret.fill(0);
        }
    },
    async ensureServiceAccountSecret(accountId: string, secretBytes: Buffer): Promise<void> {
        const secret = Buffer.from(secretBytes);
        const publicKey = Buffer.from(nacl.sign.keyPair.fromSeed(secret).publicKey).toString('hex');
        try {
            await db.account.update({
                where: { id: accountId },
                data: {
                    publicKey,
                    lmcSecret: seal(secret, accountId),
                    lmcPasswordHash: null,
                },
            });
        } finally {
            secret.fill(0);
        }
    },
    async createAccount(username: string, password: string, opts?: { role?: 'admin' | 'executive' | 'co_admin' | 'member' }) {
        return db.$transaction(await prepareLmcAccount(username, password, opts));
    },
    /**
     * Atomically creates the very first workspace account as admin only when the
     * database has zero accounts. Serialized via LmcAccessLock so concurrent
     * first-run requests can never create more than one initial account.
     */
    async createFirstAccount(username: string, password: string): Promise<{ accountId: string; token: string; secret: string } | null> {
        const createInTx = await prepareLmcAccount(username, password, { role: 'admin' });
        return accessTransaction(async tx => {
            if (await tx.account.count() > 0) return null;
            const accountId = await createInTx(tx);
            const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { lmcSecret: true } });
            if (!account.lmcSecret) throw new Error('Account key unavailable');
            const token = randomBytes(32).toString('base64url');
            const expiresAt = new Date(Date.now() + 30 * 86400_000);
            await tx.lmcLogin.create({ data: { hash: hashToken(token), accountId, kind: 'web', expiresAt } });
            return { accountId, token, secret: open(account.lmcSecret, accountId) };
        });
    },
    async login(username: string, password: string) {
        const result = await this.loginWithGate(username, password);
        return result.ok ? { token: result.token, secret: result.secret } : null;
    },
    /**
     * Password login with an optional policy gate evaluated only after the password
     * verified, so the gate never reveals anything to callers without the password.
     */
    async loginWithGate(username: string, password: string, gate?: (account: { id: string; role: string }) => Promise<boolean>): Promise<{ ok: true; token: string; secret: string } | { ok: false; reason: 'invalid' | 'blocked' }> {
        if (typeof username !== 'string' || typeof password !== 'string' || password.length > 256) return { ok: false, reason: 'invalid' };
        const rawLookup = username.trim();
        if (!rawLookup || rawLookup.length > 64 || isReservedSpecialistUsername(rawLookup)) return { ok: false, reason: 'invalid' };
        let account = await db.account.findUnique({ where: { username: rawLookup } });
        if (!account) {
            const nfcLookup = rawLookup.normalize('NFC');
            if (nfcLookup !== rawLookup && nfcLookup.length <= 64 && !isReservedSpecialistUsername(nfcLookup)) {
                account = await db.account.findUnique({ where: { username: nfcLookup } });
            }
        }
        if (isReservedSpecialistUsername(account?.username)) return { ok: false, reason: 'invalid' };
        const [salt, digest] = (account?.lmcPasswordHash || '00000000000000000000000000000000:'+'00'.repeat(32)).split(':');
        const actual = await derive(password, salt), expected = Buffer.from(digest, 'hex');
        if (expected.length !== actual.length || !timingSafeEqual(actual, expected) || !account?.lmcSecret || !account.enabled) return { ok: false, reason: 'invalid' };
        if (gate && !(await gate({ id: account.id, role: account.role }))) return { ok: false, reason: 'blocked' };
        const token = await this.createToken(account.id, undefined, 'web');
        return { ok: true, token, secret: open(account.lmcSecret, account.id) };
    },
    async createToken(userId: string, extras?: Prisma.InputJsonValue, kind: 'web' | 'device' = 'device') {
        const token = randomBytes(32).toString('base64url');
        await accessTransaction(async tx => {
            const account = await tx.account.findUnique({ where: { id: userId }, select: { enabled: true, username: true } });
            if (!account?.enabled || isReservedSpecialistUsername(account.username)) throw new Error('Account is unavailable');
            const expiresAt = kind === 'web' ? new Date(Date.now() + 30 * 86400_000) : PERMANENT_LOGIN_EXPIRES_AT;
            await tx.lmcLogin.create({ data: { hash: hashToken(token), accountId: userId, kind, ...(extras === undefined ? {} : { extras }), expiresAt } });
        });
        return token;
    },
    async verifyToken(token: string): Promise<{ userId: string; extras?: any; kind: string } | null> {
        if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
        const login = await db.lmcLogin.findUnique({ where: { hash: hashToken(token) }, include: { account: { select: { enabled: true, username: true } } } });
        const notExpired = login ? (login.kind !== 'web' || login.expiresAt.getTime() > Date.now()) : false;
        if (!login || !login.account.enabled || !notExpired) return null;
        // Non-human specialist service accounts may ONLY authenticate via server-minted specialist session tokens.
        if (isReservedSpecialistUsername(login.account.username)) {
            const extrasObj = login.extras && typeof login.extras === 'object' && !Array.isArray(login.extras)
                ? login.extras as Record<string, unknown>
                : null;
            if (login.kind !== 'session' || extrasObj?.specialistService !== true) {
                return null;
            }
            if (login.expiresAt.getTime() <= Date.now()) {
                return null;
            }
        }
        return { userId: login.accountId, extras: login.extras, kind: login.kind };
    },
    /**
     * The key paired agents use to talk to each other, derived from the account
     * secret rather than being the secret itself: a stolen agent credential
     * then reaches this channel alone, not every session's contents.
     */
    async agentChannelKey(accountId: string, parentSessionId?: string): Promise<string | null> {
        const account = await db.account.findUnique({ where: { id: accountId } });
        if (!account?.lmcSecret) return null;
        const secret = Buffer.from(open(account.lmcSecret, account.id), 'base64url');
        return Buffer.from(hkdfSync('sha256', secret, Buffer.from(accountId), parentSessionId ? `lmc-specialist-mail:${parentSessionId}` : 'lmc-agent-mail', 32)).toString('base64');
    },
    async browserCredentials(token: string) {
        const verified = await this.verifyToken(token);
        if (!verified || verified.kind !== 'web') return null;
        const account = await db.account.findUnique({ where: { id: verified.userId } });
        if (isReservedSpecialistUsername(account?.username)) return null;
        return account?.lmcSecret ? { token, secret: open(account.lmcSecret, account.id) } : null;
    },
    async invalidateToken(token: string) {
        await db.lmcLogin.deleteMany({ where: { hash: hashToken(token) } });
        authRevocations.emit('token', token);
    },
    async invalidateUserTokens(userId: string) {
        await db.lmcLogin.deleteMany({ where: { accountId: userId } });
        authRevocations.emit('user', userId);
    },
    /** Revokes all specialist-service session tokens bound to `(accountId, sessionId)` and disconnects active sockets. */
    async revokeSpecialistSessionTokens(accountId: string, sessionId: string, runId?: string): Promise<number> {
        const rows = await db.lmcLogin.findMany({
            where: { accountId, kind: 'session' },
            select: { hash: true, extras: true },
        });
        const matched = rows.filter((row) => {
            const extras = row.extras && typeof row.extras === 'object' && !Array.isArray(row.extras)
                ? row.extras as Record<string, unknown>
                : null;
            return extras?.specialistService === true && extras?.sessionId === sessionId
                && (!runId || extras.specialistRunId === runId);
        });
        if (matched.length === 0) return 0;
        await db.lmcLogin.deleteMany({ where: { hash: { in: matched.map((r) => r.hash) } } });
        for (const row of matched) {
            authRevocations.emit('hash', row.hash);
        }
        return matched.length;
    },
    unwrapSecretBytes(lmcSecret: string | null | undefined, accountId: string): Buffer | null {
        if (!lmcSecret) return null;
        try {
            return Buffer.from(open(lmcSecret, accountId), 'base64url');
        } catch {
            return null;
        }
    },
};
