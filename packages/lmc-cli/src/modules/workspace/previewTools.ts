import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { killProcessTreeAsync, killProcessTreeSync } from '@/utils/killProcessTree';

export interface PreviewViewport {
    width: number;
    height: number;
    preset: 'desktop' | 'mobile';
}

export interface PreviewElementBox {
    id: string;
    selector: string;
    tag: string;
    text: string;
    role?: string;
    rect: { x: number; y: number; width: number; height: number };
}

export interface PreviewConsoleEntry {
    level: 'log' | 'info' | 'warn' | 'error';
    text: string;
    timestamp: number;
}

export interface PreviewNetworkEntry {
    url: string;
    method?: string;
    status?: number;
    error?: string;
    timestamp: number;
}

export interface PreviewSnapshotResult {
    ok: boolean;
    id: string;
    title: string;
    url: string;
    mode: 'cdp' | 'http';
    viewport: PreviewViewport;
    capturedAt: number;
    pageTitle?: string;
    httpStatus?: number;
    contentType?: string;
    latencyMs?: number;
    screenshotDataUrl?: string;
    elements: PreviewElementBox[];
    consoleEntries: PreviewConsoleEntry[];
    networkErrors: PreviewNetworkEntry[];
    serverLogs: string[];
    htmlExcerpt?: string;
    error?: string;
}

export interface LivePreviewMeta {
    id: string;
    title: string;
    url: string;
    status: 'running' | 'stopped';
    viewport: PreviewViewport;
    startedAt: number;
    updatedAt: number;
    revision: number;
    hasManagedProcess: boolean;
    consoleErrorCount?: number;
    networkErrorCount?: number;
}

export interface PreviewElementFeedbackReceipt {
    previewId: string;
    url: string;
    comment: string;
    x: number;
    y: number;
    viewport: PreviewViewport;
    selector?: string;
    tag?: string;
    elementText?: string;
    rect?: { x: number; y: number; width: number; height: number };
    submittedAt: number;
}

interface ManagedPreview {
    id: string;
    title: string;
    url: string;
    cwd: string;
    command?: string;
    viewport: PreviewViewport;
    startedAt: number;
    updatedAt: number;
    revision: number;
    proc: ChildProcess | null;
    logs: string[];
    consoleErrorCount: number;
    networkErrorCount: number;
}

const MAX_LOG_LINES = 120;

export function resolveViewport(preset?: 'desktop' | 'mobile'): PreviewViewport {
    if (preset === 'mobile') return { width: 390, height: 844, preset: 'mobile' };
    return { width: 1280, height: 800, preset: 'desktop' };
}

function isBlockedPreviewHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return true;
    if (
        host === '169.254.169.254'
        || host === 'metadata.google.internal'
        || host === 'metadata.goog'
        || host === 'fd00:ec2::254'
        || host === '0.0.0.0'
        || host === '::'
    ) {
        return true;
    }
    const ipv4Mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
        ?? host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    let ipv4 = host;
    if (ipv4Mapped) {
        if (ipv4Mapped.length === 2) {
            ipv4 = ipv4Mapped[1];
        } else {
            const hi = parseInt(ipv4Mapped[1], 16);
            const lo = parseInt(ipv4Mapped[2], 16);
            ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        }
    }
    const v4 = ipv4.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
        const a = Number(v4[1]);
        const b = Number(v4[2]);
        if (a === 169 && b === 254) return true;
        if (a === 0) return true;
    }
    if (host.includes(':') && /^fe[89ab][0-9a-f]:/i.test(host)) {
        return true;
    }
    return false;
}

function confinePreviewCwd(defaultCwd: string, requestedCwd?: string): string | null {
    const baseCanonical = (() => {
        try { return realpathSync(defaultCwd); } catch { return resolve(defaultCwd); }
    })();
    if (!requestedCwd?.trim()) return baseCanonical;
    const candidate = resolve(baseCanonical, requestedCwd.trim());
    const candidateCanonical = (() => {
        try { return realpathSync(candidate); } catch { return candidate; }
    })();
    const normBase = process.platform === 'win32' ? baseCanonical.toLowerCase() : baseCanonical;
    const normCand = process.platform === 'win32' ? candidateCanonical.toLowerCase() : candidateCanonical;
    if (normCand !== normBase && !normCand.startsWith(normBase + sep)) {
        return null;
    }
    return candidateCanonical;
}

