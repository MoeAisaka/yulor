import { describe, expect, it, vi } from 'vitest';
import { formatLogArg, logger, redactLogSecrets } from './logger';

describe('logger secret & AxiosError formatting', () => {
    const makeFakeAxiosErr = () => Object.assign(new Error('Request failed with status code 403'), {
        isAxiosError: true,
        code: 'ERR_BAD_REQUEST',
        status: 403,
        config: {
            method: 'get',
            url: 'https://example.test/v1/kv/lmc%3Aroutines%3Av1?token=secret123',
            headers: {
                Authorization: 'Bearer super-secret-session-token-1234567890',
            },
        },
        request: {
            _header: 'GET /v1/kv HTTP/1.1\r\nAuthorization: Bearer super-secret-session-token-1234567890\r\n',
            hugeBlob: 'x'.repeat(50_000),
        },
        response: {
            status: 403,
            data: { error: 'Session credential cannot access this resource' },
        },
    });

    it('summarizes AxiosError compactly without dumping request internals or Bearer headers', () => {
        const formatted = redactLogSecrets(formatLogArg(makeFakeAxiosErr()));
        expect(formatted).toContain('AxiosError');
        expect(formatted).toContain('403');
        expect(formatted).toContain('https://example.test/v1/kv/lmc%3Aroutines%3Av1');
        expect(formatted).toContain('Session credential cannot access this resource');
        expect(formatted).not.toContain('super-secret-session-token-1234567890');
        expect(formatted).not.toContain('token=secret123');
        expect(formatted).not.toContain('hugeBlob');
        expect(formatted.length).toBeLessThan(600);
    });

    it('summarizes nested AxiosErrors in wrapper objects and arrays (e.g. logger.info / structured error wrappers)', () => {
        const wrapped = redactLogSecrets(formatLogArg({ tag: 'routine-tick', error: makeFakeAxiosErr() }));
        expect(wrapped).toContain('routine-tick');
        expect(wrapped).toContain('AxiosError');
        expect(wrapped).toContain('403');
        expect(wrapped).not.toContain('super-secret-session-token-1234567890');
        expect(wrapped).not.toContain('hugeBlob');
        expect(wrapped.length).toBeLessThan(700);

        const arrayed = redactLogSecrets(formatLogArg([makeFakeAxiosErr()]));
        expect(arrayed).toContain('AxiosError');
        expect(arrayed).not.toContain('super-secret-session-token-1234567890');
        expect(arrayed).not.toContain('hugeBlob');
    });

    it('sanitizes AxiosErrors and Bearer tokens before writing to console via logger.warn', () => {
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            logger.warn('Request failed Authorization: Bearer AbCdEfGh1234567890', { error: makeFakeAxiosErr() });
            expect(logSpy).toHaveBeenCalledTimes(1);
            const joined = logSpy.mock.calls[0]!.map((v) => String(v)).join(' ');
            expect(joined).toContain('Bearer [REDACTED]');
            expect(joined).toContain('AxiosError');
            expect(joined).not.toContain('super-secret-session-token-1234567890');
            expect(joined).not.toContain('AbCdEfGh1234567890');
            expect(joined).not.toContain('hugeBlob');
        } finally {
            logSpy.mockRestore();
        }
    });

    it('redacts Bearer tokens in plain log strings and generic objects', () => {
        const raw = 'Authorization: Bearer AbCdEfGh1234567890._-xyz failed';
        expect(redactLogSecrets(raw)).toBe('Authorization: Bearer [REDACTED] failed');
    });

    it('skips debugLargeJson serialization completely in production (no DEBUG) and formats HH:MM:SS.mmm timestamps', () => {
        const prevDebug = process.env.DEBUG;
        delete process.env.DEBUG;
        let getterCalled = false;
        const payload = {
            get huge() {
                getterCalled = true;
                return 'x'.repeat(10_000);
            },
        };
        try {
            logger.debugLargeJson('prod-skip-check', payload);
            expect(getterCalled).toBe(false);
            expect(logger.localTimezoneTimestamp()).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
        } finally {
            if (prevDebug !== undefined) process.env.DEBUG = prevDebug;
        }
    });
});
