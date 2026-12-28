import { generateKeyPairSync, sign as cryptoSign, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPendingApprovalAllowedRoute } from '../pendingApproval';
import {
    isAllowedOidcUrl,
    oidcConfigView,
    openOidcIdToken,
    resetOidcConfigCacheForTest,
    resolveOidcRuntime,
    sealOidcIdToken,
    updateOidcConfig,
} from './config';
import { verifyOidcIdToken, type JwkEntry } from './jwks';
import { createOidcClient, pkceChallengeS256, type FetchLike } from './client';
import {
    OIDC_CALLBACK_PATH,
    createOidcService,
    pendingOidcUsernameCandidates,
    sanitizeOidcReturnPath,
    type OidcAccount,
    type OidcBinding,
    type OidcRepo,
    type OidcSessionExtras,
    type OidcStateRow,
} from './service';
import { OIDC_NONCE_COOKIE, registerOidcRoutes } from './routes';

const MASTER_KEY = 'a'.repeat(64);
const ORIGIN = 'https://yulor.example.test';
const ISSUER = 'https://sso.example.test/api/oidc/';
const CLIENT_ID = 'yulor-test-client';
const CLIENT_SECRET = 'super-secret-client-value-123456';

function signJwt(
    header: Record<string, unknown>,
    payload: Record<string, unknown>,
    privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
    alg: 'RS256' | 'ES256',
): string {
    const h = Buffer.from(JSON.stringify(header)).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const input = Buffer.from(`${h}.${p}`, 'ascii');
    const sig = alg === 'ES256'
        ? cryptoSign('sha256', input, { key: privateKey, dsaEncoding: 'ieee-p1363' })
        : cryptoSign('sha256', input, privateKey);
    return `${h}.${p}.${sig.toString('base64url')}`;
}

function makeRsaKey(kid: string) {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk: JwkEntry = {
        ...(pair.publicKey.export({ format: 'jwk' }) as JwkEntry),
        kid,
        use: 'sig',
        alg: 'RS256',
    };
    return { privateKey: pair.privateKey, jwk };
}

function makeEcKey(kid: string) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk: JwkEntry = {
        ...(pair.publicKey.export({ format: 'jwk' }) as JwkEntry),
        kid,
        use: 'sig',
        alg: 'ES256',
    };
    return { privateKey: pair.privateKey, jwk };
}

function createFakeRepo(accounts: OidcAccount[]) {
    const acctMap = new Map(accounts.map((a) => [a.id, { ...a }]));
    const bindings = new Map<string, OidcBinding>();
    const states = new Map<string, OidcStateRow & { consumedAt: Date | null }>();
    const logins = new Map<string, { accountId: string; extras: OidcSessionExtras }>();
    const validWebHashes = new Map<string, string>();
    const audits: Array<{ actorId: string; targetId: string; action: string; after?: Record<string, unknown> }> = [];
    let tokenSeq = 1;
    let acctSeq = 100;

    const repo: OidcRepo = {
        async getAccount(id) { return acctMap.get(id) ?? null; },
        async findBindingByAccount(accountId) { return bindings.get(accountId) ?? null; },
        async findBindingBySubject(issuer, subject) {
            for (const b of bindings.values()) if (b.issuer === issuer && b.subject === subject) return b;
            return null;
        },
        async listBindings() {
            return Array.from(bindings.values()).map((b) => ({ ...b, account: acctMap.get(b.accountId)! }));
        },
        async createBinding(row) {
            if (bindings.has(row.accountId)) return 'account_taken';
            for (const b of bindings.values()) {
                if (b.issuer === row.issuer && b.subject === row.subject) return 'identity_taken';
            }
            bindings.set(row.accountId, { ...row, createdAt: new Date(), lastLoginAt: null });
            return 'ok';
        },
        async touchLogin(accountId, meta) {
            const b = bindings.get(accountId);
            if (b) {
                b.lastLoginAt = meta.at;
                if (meta.preferredUsername !== null) b.preferredUsername = meta.preferredUsername;
                if (meta.displayName !== null) b.displayName = meta.displayName;
            }
        },
        async deleteBinding(accountId) { return bindings.delete(accountId); },
        async createState(row) { states.set(row.stateHash, { ...row, consumedAt: null }); },
        async consumeState(stateHash, nonceHash, now) {
            const row = states.get(stateHash);
            if (!row || row.consumedAt || row.nonceHash !== nonceHash || row.expiresAt <= now) return null;
            row.consumedAt = now;
            return row;
        },
        async purgeStates(before) {
            for (const [k, v] of states) if (v.expiresAt < before) states.delete(k);
        },
        async isWebLoginValid(loginHash, accountId) {
            return validWebHashes.get(loginHash) === accountId;
        },
        async issueWebLogin(accountId, extras) {
            const token = `tok_${String(tokenSeq++).padStart(39, '0')}`;
            logins.set(token, { accountId, extras });
            return token;
        },
        async audit(entry) { audits.push(entry); },
        async provisionPendingMember(input) {
            for (const b of bindings.values()) {
                if (b.issuer === input.issuer && b.subject === input.subject) return { kind: 'identity_taken' };
            }
            const id = `pending-${acctSeq++}`;
            acctMap.set(id, { id, role: 'member', enabled: true });
            bindings.set(id, {
                accountId: id,
                issuer: input.issuer,
                subject: input.subject,
                preferredUsername: input.preferredUsername,
                displayName: input.displayName,
                boundById: 'system',
                createdAt: new Date(input.requestedAt),
                lastLoginAt: null,
            });
            return { kind: 'created', accountId: id, username: input.usernames[0] };
        },
    };
    return { repo, acctMap, bindings, states, logins, validWebHashes, audits };
}