export function normalizePreviewUrl(input: { url?: string; port?: number }): { ok: true; url: string } | { ok: false; error: string } {
    let raw = input.url?.trim();
    if (!raw && typeof input.port === 'number' && Number.isInteger(input.port) && input.port >= 1 && input.port <= 65535) {
        raw = `http://127.0.0.1:${input.port}/`;
    }
    if (!raw) {
        return { ok: false, error: 'Provide either url (e.g. http://127.0.0.1:3000) or port.' };
    }
    let parsed: URL;
    try {
        parsed = new URL(raw);
    } catch {
        return { ok: false, error: `Invalid preview URL: "${raw}"` };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: `Unsupported preview URL protocol: ${parsed.protocol}` };
    }
    if (isBlockedPreviewHost(parsed.hostname)) {
        return { ok: false, error: 'Preview URL target is blocked for security reasons.' };
    }
    return { ok: true, url: parsed.toString() };
}

export function detectHeadlessBrowserBinary(): string | null {
    const envBin = process.env.LMC_PREVIEW_BROWSER?.trim();
    if (envBin && existsSync(envBin)) return envBin;

    const candidates: string[] = process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        ]
        : process.platform === 'win32'
            ? [
                'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
                'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
                'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
                'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
            ]
            : [
                '/usr/bin/google-chrome',
                '/usr/bin/google-chrome-stable',
                '/usr/bin/chromium',
                '/usr/bin/chromium-browser',
            ];

    for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const srv = createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

async function waitForHttpEndpoint(url: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(1500) });
            if (res.status > 0) return true;
        } catch {}
        await new Promise((r) => setTimeout(r, 250));
    }
    return false;
}

