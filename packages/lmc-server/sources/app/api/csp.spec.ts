import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { API_DEFAULT_CSP, buildResponseCsp } from './csp';
import { isAllowedGithubAvatarUrl } from '@/app/github/githubConnect';

describe('buildResponseCsp and Fastify CSP hook behavior', () => {
    const PUBLIC_ORIGIN = 'https://yulor.example.test';

    it('emits strict sandboxed CSP for /v1/*, /v2/*, and /v3/* API routes', () => {
        expect(buildResponseCsp('/v1/lmc/session', PUBLIC_ORIGIN)).toBe(API_DEFAULT_CSP);
        expect(buildResponseCsp('/v2/usage/summary?days=7', PUBLIC_ORIGIN)).toBe(API_DEFAULT_CSP);
        expect(buildResponseCsp('/v3/sessions?limit=20', PUBLIC_ORIGIN)).toBe(API_DEFAULT_CSP);
    });

    it('restricts GitHub OAuth avatar downloads strictly to HTTPS GitHub domains', () => {
        expect(isAllowedGithubAvatarUrl('https://avatars.githubusercontent.com/u/12345?v=4')).toBe('https://avatars.githubusercontent.com/u/12345?v=4');
        expect(isAllowedGithubAvatarUrl('https://github.com/octocat.png')).toBe('https://github.com/octocat.png');
        expect(isAllowedGithubAvatarUrl('http://avatars.githubusercontent.com/u/12345')).toBeNull();
        expect(isAllowedGithubAvatarUrl('https://169.254.169.254/latest/meta-data')).toBeNull();
        expect(isAllowedGithubAvatarUrl('https://evil.example.com/avatar.png')).toBeNull();
    });

    it('emits hardened web CSP preserving WASM, interactive srcdoc CDNs, Live Preview frames, and WSS', () => {
        const csp = buildResponseCsp('/', PUBLIC_ORIGIN);
        expect(csp).toContain("default-src 'self'");
        expect(csp).toContain("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com");
        expect(csp).not.toContain("'unsafe-eval'");
        expect(csp).not.toMatch(/script-src[^;]*\bblob:/);
        expect(csp).not.toMatch(/script-src[^;]*\bdata:/);
        expect(csp).toContain("img-src 'self' data: blob: https: http:");
        expect(csp).toContain("media-src 'self' data: blob: https:");
        expect(csp).toContain("worker-src 'self' blob:");
        expect(csp).toContain("frame-src 'self' blob: data: http://localhost:* http://127.0.0.1:* https:");
        expect(csp).toContain("connect-src 'self' blob: data: https: wss: wss://yulor.example.test");
        expect(csp).toContain("object-src 'none'");
        expect(csp).toContain("base-uri 'self'");
        expect(csp).toContain("frame-ancestors 'none'");

        const lanHttpCsp = buildResponseCsp('/', 'http://192.0.2.10:3005');
        expect(lanHttpCsp).toContain("connect-src 'self' blob: data: https: wss: http: ws: ws://192.0.2.10:3005");
    });

    it('applies split CSP onRequest while allowing route-specific CSP overrides to win', async () => {
        const app = Fastify();
        app.addHook('onRequest', async (request, reply) => {
            reply.header('Content-Security-Policy', buildResponseCsp(request.raw.url, PUBLIC_ORIGIN));
        });
        app.get('/', async (_req, reply) => reply.type('text/html').send('<html></html>'));
        app.get('/v1/lmc/session', async () => ({ ok: true }));
        app.get('/v1/lmc/auth/oidc/callback', async (_req, reply) =>
            reply
                .header('Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
                .type('text/html')
                .send('<html>callback</html>'),
        );
        app.get('/v1/lmc/feedback/attachments/demo.png', async (_req, reply) =>
            reply.header('Content-Security-Policy', 'sandbox').send('png'),
        );
        app.get('/files/legacy.txt', async (_req, reply) =>
            reply.header('Content-Security-Policy', "sandbox; default-src 'none'").send('ok'),
        );

        const webRes = await app.inject({ method: 'GET', url: '/' });
        expect(webRes.headers['content-security-policy']).toContain("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'");

        const apiRes = await app.inject({ method: 'GET', url: '/v1/lmc/session' });
        expect(apiRes.headers['content-security-policy']).toBe(API_DEFAULT_CSP);

        const oidcRes = await app.inject({ method: 'GET', url: '/v1/lmc/auth/oidc/callback' });
        expect(oidcRes.headers['content-security-policy']).toBe(
            "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        );

        const attRes = await app.inject({ method: 'GET', url: '/v1/lmc/feedback/attachments/demo.png' });
        expect(attRes.headers['content-security-policy']).toBe('sandbox');

        const filesRes = await app.inject({ method: 'GET', url: '/files/legacy.txt' });
        expect(filesRes.headers['content-security-policy']).toBe("sandbox; default-src 'none'");

        await app.close();
    });
});