describe('OIDC SSO config, JWKS verification, client and routes', () => {
    let dir: string;
    const prevEnv: Record<string, string | undefined> = {};
    const envKeys = [
        'DATA_DIR',
        'LMC_MASTER_KEY',
        'LMC_MULTI_ACCOUNT_ENABLED',
        'LMC_OIDC_ENABLED',
        'LMC_OIDC_DISPLAY_NAME',
        'LMC_OIDC_ISSUER',
        'LMC_OIDC_CLIENT_ID',
        'LMC_OIDC_CLIENT_SECRET',
        'LMC_OIDC_SCOPES',
        'LMC_OIDC_USERINFO_ENDPOINT',
        'LMC_OIDC_POST_LOGOUT_REDIRECT_URI',
        'LMC_OIDC_ALLOW_PASSWORD_LOGIN',
        'LMC_OIDC_AUTO_PROVISION_PENDING',
        'LMC_OIDC_DINGTALK_USERID_CLAIM',
    ];

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'lmc-oidc-test-'));
        for (const k of envKeys) {
            prevEnv[k] = process.env[k];
            delete process.env[k];
        }
        process.env.DATA_DIR = dir;
        process.env.LMC_MASTER_KEY = MASTER_KEY;
        process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
        resetOidcConfigCacheForTest();
    });

    afterEach(() => {
        for (const k of envKeys) {
            if (prevEnv[k] === undefined) delete process.env[k];
            else process.env[k] = prevEnv[k];
        }
        resetOidcConfigCacheForTest();
        rmSync(dir, { recursive: true, force: true });
    });

    it('validates OIDC URLs, preserves trailing slashes, and seals secrets & id_tokens with per-account AAD', () => {
        expect(isAllowedOidcUrl('https://sso.example.test/api/oidc/')).toBe(true);
        expect(isAllowedOidcUrl('http://127.0.0.1:8080/oidc/')).toBe(true);
        expect(isAllowedOidcUrl('http://192.168.10.20:8080/oidc/')).toBe(true);
        expect(isAllowedOidcUrl('http://public.example.test/oidc/')).toBe(false);
        expect(isAllowedOidcUrl('http://169.254.169.254/latest/meta-data')).toBe(false);
        expect(isAllowedOidcUrl('https://user:pass@sso.example.test/oidc/')).toBe(false);
        expect(isAllowedOidcUrl('https://sso.example.test/oidc/#frag')).toBe(false);
        expect(isAllowedOidcUrl('javascript:alert(1)')).toBe(false);
        expect(isAllowedOidcUrl(`https://sso.example.test/${'a'.repeat(240)}`, 255)).toBe(false);

        const sealed = sealOidcIdToken('eyJ.payload.sig', 'acct-1');
        expect(openOidcIdToken(sealed, 'acct-1')).toBe('eyJ.payload.sig');
        expect(openOidcIdToken(sealed, 'acct-2')).toBeNull();
    });

    it('merges env presets and stored overrides without exposing clientSecret', () => {
        process.env.LMC_OIDC_ENABLED = 'true';
        process.env.LMC_OIDC_ISSUER = ISSUER;
        process.env.LMC_OIDC_CLIENT_ID = CLIENT_ID;
        process.env.LMC_OIDC_CLIENT_SECRET = CLIENT_SECRET;
        process.env.LMC_OIDC_DISPLAY_NAME = 'Workspace SSO';

        const view1 = oidcConfigView();
        expect(view1.active).toBe(true);
        expect(view1.displayName).toBe('Workspace SSO');
        expect(view1.issuer).toBe(ISSUER);
        expect(view1.clientSecret).toEqual({ configured: true, source: 'env', updatedAt: null });
        expect(JSON.stringify(view1)).not.toContain(CLIENT_SECRET);

        const updated = updateOidcConfig({ displayName: 'Team SSO', clientSecret: 'new-rotated-secret-value-999' }, 'admin-1');
        expect(updated.view.displayName).toBe('Team SSO');
        expect(updated.view.displayNameSource).toBe('stored');
        expect(updated.view.clientSecret.source).toBe('stored');
        expect(updated.changes.clientSecret).toBe('replaced');
        expect(resolveOidcRuntime().credentials?.clientSecret).toBe('new-rotated-secret-value-999');
    });

    it('verifies RS256 and ES256 ID tokens, enforces exact issuer/aud/exp/nonce, and supports key rotation', async () => {
        const key1 = makeRsaKey('k1');
        const key2 = makeRsaKey('k2');
        const ecKey = makeEcKey('ec1');
        const nowSec = 1_800_000_000;

        const validToken = signJwt(
            { alg: 'RS256', kid: 'k1', typ: 'JWT' },
            { iss: ISSUER, sub: 'u-123', aud: CLIENT_ID, exp: nowSec + 300, iat: nowSec },
            key1.privateKey,
            'RS256',
        );
        const verified = await verifyOidcIdToken({
            idToken: validToken,
            expectedIssuer: ISSUER,
            expectedAudience: CLIENT_ID,
            expectedNonce: 'ignored-when-idp-omits-nonce',
            nowSeconds: nowSec,
            getJwks: async () => [key1.jwk],
        });
        expect(verified.sub).toBe('u-123');
        expect(verified.iss).toBe(ISSUER);

        // Trailing slash mismatch must fail.
        await expect(verifyOidcIdToken({
            idToken: validToken,
            expectedIssuer: ISSUER.slice(0, -1),
            expectedAudience: CLIENT_ID,
            nowSeconds: nowSec,
            getJwks: async () => [key1.jwk],
        })).rejects.toThrow('issuer_mismatch');

        // Algorithm confusion (none / HS256) must fail.
        const noneToken = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: ISSUER, sub: 'u', aud: CLIENT_ID, exp: nowSec + 300 })).toString('base64url')}.sig`;
        await expect(verifyOidcIdToken({
            idToken: noneToken,
            expectedIssuer: ISSUER,
            expectedAudience: CLIENT_ID,
            nowSeconds: nowSec,
            getJwks: async () => [key1.jwk],
        })).rejects.toThrow('unsupported_alg');

        // Echoed wrong nonce must fail.
        const badNonceToken = signJwt(
            { alg: 'RS256', kid: 'k1' },
            { iss: ISSUER, sub: 'u-123', aud: CLIENT_ID, exp: nowSec + 300, nonce: 'wrong-nonce' },
            key1.privateKey,
            'RS256',
        );
        await expect(verifyOidcIdToken({
            idToken: badNonceToken,
            expectedIssuer: ISSUER,
            expectedAudience: CLIENT_ID,
            expectedNonce: 'expected-nonce',
            nowSeconds: nowSec,
            getJwks: async () => [key1.jwk],
        })).rejects.toThrow('nonce_mismatch');

        // Unsupported `crit` header and mismatched single-aud `azp` must fail.
        const critToken = signJwt(
            { alg: 'RS256', kid: 'k1', crit: ['exp'] },
            { iss: ISSUER, sub: 'u-123', aud: CLIENT_ID, exp: nowSec + 300 },
            key1.privateKey,
            'RS256',
        );
        await expect(verifyOidcIdToken({
            idToken: critToken,
            expectedIssuer: ISSUER,
            expectedAudience: CLIENT_ID,
            nowSeconds: nowSec,
            getJwks: async () => [key1.jwk],
        })).rejects.toThrow('unsupported_crit');

        const badAzpToken = signJwt(
            { alg: 'RS256', kid: 'k1' },
            { iss: ISSUER, sub: 'u-123', aud: CLIENT_ID, azp: 'other-client', exp: nowSec + 300 },
            key1.privateKey,
            'RS256',
        );
        await expect(verifyOidcIdToken({
            idToken: badAzpToken,
            expectedIssuer: ISSUER,
            expectedAudience: CLIENT_ID,
            nowSeconds: nowSec,
            getJwks: async () => [key1.jwk],
        })).rejects.toThrow('audience_mismatch');

        // Key rotation: unknown kid triggers forceRefresh=true and succeeds.
        let refreshes = 0;
        const rotatedToken = signJwt(
            { alg: 'RS256', kid: 'k2' },
            { iss: ISSUER, sub: 'u-rot', aud: [CLIENT_ID, 'other'], azp: CLIENT_ID, exp: nowSec + 300 },
            key2.privateKey,
            'RS256',
        );
        const verifiedRotated = await verifyOidcIdToken({
            idToken: rotatedToken,
            expectedIssuer: ISSUER,
            expectedAudience: CLIENT_ID,
            nowSeconds: nowSec,
            getJwks: async (force) => {
                if (force) {
                    refreshes += 1;
                    return [key1.jwk, key2.jwk];
                }
                return [key1.jwk];
            },
        });
        expect(verifiedRotated.sub).toBe('u-rot');
        expect(refreshes).toBe(1);

        // ES256 works natively.
        const ecToken = signJwt(
            { alg: 'ES256', kid: 'ec1' },
            { iss: ISSUER, sub: 'u-ec', aud: CLIENT_ID, exp: nowSec + 300 },
            ecKey.privateKey,
            'ES256',
        );
        const verifiedEc = await verifyOidcIdToken({
            idToken: ecToken,
            expectedIssuer: ISSUER,
            expectedAudience: CLIENT_ID,
            nowSeconds: nowSec,
            getJwks: async () => [ecKey.jwk],
        });
        expect(verifiedEc.sub).toBe('u-ec');
    });

    it('runs end-to-end PKCE login, envelope userinfo auto-link, replay defense, and OIDC logout URL building', async () => {
        const rsa = makeRsaKey('prod-1');
        const nowMs = 1_800_000_000_000;
        const nowSec = Math.floor(nowMs / 1000);
        let lastTokenBody = '';
        let issuedSub = 'sub-alice';
        let userinfoPayload: Record<string, unknown> = {
            code: 1,
            message: 'success',
            data: { sso_user_id: 'sub-alice', username: 'alice', real_name: 'Alice Demo', dingtalk_userid: 'dt-u-1' },
        };

        const fakeFetch: FetchLike = async (url, init) => {
            if (url === 'https://sso.example.test/api/oidc/.well-known/openid-configuration') {
                return {
                    ok: true,
                    status: 200,
                    text: async () => JSON.stringify({
                        issuer: ISSUER,
                        authorization_endpoint: 'https://sso.example.test/api/oidc/oauth2/auth',
                        token_endpoint: 'https://sso.example.test/api/oidc/oauth2/token',
                        jwks_uri: 'https://sso.example.test/api/oidc/.well-known/jwks.json',
                        userinfo_endpoint: 'https://sso.example.test/api/oidc/userinfo',
                        end_session_endpoint: 'https://sso.example.test/api/oidc/oauth2/sessions/logout',
                    }),
                };
            }
            if (url === 'https://sso.example.test/api/oidc/.well-known/jwks.json') {
                return { ok: true, status: 200, text: async () => JSON.stringify({ keys: [rsa.jwk] }) };
            }
            if (url === 'https://sso.example.test/api/oidc/oauth2/token') {
                lastTokenBody = init?.body ?? '';
                const idToken = signJwt(
                    { alg: 'RS256', kid: 'prod-1' },
                    { iss: ISSUER, sub: issuedSub, aud: CLIENT_ID, exp: nowSec + 600, iat: nowSec },
                    rsa.privateKey,
                    'RS256',
                );
                return { ok: true, status: 200, text: async () => JSON.stringify({ id_token: idToken, access_token: 'at-123' }) };
            }
            if (url === 'https://sso.example.test/api/users/me') {
                return { ok: true, status: 200, text: async () => JSON.stringify(userinfoPayload) };
            }
            return { ok: false, status: 404, text: async () => '{}' };
        };

        process.env.LMC_OIDC_ENABLED = 'true';
        process.env.LMC_OIDC_ISSUER = ISSUER;
        process.env.LMC_OIDC_CLIENT_ID = CLIENT_ID;
        process.env.LMC_OIDC_CLIENT_SECRET = CLIENT_SECRET;
        process.env.LMC_OIDC_USERINFO_ENDPOINT = 'https://sso.example.test/api/users/me';
        process.env.LMC_OIDC_POST_LOGOUT_REDIRECT_URI = 'https://sso.example.test/logout';
        process.env.LMC_OIDC_DINGTALK_USERID_CLAIM = 'dingtalk_userid';

        const fake = createFakeRepo([
            { id: 'admin-1', role: 'admin', enabled: true },
            { id: 'member-1', role: 'member', enabled: true },
        ]);
        const service = createOidcService({
            repo: fake.repo,
            runtime: resolveOidcRuntime,
            clientFor: (credentials) => createOidcClient({ credentials, fetch: fakeFetch, now: () => nowMs }),
            origin: ORIGIN,
            now: () => nowMs,
            matchExistingAccount: async ({ dingtalkUserId }) => (
                dingtalkUserId === 'dt-u-1' ? { kind: 'matched', accountId: 'member-1' } : { kind: 'none' }
            ),
        });

        const app = Fastify();
        registerOidcRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (tok) => (tok === 'admin-tok' ? { userId: 'admin-1', kind: 'web' } : null),
            service,
            multiAccountEnabled: () => true,
            config: { view: oidcConfigView, update: updateOidcConfig },
            audit: async (e) => fake.repo.audit(e),
            sessionCookie: (tok) => `lmc_session=${tok}; Path=/; HttpOnly`,
        });

        // 1. Start login
        const startRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/auth/oidc/login/start',
            headers: { origin: ORIGIN },
            payload: { returnPath: '/sessions' },
        });
        expect(startRes.statusCode).toBe(200);
        const { authorizeUrl } = startRes.json();
        const authUrl = new URL(authorizeUrl);
        expect(authUrl.searchParams.get('redirect_uri')).toBe(`${ORIGIN}${OIDC_CALLBACK_PATH}`);
        expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
        const state = authUrl.searchParams.get('state')!;
        const setCookie = String(startRes.headers['set-cookie']);
        const nonceMatch = new RegExp(`${OIDC_NONCE_COOKIE}=([^;]+)`).exec(setCookie);
        expect(nonceMatch).not.toBeNull();
        const nonce = nonceMatch![1];

        // 2. Callback auto-links member-1 via dingtalk_userid claim, verifies PKCE verifier, sets session cookie
        const cbRes = await app.inject({
            method: 'GET',
            url: `${OIDC_CALLBACK_PATH}?code=auth-code-1&state=${encodeURIComponent(state)}`,
            headers: { cookie: `${OIDC_NONCE_COOKIE}=${nonce}` },
        });
        expect(cbRes.statusCode).toBe(200);
        expect(cbRes.body).toContain('/sessions?oidc=signed_in');
        const tokenParams = new URLSearchParams(lastTokenBody);
        expect(pkceChallengeS256(tokenParams.get('code_verifier')!)).toBe(authUrl.searchParams.get('code_challenge'));
        expect(fake.bindings.get('member-1')?.subject).toBe('sub-alice');
        expect(fake.audits.some((a) => a.action === 'oidc.bind.auto_link' && a.targetId === 'member-1')).toBe(true);

        // 3. Replaying same state+nonce fails closed
        const replayRes = await app.inject({
            method: 'GET',
            url: `${OIDC_CALLBACK_PATH}?code=auth-code-1&state=${encodeURIComponent(state)}`,
            headers: { cookie: `${OIDC_NONCE_COOKIE}=${nonce}` },
        });
        expect(replayRes.body).toContain('oidc=state_invalid');

        // 4. OIDC session logout URL carries id_token_hint and post_logout_redirect_uri
        const issued = Array.from(fake.logins.values())[0];
        const logoutUrl = await service.buildSessionLogoutUrl(issued.accountId, issued.extras);
        expect(logoutUrl).not.toBeNull();
        const parsedLogout = new URL(logoutUrl!);
        expect(parsedLogout.origin + parsedLogout.pathname).toBe('https://sso.example.test/api/oidc/oauth2/sessions/logout');
        expect(parsedLogout.searchParams.get('id_token_hint')?.split('.').length).toBe(3);
        expect(parsedLogout.searchParams.get('post_logout_redirect_uri')).toBe('https://sso.example.test/logout');
        // Wrong accountId cannot unseal id_token
        expect(await service.buildSessionLogoutUrl('admin-1', issued.extras)).toBeNull();

        // 5. Unknown user with autoProvisionPending=false fails with not_bound
        issuedSub = 'sub-bob';
        userinfoPayload = { code: 1, data: { username: 'bob', real_name: 'Bob Demo' } };
        const start2 = await app.inject({ method: 'POST', url: '/v1/lmc/auth/oidc/login/start', headers: { origin: ORIGIN }, payload: {} });
        const state2 = new URL(start2.json().authorizeUrl).searchParams.get('state')!;
        const nonce2 = new RegExp(`${OIDC_NONCE_COOKIE}=([^;]+)`).exec(String(start2.headers['set-cookie']))![1];
        const cb2 = await app.inject({
            method: 'GET',
            url: `${OIDC_CALLBACK_PATH}?code=auth-code-2&state=${encodeURIComponent(state2)}`,
            headers: { cookie: `${OIDC_NONCE_COOKIE}=${nonce2}` },
        });
        expect(cb2.body).toContain('oidc=not_bound');

        // 6. Enable autoProvisionPending -> unknown user lands in pending_approval
        process.env.LMC_OIDC_AUTO_PROVISION_PENDING = 'true';
        const start3 = await app.inject({ method: 'POST', url: '/v1/lmc/auth/oidc/login/start', headers: { origin: ORIGIN }, payload: {} });
        const state3 = new URL(start3.json().authorizeUrl).searchParams.get('state')!;
        const nonce3 = new RegExp(`${OIDC_NONCE_COOKIE}=([^;]+)`).exec(String(start3.headers['set-cookie']))![1];
        const cb3 = await app.inject({
            method: 'GET',
            url: `${OIDC_CALLBACK_PATH}?code=auth-code-3&state=${encodeURIComponent(state3)}`,
            headers: { cookie: `${OIDC_NONCE_COOKIE}=${nonce3}` },
        });
        expect(cb3.body).toContain('oidc=pending_approval');

        // 7. Admin discovery test endpoint works
        const testRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/auth/oidc/config/test',
            headers: { authorization: 'Bearer admin-tok' },
        });
        expect(testRes.statusCode).toBe(200);
        expect(testRes.json()).toMatchObject({ ok: true, issuer: ISSUER, keyCount: 1 });

        // 8. Pending approval route allowlist covers OIDC public & me routes
        expect(isPendingApprovalAllowedRoute('GET', '/v1/lmc/auth/oidc/me')).toBe(true);
        expect(isPendingApprovalAllowedRoute('POST', '/v1/lmc/auth/oidc/login/start')).toBe(true);
        expect(isPendingApprovalAllowedRoute('GET', OIDC_CALLBACK_PATH)).toBe(true);

        // 9. Helper edge cases (including WHATWG dot-segment normalization open-redirect defenses)
        expect(sanitizeOidcReturnPath('//evil.com')).toBe('/');
        expect(sanitizeOidcReturnPath('/.//evil.com//evil2.com')).toBe('/');
        expect(sanitizeOidcReturnPath('/x/..//evil.com//evil2.com')).toBe('/');
        expect(sanitizeOidcReturnPath('/%2e//evil.com//evil2.com')).toBe('/');
        expect(sanitizeOidcReturnPath('/./v1/lmc/logout')).toBe('/');
        expect(sanitizeOidcReturnPath('/v1/lmc/login')).toBe('/');
        expect(sanitizeOidcReturnPath('/settings?oidc=old&tab=1')).toBe('/settings?tab=1');
        expect(pendingOidcUsernameCandidates('Alice.Smith', ISSUER, 'sub-1')[0]).toBe('sso_Alice_Smith');
        expect(createHash('sha256').update('x').digest('hex').length).toBe(64);
    });

    it('enforces self-bind/unbind policy, admin-only RBAC, offboarded fail-closed, and redirect blocking', async () => {
        const rsa = makeRsaKey('sec-1');
        const nowMs = 1_800_000_000_000;
        const nowSec = Math.floor(nowMs / 1000);
        let returnRedirect = false;
        let lastAuthHeader = '';

        const fakeFetch: FetchLike = async (url, init) => {
            if (returnRedirect) {
                return { ok: false, status: 302, text: async () => '' };
            }
            if (url === 'https://sso.example.test/api/oidc/.well-known/openid-configuration') {
                return {
                    ok: true,
                    status: 200,
                    text: async () => JSON.stringify({
                        issuer: ISSUER,
                        authorization_endpoint: 'https://sso.example.test/api/oidc/oauth2/auth',
                        token_endpoint: 'https://sso.example.test/api/oidc/oauth2/token',
                        jwks_uri: 'https://sso.example.test/api/oidc/.well-known/jwks.json',
                        userinfo_endpoint: 'https://sso.example.test/api/oidc/userinfo',
                    }),
                };
            }
            if (url === 'https://sso.example.test/api/oidc/.well-known/jwks.json') {
                return { ok: true, status: 200, text: async () => JSON.stringify({ keys: [rsa.jwk] }) };
            }
            if (url === 'https://sso.example.test/api/oidc/oauth2/token') {
                lastAuthHeader = init?.headers?.Authorization ?? '';
                const idToken = signJwt(
                    { alg: 'RS256', kid: 'sec-1' },
                    { iss: ISSUER, sub: 'sub-member-2', aud: CLIENT_ID, exp: nowSec + 600 },
                    rsa.privateKey,
                    'RS256',
                );
                return { ok: true, status: 200, text: async () => JSON.stringify({ id_token: idToken, access_token: 'at-2' }) };
            }
            if (url === 'https://sso.example.test/api/oidc/userinfo') {
                return { ok: true, status: 200, text: async () => JSON.stringify({ sub: 'sub-member-2', preferred_username: 'member2', name: 'Member Two', dt_uid: 'u-adm' }) };
            }
            return { ok: false, status: 404, text: async () => '{}' };
        };

        process.env.LMC_OIDC_ENABLED = 'true';
        process.env.LMC_OIDC_ISSUER = ISSUER;
        process.env.LMC_OIDC_CLIENT_ID = CLIENT_ID;
        process.env.LMC_OIDC_CLIENT_SECRET = CLIENT_SECRET;
        process.env.LMC_OIDC_ALLOW_PASSWORD_LOGIN = 'false';
        updateOidcConfig({ tokenAuthMethod: 'client_secret_basic' }, 'admin-1');

        const fake = createFakeRepo([
            { id: 'admin-1', role: 'admin', enabled: true },
            { id: 'member-2', role: 'member', enabled: true },
            { id: 'coadmin-3', role: 'co_admin', enabled: true },
        ]);
        const memberBearer = 'member2-web-token-12345678901234567890123';
        fake.validWebHashes.set(createHash('sha256').update(memberBearer).digest('hex'), 'member-2');
        let blocked = false;

        const service = createOidcService({
            repo: fake.repo,
            runtime: resolveOidcRuntime,
            clientFor: (credentials) => createOidcClient({ credentials, fetch: fakeFetch, now: () => nowMs }),
            origin: ORIGIN,
            now: () => nowMs,
            isAccountBlocked: async (id) => blocked && id === 'member-2',
        });

        const app = Fastify();
        registerOidcRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (tok) => {
                if (tok === 'admin-tok') return { userId: 'admin-1', kind: 'web' };
                if (tok === memberBearer) return { userId: 'member-2', kind: 'web' };
                return null;
            },
            service,
            multiAccountEnabled: () => true,
            config: { view: oidcConfigView, update: updateOidcConfig },
            audit: async (e) => fake.repo.audit(e),
            sessionCookie: (tok) => `lmc_session=${tok}; Path=/; HttpOnly`,
        });

        // Non-admin cannot read or edit config or list bindings.
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/auth/oidc/config', headers: { authorization: `Bearer ${memberBearer}` } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/auth/oidc/bindings', headers: { authorization: `Bearer ${memberBearer}` } })).statusCode).toBe(403);

        // Self-service bind succeeds using client_secret_basic.
        const bindStart = await app.inject({
            method: 'POST',
            url: '/v1/lmc/auth/oidc/bind/start',
            headers: { authorization: `Bearer ${memberBearer}` },
            payload: { returnPath: '/settings' },
        });
        expect(bindStart.statusCode).toBe(200);
        const state = new URL(bindStart.json().authorizeUrl).searchParams.get('state')!;
        const nonce = new RegExp(`${OIDC_NONCE_COOKIE}=([^;]+)`).exec(String(bindStart.headers['set-cookie']))![1];
        const bindCb = await app.inject({
            method: 'GET',
            url: `${OIDC_CALLBACK_PATH}?code=bind-code&state=${encodeURIComponent(state)}`,
            headers: { cookie: `${OIDC_NONCE_COOKIE}=${nonce}` },
        });
        expect(bindCb.body).toContain('/settings?oidc=bound');
        expect(lastAuthHeader.startsWith('Basic ')).toBe(true);

        // Member cannot unbind self when allowPasswordLogin=false; passwordLoginAllowed=false for member, true for admin.
        expect(await service.passwordLoginAllowed({ id: 'member-2', role: 'member' })).toBe(false);
        expect(await service.passwordLoginAllowed({ id: 'admin-1', role: 'admin' })).toBe(true);
        const unbindSelf = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/auth/oidc/me/binding',
            headers: { authorization: `Bearer ${memberBearer}` },
        });
        expect(unbindSelf.statusCode).toBe(403);

        // Offboarded/blocked member fails closed on login.
        blocked = true;
        const blockedStart = await app.inject({ method: 'POST', url: '/v1/lmc/auth/oidc/login/start', headers: { origin: ORIGIN }, payload: {} });
        const bState = new URL(blockedStart.json().authorizeUrl).searchParams.get('state')!;
        const bNonce = new RegExp(`${OIDC_NONCE_COOKIE}=([^;]+)`).exec(String(blockedStart.headers['set-cookie']))![1];
        const bCb = await app.inject({
            method: 'GET',
            url: `${OIDC_CALLBACK_PATH}?code=c-blocked&state=${encodeURIComponent(bState)}`,
            headers: { cookie: `${OIDC_NONCE_COOKIE}=${bNonce}` },
        });
        expect(bCb.body).toContain('oidc=account_unavailable');

        // Admin can list and unbind member.
        const listRes = await app.inject({ method: 'GET', url: '/v1/lmc/auth/oidc/bindings', headers: { authorization: 'Bearer admin-tok' } });
        expect(listRes.statusCode).toBe(200);
        expect(listRes.json().bindings).toHaveLength(1);
        const unbindAdmin = await app.inject({ method: 'DELETE', url: '/v1/lmc/auth/oidc/bindings/member-2', headers: { authorization: 'Bearer admin-tok' } });
        expect(unbindAdmin.statusCode).toBe(200);
        expect(fake.bindings.size).toBe(0);

        // Redirects on outbound server fetches are rejected fail-closed.
        returnRedirect = true;
        const testRedir = await app.inject({ method: 'POST', url: '/v1/lmc/auth/oidc/config/test', headers: { authorization: 'Bearer admin-tok' } });
        expect(testRedir.statusCode).toBe(502);

        // Admin accounts are never auto-linked from external directory claims.
        returnRedirect = false;
        process.env.LMC_OIDC_DINGTALK_USERID_CLAIM = 'dt_uid';
        let adminMatchCalled = false;
        const adminOnlyService = createOidcService({
            repo: fake.repo,
            runtime: resolveOidcRuntime,
            clientFor: (credentials) => createOidcClient({ credentials, fetch: fakeFetch, now: () => nowMs }),
            origin: ORIGIN,
            now: () => nowMs,
            matchExistingAccount: async ({ dingtalkUserId }) => {
                adminMatchCalled = dingtalkUserId === 'u-adm';
                return { kind: 'matched', accountId: 'admin-1' };
            },
        });
        const adminStarted = await adminOnlyService.startAuthorization({ purpose: 'login' }, '/');
        const adminState = new URL(adminStarted.authorizeUrl).searchParams.get('state')!;
        const adminCb = await adminOnlyService.handleCallback({ state: adminState, code: 'c-adm', error: undefined, nonce: adminStarted.nonce });
        expect(adminMatchCalled).toBe(true);
        expect(adminCb).toEqual({ kind: 'error', code: 'not_bound', returnPath: '/' });
        expect(fake.bindings.has('admin-1')).toBe(false);

        // Co-admin accounts are privileged too: an external claim match never auto-links them either.
        let coAdminMatchCalled = false;
        const coAdminService = createOidcService({
            repo: fake.repo,
            runtime: resolveOidcRuntime,
            clientFor: (credentials) => createOidcClient({ credentials, fetch: fakeFetch, now: () => nowMs }),
            origin: ORIGIN,
            now: () => nowMs,
            matchExistingAccount: async ({ dingtalkUserId }) => {
                coAdminMatchCalled = dingtalkUserId === 'u-adm';
                return { kind: 'matched', accountId: 'coadmin-3' };
            },
        });
        const coStarted = await coAdminService.startAuthorization({ purpose: 'login' }, '/');
        const coState = new URL(coStarted.authorizeUrl).searchParams.get('state')!;
        const coCb = await coAdminService.handleCallback({ state: coState, code: 'c-coadm', error: undefined, nonce: coStarted.nonce });
        expect(coAdminMatchCalled).toBe(true);
        expect(coCb).toEqual({ kind: 'error', code: 'not_bound', returnPath: '/' });
        expect(fake.bindings.has('coadmin-3')).toBe(false);
        expect(fake.audits.some((a) => a.action === 'oidc.bind.auto_link' && a.targetId === 'coadmin-3')).toBe(false);
    });

    it('blocks canonical IPv4/IPv6 cloud metadata addresses on URL validation and DNS-resolved OIDC fetches while preserving private/loopback IdPs and dual-stack fallback', async () => {
        expect(isAllowedOidcUrl('https://sso.example.test/oidc')).toBe(true);
        expect(isAllowedOidcUrl('http://192.168.10.20:8080/oidc')).toBe(true);
        expect(isAllowedOidcUrl('http://[0:0:0:0:0:0:0:1]:8080/oidc')).toBe(true);
        expect(isAllowedOidcUrl('https://100.100.100.200/latest/meta-data')).toBe(false);
        expect(isAllowedOidcUrl('https://[0:0:0:0:0:ffff:169.254.169.254]/latest')).toBe(false);
        expect(isAllowedOidcUrl('https://[::ffff:100.100.100.200]/latest')).toBe(false);
        expect(isAllowedOidcUrl('https://[fd00:0ec2:0000:0000:0000:0000:0000:0254]/latest')).toBe(false);
        expect(isAllowedOidcUrl('https://[64:ff9b::169.254.169.254]/latest')).toBe(false);
        expect(isAllowedOidcUrl('https://metadata.azure.internal/metadata')).toBe(false);

        let fetchCalled = 0;
        const credentials = {
            issuer: ISSUER,
            clientId: CLIENT_ID,
            clientSecret: CLIENT_SECRET,
            scopes: 'openid',
            tokenAuthMethod: 'client_secret_post' as const,
            authorizationEndpoint: null,
            tokenEndpoint: null,
            jwksUri: null,
            userinfoEndpoint: null,
            endSessionEndpoint: null,
            postLogoutRedirectUri: null,
            usernameClaim: 'preferred_username',
            displayNameClaim: 'name',
            dingtalkUserIdClaim: null,
            dingtalkUnionIdClaim: null,
        };
        const blockedClient = createOidcClient({
            credentials,
            fetch: async () => {
                fetchCalled += 1;
                return { ok: true, status: 200, text: async () => '{}' };
            },
            resolveHost: async () => [{ address: '0:0:0:0:0:ffff:169.254.169.254' }],
        });
        await expect(blockedClient.testDiscovery()).rejects.toMatchObject({ code: 'disallowed_url' });
        expect(fetchCalled).toBe(0);

        // Dual-stack fallback: ::1 connect fails -> falls back to 127.0.0.1 seamlessly
        const pinnedTargets: string[] = [];
        const pinnedClient = createOidcClient({
            credentials,
            fetch: async () => { throw new Error('should use pinnedRequest'); },
            resolveHost: async () => [{ address: '::1' }, { address: '127.0.0.1' }],
            pinnedRequest: async (req) => {
                pinnedTargets.push(`${req.pinnedAddress}:${req.pinnedFamily}:${req.url.pathname}`);
                if (req.pinnedFamily === 6) throw new Error('ECONNREFUSED');
                if (req.url.pathname.endsWith('/.well-known/openid-configuration')) {
                    return {
                        status: 200,
                        headers: {},
                        body: JSON.stringify({
                            issuer: ISSUER,
                            authorization_endpoint: `${ISSUER}auth`,
                            token_endpoint: `${ISSUER}token`,
                            jwks_uri: `${ISSUER}jwks`,
                        }),
                    };
                }
                return { status: 200, headers: {}, body: JSON.stringify({ keys: [] }) };
            },
        });
        const tested = await pinnedClient.testDiscovery();
        expect(tested.issuer).toBe(ISSUER);
        expect(pinnedTargets).toEqual([
            '::1:6:/api/oidc/.well-known/openid-configuration',
            '127.0.0.1:4:/api/oidc/.well-known/openid-configuration',
            '::1:6:/api/oidc/jwks',
            '127.0.0.1:4:/api/oidc/jwks',
        ]);

        // POST token exchange does NOT resend a one-time code after post-connect reset (ECONNRESET)
        let postAttempts = 0;
        const postClient = createOidcClient({
            credentials: {
                ...credentials,
                authorizationEndpoint: `${ISSUER}auth`,
                tokenEndpoint: `${ISSUER}token`,
                jwksUri: `${ISSUER}jwks`,
            },
            fetch: async () => { throw new Error('should use pinnedRequest'); },
            resolveHost: async () => [{ address: '::1' }, { address: '127.0.0.1' }],
            pinnedRequest: async (req) => {
                if (req.method === 'POST') {
                    postAttempts += 1;
                    throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
                }
                return { status: 200, headers: {}, body: JSON.stringify({ keys: [] }) };
            },
        });
        await expect(postClient.exchangeCode({
            code: 'one-time-code',
            redirectUri: `${ORIGIN}${OIDC_CALLBACK_PATH}`,
            codeVerifier: 'v'.repeat(43),
            expectedNonce: 'n-1',
        })).rejects.toMatchObject({ code: 'network_error' });
        expect(postAttempts).toBe(1);
    });
});