async function captureWithHeadlessCdp(
    browserBin: string,
    targetUrl: string,
    viewport: PreviewViewport,
    options: { includeScreenshot: boolean; includeElements: boolean },
): Promise<{
    pageTitle?: string;
    screenshotDataUrl?: string;
    elements: PreviewElementBox[];
    consoleEntries: PreviewConsoleEntry[];
    networkErrors: PreviewNetworkEntry[];
} | null> {
    const WS = (globalThis as any).WebSocket;
    if (typeof WS !== 'function') return null;

    const port = await getFreePort();
    const userDataDir = mkdtempSync(join(tmpdir(), 'lmc-preview-cdp-'));
    const proc = spawn(
        browserBin,
        [
            '--headless=new',
            '--disable-gpu',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-networking',
            '--disable-sync',
            '--hide-scrollbars',
            `--remote-debugging-port=${port}`,
            `--user-data-dir=${userDataDir}`,
            `--window-size=${viewport.width},${viewport.height}`,
            'about:blank',
        ],
        { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true },
    );

    const consoleEntries: PreviewConsoleEntry[] = [];
    const networkErrors: PreviewNetworkEntry[] = [];
    let ws: any = null;

    try {
        const ready = await waitForHttpEndpoint(`http://127.0.0.1:${port}/json/list`, 6000);
        if (!ready) return null;

        const listRes = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
        const targets = (await listRes.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
        const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) ?? targets[0];
        if (!pageTarget?.webSocketDebuggerUrl) return null;

        ws = new WS(pageTarget.webSocketDebuggerUrl);
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('CDP websocket timeout')), 4000);
            ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
            ws.addEventListener('error', (err: any) => { clearTimeout(timer); reject(err); });
        });

        let msgId = 1;
        const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
        const reqUrlMap = new Map<string, { url: string; method?: string }>();
        let loadResolve: (() => void) | null = null;

        ws.addEventListener('message', (ev: any) => {
            let msg: any;
            try {
                msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
            } catch {
                return;
            }
            if (typeof msg.id === 'number') {
                const entry = pending.get(msg.id);
                if (entry) {
                    pending.delete(msg.id);
                    if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
                    else entry.resolve(msg.result);
                }
                return;
            }
            if (msg.method === 'Page.loadEventFired' && loadResolve) {
                const r = loadResolve;
                loadResolve = null;
                r();
            } else if (msg.method === 'Runtime.consoleAPICalled') {
                const type = msg.params?.type;
                const level: PreviewConsoleEntry['level'] = type === 'error' ? 'error' : type === 'warning' ? 'warn' : type === 'info' ? 'info' : 'log';
                const parts = Array.isArray(msg.params?.args)
                    ? msg.params.args.map((a: any) => a?.value !== undefined ? String(a.value) : (a?.description || a?.type || '')).join(' ')
                    : '';
                if (parts && consoleEntries.length < 40) {
                    consoleEntries.push({ level, text: parts.slice(0, 400), timestamp: Date.now() });
                }
            } else if (msg.method === 'Runtime.exceptionThrown') {
                const text = msg.params?.exceptionDetails?.exception?.description
                    || msg.params?.exceptionDetails?.text
                    || 'Uncaught exception';
                if (consoleEntries.length < 40) {
                    consoleEntries.push({ level: 'error', text: String(text).slice(0, 400), timestamp: Date.now() });
                }
            } else if (msg.method === 'Network.requestWillBeSent') {
                if (msg.params?.requestId && msg.params?.request?.url) {
                    reqUrlMap.set(msg.params.requestId, {
                        url: msg.params.request.url,
                        method: msg.params.request.method,
                    });
                }
            } else if (msg.method === 'Network.responseReceived') {
                const status = msg.params?.response?.status;
                if (typeof status === 'number' && status >= 400 && networkErrors.length < 30) {
                    const info = reqUrlMap.get(msg.params?.requestId);
                    networkErrors.push({
                        url: msg.params?.response?.url || info?.url || '',
                        method: info?.method,
                        status,
                        timestamp: Date.now(),
                    });
                }
            } else if (msg.method === 'Network.loadingFailed') {
                if (networkErrors.length < 30) {
                    const info = reqUrlMap.get(msg.params?.requestId);
                    networkErrors.push({
                        url: info?.url || 'unknown',
                        method: info?.method,
                        error: msg.params?.errorText || 'Network failure',
                        timestamp: Date.now(),
                    });
                }
            }
        });

        const send = (method: string, params: Record<string, unknown> = {}) =>
            new Promise<any>((resolve, reject) => {
                const id = msgId++;
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error(`CDP ${method} timed out`));
                }, 8000);
                pending.set(id, {
                    resolve: (v) => { clearTimeout(timer); resolve(v); },
                    reject: (e) => { clearTimeout(timer); reject(e); },
                });
                ws.send(JSON.stringify({ id, method, params }));
            });

        await send('Page.enable');
        await send('Runtime.enable');
        await send('Network.enable');
        await send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: viewport.preset === 'mobile' ? 2 : 1,
            mobile: viewport.preset === 'mobile',
        });

        const loaded = new Promise<void>((resolve) => {
            loadResolve = resolve;
            setTimeout(resolve, 4500);
        });
        await send('Page.navigate', { url: targetUrl });
        await loaded;
        // Let client-side frameworks settle a beat
        await new Promise((r) => setTimeout(r, 450));

        const evalRes = await send('Runtime.evaluate', {
            returnByValue: true,
            expression: `(() => {
                const title = document.title || '';
                const collect = ${options.includeElements ? 'true' : 'false'};
                const items = [];
                if (collect) {
                    const nodes = Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="tab"],[data-testid],h1,h2,h3,nav,header,main,form,img,section'));
                    const seen = new Set();
                    for (const el of nodes) {
                        if (items.length >= 60) break;
                        const r = el.getBoundingClientRect();
                        if (r.width < 12 || r.height < 12 || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) continue;
                        const tag = el.tagName.toLowerCase();
                        let sel = tag;
                        if (el.id) sel = '#' + el.id;
                        else if (el.getAttribute('data-testid')) sel = '[data-testid="' + el.getAttribute('data-testid') + '"]';
                        else if (typeof el.className === 'string' && el.className.trim()) {
                            const cls = el.className.trim().split(/\\s+/).slice(0, 2).join('.');
                            if (cls) sel = tag + '.' + cls;
                        }
                        const key = sel + '@' + Math.round(r.left) + ',' + Math.round(r.top);
                        if (seen.has(key)) continue;
                        seen.add(key);
                        const txt = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('alt') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
                        items.push({
                            id: 'el-' + (items.length + 1),
                            selector: sel.slice(0, 120),
                            tag,
                            text: txt,
                            role: el.getAttribute('role') || undefined,
                            rect: {
                                x: Math.round(r.left),
                                y: Math.round(r.top),
                                width: Math.round(r.width),
                                height: Math.round(r.height),
                            },
                        });
                    }
                }
                return { title, elements: items };
            })()`,
        });

        let screenshotDataUrl: string | undefined;
        if (options.includeScreenshot) {
            const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 78 });
            if (typeof shot?.data === 'string' && shot.data.length > 0) {
                screenshotDataUrl = `data:image/jpeg;base64,${shot.data}`;
            }
        }

        const val = evalRes?.result?.value ?? {};
        return {
            pageTitle: typeof val.title === 'string' ? val.title : undefined,
            screenshotDataUrl,
            elements: Array.isArray(val.elements) ? val.elements : [],
            consoleEntries,
            networkErrors,
        };
    } catch {
        return null;
    } finally {
        try {
            if (ws && ws.readyState === 1) {
                ws.send(JSON.stringify({ id: 999_999, method: 'Browser.close' }));
                await new Promise((r) => setTimeout(r, 150));
            }
        } catch {}
        try { ws?.close?.(); } catch {}
        await killProcessTreeAsync(proc.pid, { detached: process.platform !== 'win32' }).catch(() => {});
        try { proc.kill('SIGKILL'); } catch {}
        try {
            rmSync(userDataDir, { recursive: true, force: true });
        } catch {
            await new Promise((r) => setTimeout(r, 250));
            try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
        }
    }
}

