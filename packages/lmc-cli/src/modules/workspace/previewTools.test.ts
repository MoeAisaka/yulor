import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
    createPreviewFeedbackReceipt,
    normalizePreviewUrl,
    WorkspacePreviewManager,
} from './previewTools';

const activeServers: Server[] = [];
const activeManagers: WorkspacePreviewManager[] = [];

async function startFixtureServer(): Promise<{ url: string; port: number }> {
    const srv = createServer((req, res) => {
        if (req.url === '/broken') {
            res.writeHead(500, { 'Content-Type': 'text/plain' });
            res.end('Internal fail');
            return;
        }
        if (req.url === '/redirect-imds') {
            res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
            res.end();
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Preview Fixture</title></head><body><button id="save-btn">Save</button></body></html>');
    });
    activeServers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return { port, url: `http://127.0.0.1:${port}/` };
}

afterEach(async () => {
    while (activeManagers.length > 0) {
        activeManagers.pop()!.dispose();
    }
    while (activeServers.length > 0) {
        const srv = activeServers.pop()!;
        await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
});

describe('previewTools', () => {
    it('validates preview URLs and rejects unsafe schemes or metadata endpoints', () => {
        expect(normalizePreviewUrl({ port: 3000 })).toEqual({ ok: true, url: 'http://127.0.0.1:3000/' });
        expect(normalizePreviewUrl({ url: 'file:///etc/passwd' }).ok).toBe(false);
        expect(normalizePreviewUrl({ url: 'http://169.254.169.254/latest/meta-data' }).ok).toBe(false);
        expect(normalizePreviewUrl({ url: 'http://[fe80::1]/' }).ok).toBe(false);
        expect(normalizePreviewUrl({ url: 'http://[fd00:ec2::254]/latest/meta-data' }).ok).toBe(false);
        expect(normalizePreviewUrl({ url: 'http://[::ffff:169.254.169.254]/' }).ok).toBe(false);
        expect(normalizePreviewUrl({ url: 'http://0.0.0.0:3000/' }).ok).toBe(false);
        expect(normalizePreviewUrl({ url: 'http://metadata.google.internal/' }).ok).toBe(false);
        expect(normalizePreviewUrl({}).ok).toBe(false);
    });

    it('confines preview cwd inside workspace root and blocks SSRF via inspect path or redirects', async () => {
        const fixture = await startFixtureServer();
        const mgr = new WorkspacePreviewManager(process.cwd(), { disableCdp: true });
        activeManagers.push(mgr);

        const escapedStart = await mgr.start({ port: fixture.port, cwd: '../..' });
        expect(escapedStart.ok).toBe(false);

        const started = await mgr.start({ port: fixture.port, title: 'Sec Fixture' });
        expect(started.ok).toBe(true);
        if (!started.ok) return;

        // Cross-origin path injection must be rejected
        const ssrfPath = await mgr.inspect({
            id: started.preview.id,
            path: 'http://169.254.169.254/latest/meta-data/',
            includeScreenshot: false,
            includeElements: false,
        });
        expect(ssrfPath.ok).toBe(false);
        expect(ssrfPath.error).toContain('same origin');

        // Redirect to cloud metadata must be rejected
        const redirectSnap = await mgr.inspect({
            id: started.preview.id,
            path: '/redirect-imds',
            includeScreenshot: false,
            includeElements: false,
        });
        expect(redirectSnap.ok).toBe(false);
        expect(redirectSnap.error).toContain('blocked');
    });

    it('starts, inspects HTTP status/title/errors, builds feedback receipts, and stops cleanly', async () => {
        const fixture = await startFixtureServer();
        const mgr = new WorkspacePreviewManager(process.cwd(), { disableCdp: true });
        activeManagers.push(mgr);

        const started = await mgr.start({ port: fixture.port, title: 'Demo App', viewport: 'mobile' });
        expect(started.ok).toBe(true);
        if (!started.ok) return;
        expect(started.reachable).toBe(true);
        expect(started.preview.viewport.preset).toBe('mobile');

        const snap = await mgr.inspect({ includeScreenshot: false, includeElements: false });
        expect(snap.ok).toBe(true);
        expect(snap.httpStatus).toBe(200);
        expect(snap.pageTitle).toBe('Preview Fixture');
        expect(snap.htmlExcerpt).toContain('save-btn');

        const errSnap = await mgr.inspect({ path: '/broken', includeScreenshot: false });
        expect(errSnap.httpStatus).toBe(500);
        expect(errSnap.networkErrors).toHaveLength(1);
        expect(errSnap.networkErrors[0].status).toBe(500);

        const receipt = createPreviewFeedbackReceipt({
            previewId: started.preview.id,
            url: fixture.url,
            comment: 'Increase padding on Save button',
            x: 120,
            y: 44,
            selector: '#save-btn',
            tag: 'button',
            elementText: 'Save',
        });
        expect(receipt?.selector).toBe('#save-btn');
        expect(receipt?.comment).toContain('padding');

        const stopped = mgr.stop(started.preview.id);
        expect(stopped.stoppedIds).toEqual([started.preview.id]);
        expect(mgr.list()).toHaveLength(0);
    });
});
