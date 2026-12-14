import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authMock = vi.hoisted(() => ({
    browserCredentials: vi.fn(),
    invalidateToken: vi.fn(),
    verifyToken: vi.fn(),
}));

vi.mock('./auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./auth')>();
    return {
        ...actual,
        lmcAuth: {
            ...actual.lmcAuth,
            browserCredentials: authMock.browserCredentials,
            invalidateToken: authMock.invalidateToken,
            verifyToken: authMock.verifyToken,
        },
    };
});

import { lmcAuthRoutes } from './routes';
import {
    readSessionCookie,
    readSessionCookies,
    resolveSessionCookieCredentials,
} from './sessionCookies';

const makeToken = (tag: string) => `${tag}_`.padEnd(43, 'a');
const FOREIGN = makeToken('foreign');
const HOST_A1 = makeToken('hostA1');
const HOST_A2 = makeToken('hostA2');
const HOST_B = makeToken('hostB');

describe('readSessionCookies', () => {
    it('extracts unique valid 43-char lmc_session tokens in header order and skips malformed values before the cap', () => {
        expect(readSessionCookies(undefined)).toEqual([]);
        expect(readSessionCookies('')).toEqual([]);
        expect(readSessionCookies('theme=dark; lmc_session=short')).toEqual([]);

        const junk = Array.from({ length: 12 }, (_, i) => `lmc_session=bad_${i}`).join('; ');
        const header = `${junk}; theme=dark; lmc_session=${FOREIGN}; lmc_session=${HOST_A1}; lmc_session=${FOREIGN}`;
        expect(readSessionCookies(header)).toEqual([FOREIGN, HOST_A1]);
        expect(readSessionCookie(header)).toBe(FOREIGN);
    });

    it('caps valid distinct candidates at 8', () => {
        const tokens = Array.from({ length: 12 }, (_, i) => makeToken(`tok${i}`));
        const header = tokens.map((t) => `lmc_session=${t}`).join('; ');
        expect(readSessionCookies(header)).toEqual(tokens.slice(0, 8));
    });
});

describe('resolveSessionCookieCredentials', () => {
    const valid = new Map<string, { token: string; secret: string }>([
        [HOST_A1, { token: HOST_A1, secret: 'secret-account-A-0000000000000000000000000' }],
        [HOST_A2, { token: HOST_A2, secret: 'secret-account-A-0000000000000000000000000' }],
        [HOST_B, { token: HOST_B, secret: 'secret-account-B-0000000000000000000000000' }],
    ]);
    const lookup = vi.fn(async (token: string) => valid.get(token) ?? null);

    beforeEach(() => {
        lookup.mockClear();
    });

    it('resolves the host cookie when shadowed by an older foreign parent-domain cookie', async () => {
        const res = await resolveSessionCookieCredentials(
            `lmc_session=${FOREIGN}; lmc_session=${HOST_A1}`,
            lookup,
        );
        expect(res).toEqual(valid.get(HOST_A1));
        expect(lookup).toHaveBeenCalledTimes(2);
    });

    it('resolves the host cookie when it appears before a foreign cookie', async () => {
        const res = await resolveSessionCookieCredentials(
            `lmc_session=${HOST_A1}; lmc_session=${FOREIGN}`,
            lookup,
        );
        expect(res).toEqual(valid.get(HOST_A1));
    });

    it('returns the later valid cookie when both valid cookies belong to the same account', async () => {
        const res = await resolveSessionCookieCredentials(
            `lmc_session=${HOST_A1}; lmc_session=${HOST_A2}`,
            lookup,
        );
        expect(res).toEqual(valid.get(HOST_A2));
    });

    it('fails closed when two valid cookies belong to different accounts in the same center', async () => {
        const res = await resolveSessionCookieCredentials(
            `lmc_session=${HOST_A1}; lmc_session=${HOST_B}`,
            lookup,
        );
        expect(res).toBeNull();
    });

    it('deduplicates identical cookies so the same token is only verified once', async () => {
        const res = await resolveSessionCookieCredentials(
            `lmc_session=${HOST_A1}; lmc_session=${HOST_A1}`,
            lookup,
        );
        expect(res).toEqual(valid.get(HOST_A1));
        expect(lookup).toHaveBeenCalledTimes(1);
    });
});

describe('GET /v1/lmc/session and POST /v1/lmc/logout multi-cookie routes', () => {
    const ORIGIN = 'https://yulor.example';
    const prevOrigin = process.env.LMC_PUBLIC_ORIGIN;
    let app: ReturnType<typeof Fastify> | null = null;

    beforeEach(async () => {
        process.env.LMC_PUBLIC_ORIGIN = ORIGIN;
        authMock.browserCredentials.mockReset();
        authMock.invalidateToken.mockReset();
        authMock.verifyToken.mockReset();
        app = Fastify();
        lmcAuthRoutes(app);
        await app.ready();
    });

    afterEach(async () => {
        if (app) {
            await app.close();
            app = null;
        }
        if (prevOrigin === undefined) delete process.env.LMC_PUBLIC_ORIGIN;
        else process.env.LMC_PUBLIC_ORIGIN = prevOrigin;
    });

    it('restores browser credentials on GET /v1/lmc/session when preceded by a sibling-domain cookie', async () => {
        authMock.browserCredentials.mockImplementation(async (token: string) =>
            token === HOST_A1 ? { token: HOST_A1, secret: 'secret-A' } : null,
        );
        const res = await app!.inject({
            method: 'GET',
            url: '/v1/lmc/session',
            headers: { cookie: `lmc_session=${FOREIGN}; lmc_session=${HOST_A1}` },
        });
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.json()).toEqual({ token: HOST_A1, secret: 'secret-A' });
    });

    it('returns 401 on GET /v1/lmc/session when two distinct accounts have valid cookies', async () => {
        authMock.browserCredentials.mockImplementation(async (token: string) => {
            if (token === HOST_A1) return { token: HOST_A1, secret: 'secret-A' };
            if (token === HOST_B) return { token: HOST_B, secret: 'secret-B' };
            return null;
        });
        const res = await app!.inject({
            method: 'GET',
            url: '/v1/lmc/session',
            headers: { cookie: `lmc_session=${HOST_A1}; lmc_session=${HOST_B}` },
        });
        expect(res.statusCode).toBe(401);
    });

    it('invalidates every valid-format lmc_session cookie present on POST /v1/lmc/logout', async () => {
        authMock.invalidateToken.mockResolvedValue(undefined);
        const res = await app!.inject({
            method: 'POST',
            url: '/v1/lmc/logout',
            headers: {
                origin: ORIGIN,
                cookie: `lmc_session=malformed; lmc_session=${FOREIGN}; lmc_session=${HOST_A1}`,
            },
        });
        expect(res.statusCode).toBe(200);
        expect(authMock.invalidateToken).toHaveBeenCalledTimes(2);
        expect(authMock.invalidateToken).toHaveBeenNthCalledWith(1, FOREIGN);
        expect(authMock.invalidateToken).toHaveBeenNthCalledWith(2, HOST_A1);
        expect(String(res.headers['set-cookie'])).toContain('Max-Age=0');
    });
});