export class WorkspacePreviewManager {
    private previews = new Map<string, ManagedPreview>();

    constructor(
        private readonly defaultCwd: string,
        private readonly options: { disableCdp?: boolean } = {},
    ) {}

    async start(args: {
        id?: string;
        title?: string;
        url?: string;
        port?: number;
        command?: string;
        cwd?: string;
        viewport?: 'desktop' | 'mobile';
    }): Promise<{ ok: true; preview: LivePreviewMeta; reachable: boolean } | { ok: false; error: string }> {
        const normalized = normalizePreviewUrl({ url: args.url, port: args.port });
        if (!normalized.ok) return normalized;

        const id = (args.id?.trim().replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48)) || 'preview-main';
        const existing = this.previews.get(id);
        if (existing) {
            this.stop(id);
        }

        const viewport = resolveViewport(args.viewport);
        const targetCwd = confinePreviewCwd(this.defaultCwd, args.cwd);
        if (!targetCwd) {
            return { ok: false, error: 'Preview cwd must stay within the session workspace directory.' };
        }
        const logs: string[] = [];
        let proc: ChildProcess | null = null;

        if (args.command?.trim()) {
            const cmd = args.command.trim();
            proc = spawn(cmd, {
                cwd: targetCwd,
                shell: true,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: process.env,
            });
            const pushLog = (chunk: Buffer | string) => {
                const text = String(chunk);
                for (const line of text.split(/\r?\n/)) {
                    if (!line) continue;
                    logs.push(line.slice(0, 400));
                    if (logs.length > MAX_LOG_LINES) logs.shift();
                }
            };
            proc.stdout?.on('data', pushLog);
            proc.stderr?.on('data', pushLog);
            proc.on('exit', (code) => {
                logs.push(`[preview process exited with code ${code ?? 'null'}]`);
                if (logs.length > MAX_LOG_LINES) logs.shift();
            });
            await waitForHttpEndpoint(normalized.url, 6000);
        }

        const reachable = await waitForHttpEndpoint(normalized.url, 1800);
        const now = Date.now();
        const managed: ManagedPreview = {
            id,
            title: (args.title?.trim() || new URL(normalized.url).host || 'Live Preview').slice(0, 120),
            url: normalized.url,
            cwd: targetCwd,
            command: args.command?.trim() || undefined,
            viewport,
            startedAt: now,
            updatedAt: now,
            revision: (existing?.revision ?? 0) + 1,
            proc,
            logs,
            consoleErrorCount: 0,
            networkErrorCount: 0,
        };
        this.previews.set(id, managed);

