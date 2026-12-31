import { describe, expect, it } from 'vitest';
import { extractErrorStatusCode, resolveErrorStatusCode } from './enableErrorHandlers';
import { AccessError } from '@/lmc/access/policy';

describe('resolveErrorStatusCode', () => {
    it('uses 500 for an unclassified error before Fastify updates the reply', () => {
        expect(resolveErrorStatusCode(200)).toBe(500);
    });

    it('preserves explicit error and reply status codes', () => {
        expect(resolveErrorStatusCode(200, 429)).toBe(429);
        expect(resolveErrorStatusCode(503)).toBe(503);
    });

    it('extracts 4xx status codes from AccessError and legacy status-only errors so onError never logs fake 500s', () => {
        const accessNotFound = new AccessError(404, 'not_found', 'session not found');
        expect(accessNotFound.statusCode).toBe(404);
        expect(extractErrorStatusCode(accessNotFound)).toBe(404);
        expect(resolveErrorStatusCode(200, extractErrorStatusCode(accessNotFound))).toBe(404);

        expect(extractErrorStatusCode({ status: 403 })).toBe(403);
        expect(extractErrorStatusCode({ statusCode: 401, status: 403 })).toBe(401);
        expect(extractErrorStatusCode({ status: 200 })).toBeUndefined();
    });
});
