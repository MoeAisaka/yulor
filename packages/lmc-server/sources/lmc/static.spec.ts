import { afterAll, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let app: any;
const createdDirs: string[] = [];
const prevDataDir = process.env.DATA_DIR;

afterAll(async () => {
    if (app) await app.close();
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    for (const dir of createdDirs) {
        try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
});

it('serves newly published assets and enforces /files/* public allowlist in an isolated temp DATA_DIR', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'lmc-static-data-'));
    const dir = mkdtempSync(join(tmpdir(), 'lmc-static-'));
    createdDirs.push(dataDir, dir);
    process.env.DATA_DIR = dataDir;

    const [{ startApi }, { putLocalFile }] = await Promise.all([
        import('@/app/api/api'),
        import('@/storage/files'),
    ]);

    writeFileSync(join(dir, 'index.html'), '<html><head></head><body>LMC</body></html>');
    mkdirSync(join(dir, '_expo'));
    const started = await startApi({ port: 0, host: '127.0.0.1', staticDir: dir, injectHtmlConfig: { disableAnalytics: true } });
    app = (started as any).app;
    expect(app).toBeDefined();
    writeFileSync(join(dir, '_expo', 'new.js'), 'window.lmc=true;');
    const found = await app.inject({ url: '/_expo/new.js' });
    expect(found.statusCode).toBe(200);
    expect(found.body).toBe('window.lmc=true;');
    expect(found.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect((await app.inject({ url: '/_expo/missing.js' })).statusCode).toBe(404);
    const html = await app.inject({ url: '/terminal/connect' });
    expect(html.statusCode).toBe(200);
    expect(html.body).toContain('__HAPPY_CONFIG__');
    expect(html.headers['cache-control']).toBe('no-cache');
    expect(html.headers['content-security-policy']).toContain("connect-src 'self'");
    const saved = await app.inject({ url: '/saved-files/11111111-1111-4111-8111-111111111111' });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toContain('__HAPPY_CONFIG__');
    // Local /files/* allowlist serves only avatars/ and public/, blocking assets/, sessions/, projects/, and unknown prefixes.
    await putLocalFile('avatars/u-test/a.png', Buffer.from('AVATAR_OK'));
    await putLocalFile('public/users/u-test/p.png', Buffer.from('PUBLIC_OK'));
    await putLocalFile('projects/p-test/avatar/secret.enc', Buffer.from('PROJECT_ENC'));
    await putLocalFile('other/private.txt', Buffer.from('OTHER_SECRET'));
    const avatarRes = await app.inject({ url: '/files/avatars/u-test/a.png' });
    expect(avatarRes.statusCode).toBe(200);
    expect(avatarRes.body).toBe('AVATAR_OK');
    expect(avatarRes.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    const publicRes = await app.inject({ url: '/files/public/users/u-test/p.png' });
    expect(publicRes.statusCode).toBe(200);
    expect(publicRes.body).toBe('PUBLIC_OK');
    expect((await app.inject({ url: '/files/assets/11111111-1111-4111-8111-111111111111/test.enc' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/files/sessions/s-1/attachments/a.enc' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/files/projects/p-test/avatar/secret.enc' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/files/other/private.txt' })).statusCode).toBe(404);
});