        return { ok: true, preview: this.toMeta(managed), reachable };
    }

    stop(id?: string): { ok: true; stoppedIds: string[] } {
        const ids = id?.trim() ? [id.trim()] : Array.from(this.previews.keys());
        const stoppedIds: string[] = [];
        for (const key of ids) {
            const entry = this.previews.get(key);
            if (!entry) continue;
            if (entry.proc && !entry.proc.killed) {
                const pid = entry.proc.pid;
                try { entry.proc.kill('SIGTERM'); } catch {}
                setTimeout(() => {
                    killProcessTreeSync(pid);
                    try { if (entry.proc && !entry.proc.killed) entry.proc.kill('SIGKILL'); } catch {}
                }, 1500).unref?.();
            }
            this.previews.delete(key);
            stoppedIds.push(key);
        }
        return { ok: true, stoppedIds };
    }

    list(): LivePreviewMeta[] {
        return Array.from(this.previews.values()).map((p) => this.toMeta(p));
    }

    getActive(id?: string): LivePreviewMeta | null {
        if (id && this.previews.has(id)) return this.toMeta(this.previews.get(id)!);
        const first = this.previews.values().next().value as ManagedPreview | undefined;
        return first ? this.toMeta(first) : null;
    }

    async inspect(args: {
        id?: string;
        path?: string;
        viewport?: 'desktop' | 'mobile';
        includeScreenshot?: boolean;
        includeElements?: boolean;
        includeLogs?: boolean;
    } = {}): Promise<PreviewSnapshotResult> {
        const entry = (args.id ? this.previews.get(args.id) : this.previews.values().next().value) as ManagedPreview | undefined;
        if (!entry) {
            return {
                ok: false,
                id: args.id ?? 'preview-main',
                title: 'Live Preview',
                url: '',
                mode: 'http',
                viewport: resolveViewport(args.viewport),
                capturedAt: Date.now(),
                elements: [],
                consoleEntries: [],
                networkErrors: [],
                serverLogs: [],
                error: 'No active preview session. Call preview_start first.',
            };
        }

        const viewport = args.viewport ? resolveViewport(args.viewport) : entry.viewport;
        entry.viewport = viewport;
        let targetUrl = entry.url;
        if (args.path?.trim()) {
            try {
                const base = new URL(entry.url);
                const resolved = new URL(args.path.trim(), base);
                if (resolved.origin !== base.origin || !normalizePreviewUrl({ url: resolved.toString() }).ok) {
                    return {
                        ok: false,
                        id: entry.id,
                        title: entry.title,
                        url: entry.url,
                        mode: 'http',
                        viewport,
                        capturedAt: Date.now(),
                        elements: [],
                        consoleEntries: [],
                        networkErrors: [],
                        serverLogs: [],
                        error: 'Preview inspect path must remain on the same origin as the preview URL.',
                    };
                }
                targetUrl = resolved.toString();
            } catch {
                return {
                    ok: false,
                    id: entry.id,
                    title: entry.title,
                    url: entry.url,
                    mode: 'http',
                    viewport,
                    capturedAt: Date.now(),
                    elements: [],
                    consoleEntries: [],
                    networkErrors: [],
                    serverLogs: [],
                    error: 'Invalid preview inspect path.',
                };
            }
        }

        const started = Date.now();
        let httpStatus: number | undefined;
        let contentType: string | undefined;
        let htmlExcerpt: string | undefined;
        let pageTitle: string | undefined;
        let fetchError: string | undefined;

        try {
            let currentUrl = targetUrl;
            let res: Response | null = null;
            for (let hops = 0; hops < 4; hops += 1) {
                res = await fetch(currentUrl, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
                if (res.status >= 300 && res.status < 400) {
                    const loc = res.headers.get('location');
                    if (!loc) break;
                    const nextUrl = new URL(loc, currentUrl).toString();
                    if (!normalizePreviewUrl({ url: nextUrl }).ok) {
                        throw new Error('Redirect target blocked for security reasons.');
                    }
                    currentUrl = nextUrl;
                    continue;
                }
                break;
            }
            if (!res) throw new Error('No response from preview endpoint');
            targetUrl = currentUrl;
            httpStatus = res.status;
            contentType = res.headers.get('content-type') || undefined;
            const body = await res.text();
            const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
            if (titleMatch?.[1]) pageTitle = titleMatch[1].trim().slice(0, 140);
            htmlExcerpt = body.slice(0, 4000);
        } catch (error) {
            fetchError = error instanceof Error ? error.message : String(error);
        }
        const latencyMs = Date.now() - started;

        const browserBin = this.options.disableCdp ? null : detectHeadlessBrowserBinary();
        let cdpResult: Awaited<ReturnType<typeof captureWithHeadlessCdp>> = null;
        if (browserBin && !fetchError) {
            cdpResult = await captureWithHeadlessCdp(browserBin, targetUrl, viewport, {
                includeScreenshot: args.includeScreenshot !== false,
                includeElements: args.includeElements !== false,
            });
        }

        const consoleEntries = cdpResult?.consoleEntries ?? [];
        const networkErrors = cdpResult?.networkErrors ?? (httpStatus && httpStatus >= 400
            ? [{ url: targetUrl, status: httpStatus, timestamp: Date.now() }]
            : []);

        entry.consoleErrorCount = consoleEntries.filter((c) => c.level === 'error').length;
        entry.networkErrorCount = networkErrors.length;
        entry.updatedAt = Date.now();
        entry.revision += 1;

        return {
            ok: !fetchError,
            id: entry.id,
            title: entry.title,
            url: targetUrl,
            mode: cdpResult ? 'cdp' : 'http',
            viewport,
            capturedAt: entry.updatedAt,
            pageTitle: cdpResult?.pageTitle || pageTitle,
            httpStatus,
            contentType,
            latencyMs,
            ...(cdpResult?.screenshotDataUrl ? { screenshotDataUrl: cdpResult.screenshotDataUrl } : {}),
            elements: cdpResult?.elements ?? [],
            consoleEntries,
            networkErrors,
            serverLogs: args.includeLogs === false ? [] : entry.logs.slice(-60),
            ...(cdpResult ? {} : { htmlExcerpt }),
            ...(fetchError ? { error: fetchError } : {}),
        };
    }

    dispose(): void {
        this.stop();
    }

    private toMeta(p: ManagedPreview): LivePreviewMeta {
        return {
            id: p.id,
            title: p.title,
            url: p.url,
            status: 'running',
            viewport: p.viewport,
            startedAt: p.startedAt,
            updatedAt: p.updatedAt,
            revision: p.revision,
            hasManagedProcess: Boolean(p.proc),
            consoleErrorCount: p.consoleErrorCount,
            networkErrorCount: p.networkErrorCount,
        };
    }
}

export function createPreviewFeedbackReceipt(input: {
    previewId?: string;
    url?: string;
    comment?: string;
    x?: number;
    y?: number;
    viewport?: PreviewViewport;
    selector?: string;
    tag?: string;
    elementText?: string;
    rect?: { x: number; y: number; width: number; height: number };
}): PreviewElementFeedbackReceipt | null {
    const comment = typeof input.comment === 'string' ? input.comment.trim().slice(0, 2000) : '';
    if (!comment) return null;
    return {
        previewId: (input.previewId?.trim() || 'preview-main').slice(0, 48),
        url: (input.url?.trim() || '').slice(0, 500),
        comment,
        x: typeof input.x === 'number' && Number.isFinite(input.x) ? Math.round(input.x) : 0,
        y: typeof input.y === 'number' && Number.isFinite(input.y) ? Math.round(input.y) : 0,
        viewport: input.viewport ?? resolveViewport('desktop'),
        ...(input.selector ? { selector: input.selector.slice(0, 200) } : {}),
        ...(input.tag ? { tag: input.tag.slice(0, 40) } : {}),
        ...(input.elementText ? { elementText: input.elementText.slice(0, 160) } : {}),
        ...(input.rect ? { rect: input.rect } : {}),
        submittedAt: Date.now(),
    };
}
