import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import {
    ensureIsolatedBrowser,
    getIsolatedBrowserPaths,
    setIsolatedBrowserHandoffActive,
    touchIsolatedBrowser,
    type IsolatedBrowserInstance,
} from '@/daemon/sharedBrowserManager';
import {
    pushBrowserCookiesToServer,
    type BrowserCookieSyncAuth,
} from '@/daemon/browserCookieSync';

export interface ActiveBrowserHandoffMeta {
    id: string;
    status: 'active' | 'awaiting_handoff' | 'completed';
    url: string;
    title: string;
    reason?: string;
    viewport: { width: number; height: number };
    tabCount: number;
    updatedAt: number;
}

export interface BrowserTabSummary {
    id: string;
    title: string;
    url: string;
    active: boolean;
}

export interface BrowserHandoffReceipt {
    handoffId: string;
    url: string;
    title: string;
    note?: string;
    completedAt: number;
}

export type BrowserHandoffInputAction =
    | { type: 'click' | 'dblclick' | 'mousedown' | 'mouseup' | 'mousemove'; x: number; y: number; button?: 'left' | 'right' | 'middle'; buttons?: number; clickCount?: number }
    | { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
    | { type: 'text'; text: string }
    | { type: 'key'; key: string; code?: string; keyCode?: number; modifiers?: number }
    | { type: 'navigate'; url: string }
    | { type: 'back' | 'forward' | 'reload' }
    | { type: 'switchTab'; targetId: string }
    | { type: 'newTab'; url?: string }
    | { type: 'closeTab'; targetId: string };

interface CdpTarget {
    id: string;
    type: string;
    title: string;
    url: string;
    webSocketDebuggerUrl?: string;
}

const VIEWPORT_WIDTH = 1280;
const VIEWPORT_HEIGHT = 900;

export type CdpMouseButton = 'none' | 'left' | 'right' | 'middle';

export type CdpMouseEventPayload = {
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased';
    x: number;
    y: number;
    button: CdpMouseButton;
    buttons: number;
    clickCount?: number;
};

function mouseButtonMask(button: CdpMouseButton): number {
    if (button === 'right') return 2;
    if (button === 'middle') return 4;
    if (button === 'left') return 1;
    return 0;
}

/**
 * Convert a BrowserHandoff mouse action into CDP `Input.dispatchMouseEvent`
 * payloads with proper `buttons` bitmasks so Chromium drags native scrollbars,
 * sliders, custom JS scroll thumbs, and text selections reliably.
 */
export function buildCdpMouseEvents(
    action: Extract<BrowserHandoffInputAction, { type: 'click' | 'dblclick' | 'mousedown' | 'mouseup' | 'mousemove' }>,
    viewportWidth = VIEWPORT_WIDTH,
    viewportHeight = VIEWPORT_HEIGHT,
): CdpMouseEventPayload[] {
    const x = Math.max(0, Math.min(viewportWidth, Math.round(action.x)));
    const y = Math.max(0, Math.min(viewportHeight, Math.round(action.y)));
    const requestedButton: 'left' | 'right' | 'middle' = action.button ?? 'left';

    if (action.type === 'click' || action.type === 'dblclick') {
        const clickCount = action.type === 'dblclick' ? 2 : Math.max(1, Math.min(3, Math.round(action.clickCount ?? 1)));
        return [
            { type: 'mouseMoved', x, y, button: 'none', buttons: 0 },
            { type: 'mousePressed', x, y, button: requestedButton, buttons: mouseButtonMask(requestedButton), clickCount },
            { type: 'mouseReleased', x, y, button: requestedButton, buttons: 0, clickCount },
        ];
    }

    if (action.type === 'mousedown') {
        const clickCount = Math.max(1, Math.min(3, Math.round(action.clickCount ?? 1)));
        const buttons = typeof action.buttons === 'number' && Number.isFinite(action.buttons)
            ? Math.max(0, Math.round(action.buttons))
            : mouseButtonMask(requestedButton);
        return [
            { type: 'mouseMoved', x, y, button: 'none', buttons: 0 },
            { type: 'mousePressed', x, y, button: requestedButton, buttons, clickCount },
        ];
    }

    if (action.type === 'mouseup') {
        const clickCount = Math.max(1, Math.min(3, Math.round(action.clickCount ?? 1)));
        return [
            { type: 'mouseReleased', x, y, button: requestedButton, buttons: 0, clickCount },
        ];
    }

    const buttons = typeof action.buttons === 'number' && Number.isFinite(action.buttons)
        ? Math.max(0, Math.round(action.buttons))
        : (action.button ? mouseButtonMask(action.button) : 0);
    const button: CdpMouseButton = buttons > 0
        ? (action.button ?? ((buttons & 2) ? 'right' : (buttons & 4) ? 'middle' : 'left'))
        : 'none';
    return [{ type: 'mouseMoved', x, y, button, buttons }];
}

function httpRequestJson(
    url: string,
    method: 'GET' | 'PUT' = 'GET',
    timeoutMs = 5000,
): Promise<unknown> {
    return new Promise((resolveReq, rejectReq) => {
        const parsed = new URL(url);
        const req = http.request(
            {
                hostname: parsed.hostname,
                port: parsed.port,
                path: `${parsed.pathname}${parsed.search}`,
                method,
                timeout: timeoutMs,
                agent: false,
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on('data', (c: Buffer) => chunks.push(c));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    try {
                        resolveReq(text ? JSON.parse(text) : null);
                    } catch {
                        resolveReq(text);
                    }
                });
            },
        );
        req.on('timeout', () => req.destroy(new Error('CDP HTTP timeout')));
        req.on('error', rejectReq);
        req.end();
    });
}

export interface BrowserConsoleDiagnostic {
    level: 'error' | 'warning';
    text: string;
    source?: string;
    line?: number;
    timestamp: number;
}

export interface BrowserNetworkDiagnostic {
    method: string;
    url: string;
    status: number | null;
    statusText?: string;
    resourceType?: string;
    durationMs: number | null;
    failed: boolean;
    errorText?: string;
    timestamp: number;
}

export interface BrowserDiagnosticsReport {
    ok: boolean;
    pageUrl: string;
    pageTitle: string;
    passed: boolean;
    consoleErrorCount: number;
    consoleWarningCount: number;
    failedRequestCount: number;
    slowRequestCount: number;
    totalObservedRequests: number;
    slowThresholdMs: number;
    consoleErrors: BrowserConsoleDiagnostic[];
    consoleWarnings: BrowserConsoleDiagnostic[];
    failedRequests: BrowserNetworkDiagnostic[];
    slowRequests: BrowserNetworkDiagnostic[];
    passedRequests?: BrowserNetworkDiagnostic[];
    error?: string;
}

export interface InspectedBrowserElement {
    tagName: string;
    id?: string;
    classList: string[];
    selector: string;
    textSnippet?: string;
    testId?: string;
    ariaLabel?: string;
    role?: string;
    componentName?: string;
    outerHtmlSnippet: string;
    rect: { x: number; y: number; width: number; height: number };
    styles: {
        display?: string;
        position?: string;
        width?: string;
        height?: string;
        padding?: string;
        margin?: string;
        gap?: string;
        flexDirection?: string;
        alignItems?: string;
        justifyContent?: string;
        fontSize?: string;
        fontWeight?: string;
        fontFamily?: string;
        color?: string;
        backgroundColor?: string;
        borderRadius?: string;
        border?: string;
    };
}

export interface BrowserHandoffInspectResult {
    ok: boolean;
    element?: InspectedBrowserElement | null;
    url?: string;
    title?: string;
    viewport?: { width: number; height: number };
    error?: string;
}

/**
 * Builds a self-contained DOM inspection script executed via CDP `Runtime.evaluate`
 * for Browser Design Mode. Redacts password/OTP field values so credentials never
 * enter prompts or transcripts.
 */
export function buildElementInspectorExpression(rawX: number, rawY: number): string {
    const x = Math.max(0, Math.min(VIEWPORT_WIDTH, Math.round(Number.isFinite(rawX) ? rawX : 0)));
    const y = Math.max(0, Math.min(VIEWPORT_HEIGHT, Math.round(Number.isFinite(rawY) ? rawY : 0)));
    return `(() => {
        const px = ${x};
        const py = ${y};
        let el = document.elementFromPoint(px, py);
        if (!el) return null;
        let depth = 0;
        while (el && el.shadowRoot && typeof el.shadowRoot.elementFromPoint === 'function' && depth < 12) {
            const inner = el.shadowRoot.elementFromPoint(px, py);
            if (!inner || inner === el) break;
            el = inner;
            depth++;
        }
        const esc = (s) => {
            if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(s);
            return String(s).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
        };
        const isSensitiveInput = (node) => {
            const tag = String(node.tagName || '').toLowerCase();
            if (tag !== 'input' && tag !== 'textarea') return false;
            const type = String(node.getAttribute('type') || '').toLowerCase();
            const ac = String(node.getAttribute('autocomplete') || '').toLowerCase();
            const nameOrId = String(node.getAttribute('name') || '') + ' ' + String(node.id || '');
            return type === 'password'
                || ac.includes('password')
                || ac.includes('one-time-code')
                || /(passw|secret|token|otp|pin|cvv)/i.test(nameOrId);
        };
        const buildSelector = (node) => {
            if (node.id && !/\\s/.test(node.id)) {
                return '#' + esc(node.id);
            }
            const tid = node.getAttribute && (node.getAttribute('data-testid') || node.getAttribute('data-test-id'));
            if (tid) {
                return '[data-testid="' + String(tid).replace(/"/g, '\\\\"') + '"]';
            }
            const parts = [];
            let cur = node;
            for (let i = 0; i < 4 && cur && cur.nodeType === 1; i++) {
                const tag = String(cur.tagName || '').toLowerCase();
                if (!tag || tag === 'html' || tag === 'body') {
                    if (parts.length === 0 && tag) parts.unshift(tag);
                    break;
                }
                if (cur.id && !/\\s/.test(cur.id)) {
                    parts.unshift('#' + esc(cur.id));
                    break;
                }
                const classes = Array.from(cur.classList || []).filter((c) => c && c.length <= 40 && !/^[0-9]/.test(c)).slice(0, 2);
                let seg = tag + (classes.length ? '.' + classes.map(esc).join('.') : '');
                if (cur.parentElement) {
                    const sameTag = Array.from(cur.parentElement.children || []).filter((c) => c.tagName === cur.tagName);
                    if (sameTag.length > 1) {
                        const idx = sameTag.indexOf(cur) + 1;
                        if (idx > 0) seg += ':nth-of-type(' + idx + ')';
                    }
                }
                parts.unshift(seg);
                cur = cur.parentElement;
            }
            return parts.join(' > ') || String(node.tagName || 'div').toLowerCase();
        };
        const findReactComponent = (node) => {
            try {
                const key = Object.keys(node).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
                if (!key) return undefined;
                let fiber = node[key];
                for (let i = 0; i < 14 && fiber; i++) {
                    const t = fiber.type;
                    const name = typeof t === 'function'
                        ? (t.displayName || t.name)
                        : (t && typeof t === 'object' ? (t.displayName || t.render?.displayName || t.render?.name) : null);
                    if (name && typeof name === 'string' && !/^(_|Anonymous|Context|Provider|Consumer|Memo|ForwardRef)$/.test(name)) {
                        return name.slice(0, 80);
                    }
                    fiber = fiber.return;
                }
            } catch {}
            return undefined;
        };
        const sensitive = isSensitiveInput(el);
        const rectRaw = typeof el.getBoundingClientRect === 'function'
            ? el.getBoundingClientRect()
            : { left: px, top: py, width: 0, height: 0 };
        const cs = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
            ? window.getComputedStyle(el)
            : null;
        const pickStyle = (prop, skipRe) => {
            if (!cs) return undefined;
            const v = String(cs[prop] || '').trim();
            if (!v || (skipRe && skipRe.test(v))) return undefined;
            return v.slice(0, 120);
        };
        const styles = {};
        const styleSpecs = [
            ['display', null],
            ['position', /^static$/i],
            ['width', /^auto$/i],
            ['height', /^auto$/i],
            ['padding', /^0px$/i],
            ['margin', /^0px$/i],
            ['gap', /^(normal|0px)$/i],
            ['flexDirection', /^row$/i],
            ['alignItems', /^normal$/i],
            ['justifyContent', /^normal$/i],
            ['fontSize', null],
            ['fontWeight', /^(400|normal)$/i],
            ['fontFamily', null],
            ['color', null],
            ['backgroundColor', /^(rgba\\(0,\\s*0,\\s*0,\\s*0\\)|transparent)$/i],
            ['borderRadius', /^0px$/i],
            ['border', /^0px\\s+none/i],
        ];
        for (const [prop, skipRe] of styleSpecs) {
            const val = pickStyle(prop, skipRe);
            if (val) styles[prop] = val;
        }
        let rawHtml = '';
        try {
            const clone = el.cloneNode ? el.cloneNode(true) : null;
            if (clone && typeof clone.querySelectorAll === 'function') {
                clone.querySelectorAll('script,style').forEach((n) => n.remove());
                clone.querySelectorAll('input,textarea').forEach((n) => {
                    if (isSensitiveInput(n)) {
                        n.setAttribute('value', '[redacted]');
                        if ('textContent' in n) n.textContent = '';
                    }
                });
            }
            rawHtml = String((clone && clone.outerHTML) || el.outerHTML || '');
        } catch {
            rawHtml = String(el.outerHTML || '');
        }
        if (sensitive) {
            rawHtml = rawHtml.replace(/\\bvalue=(["']).*?\\1/gi, 'value="[redacted]"');
        }
        const outerHtmlSnippet = rawHtml.replace(/\\s+/g, ' ').trim().slice(0, 500);
        const textSnippet = sensitive
            ? '[redacted]'
            : String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140) || undefined;
        const testId = (el.getAttribute && (el.getAttribute('data-testid') || el.getAttribute('data-test-id'))) || undefined;
        const ariaLabel = (el.getAttribute && el.getAttribute('aria-label')) || undefined;
        const role = (el.getAttribute && el.getAttribute('role')) || undefined;
        const componentName = findReactComponent(el);
        return {
            tagName: String(el.tagName || 'div').toLowerCase(),
            ...(el.id ? { id: String(el.id).slice(0, 120) } : {}),
            classList: Array.from(el.classList || []).map(String).slice(0, 8),
            selector: buildSelector(el).slice(0, 240),
            ...(textSnippet ? { textSnippet } : {}),
            ...(testId ? { testId: String(testId).slice(0, 120) } : {}),
            ...(ariaLabel ? { ariaLabel: String(ariaLabel).slice(0, 120) } : {}),
            ...(role ? { role: String(role).slice(0, 60) } : {}),
            ...(componentName ? { componentName } : {}),
            outerHtmlSnippet,
            rect: {
                x: Math.max(0, Math.round(Number(rectRaw.left || 0))),
                y: Math.max(0, Math.round(Number(rectRaw.top || 0))),
                width: Math.max(0, Math.round(Number(rectRaw.width || 0))),
                height: Math.max(0, Math.round(Number(rectRaw.height || 0))),
            },
            styles,
        };
    })()`;
}

export function sanitizeDiagnosticUrl(raw: string | null | undefined): string {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return `${trimmed.slice(0, 5)}[omitted]`;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return `${parsed.origin}${parsed.pathname}`.slice(0, 300);
        }
        return `${parsed.protocol}${parsed.pathname}`.slice(0, 300);
    } catch {
        return trimmed
            .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]+@/i, '$1')
            .split(/[?#]/)[0]
            .slice(0, 300);
    }
}

class LightweightCdpClient {
    private ws: WebSocket | null = null;
    private wsUrl = '';
    private nextId = 1;
    private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
    private eventListener: ((method: string, params: Record<string, any>) => void) | null = null;
    private closeListener: (() => void) | null = null;

    setEventListener(listener: ((method: string, params: Record<string, any>) => void) | null): void {
        this.eventListener = listener;
    }

    setCloseListener(listener: (() => void) | null): void {
        this.closeListener = listener;
    }

    isOpen(): boolean {
        return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
    }

    currentUrl(): string {
        return this.wsUrl;
    }

    async connect(wsUrl: string): Promise<void> {
        if (this.ws && this.wsUrl === wsUrl && this.ws.readyState === WebSocket.OPEN) {
            return;
        }
        this.close();
        this.wsUrl = wsUrl;
        await new Promise<void>((resolveConn, rejectConn) => {
            const ws = new WebSocket(wsUrl);
            const timeout = setTimeout(() => {
                try { ws.close(); } catch {}
                rejectConn(new Error('CDP WebSocket connect timeout'));
            }, 6000);
            ws.addEventListener('open', () => {
                clearTimeout(timeout);
                this.ws = ws;
                resolveConn();
            });
            ws.addEventListener('error', () => {
                clearTimeout(timeout);
                rejectConn(new Error('CDP WebSocket error'));
            });
            ws.addEventListener('close', () => {
                if (this.ws !== ws) return;
                this.ws = null;
                this.wsUrl = '';
                for (const [, waiter] of this.pending) {
                    clearTimeout(waiter.timer);
                    waiter.reject(new Error('CDP WebSocket closed'));
                }
                this.pending.clear();
                this.closeListener?.();
            });
            ws.addEventListener('message', (event) => {
                try {
                    const msg = JSON.parse(String(event.data));
                    if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
                        const waiter = this.pending.get(msg.id)!;
                        this.pending.delete(msg.id);
                        clearTimeout(waiter.timer);
                        if (msg.error) {
                            waiter.reject(new Error(msg.error.message || 'CDP command failed'));
                        } else {
                            waiter.resolve(msg.result ?? {});
                        }
                    } else if (typeof msg.method === 'string' && this.eventListener) {
                        this.eventListener(msg.method, (msg.params && typeof msg.params === 'object') ? msg.params : {});
                    }
                } catch {
                    // Ignore malformed event frames.
                }
            });
        });
    }

    send(method: string, params?: Record<string, unknown>, timeoutMs = 10_000): Promise<any> {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error('CDP WebSocket not connected'));
        }
        const id = this.nextId++;
        return new Promise((resolveCmd, rejectCmd) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                rejectCmd(new Error(`CDP timeout: ${method}`));
            }, timeoutMs);
            this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd, timer });
            this.ws!.send(JSON.stringify({ id, method, ...(params ? { params } : {}) }));
        });
    }

    close(): void {
        if (this.ws) {
            try { this.ws.close(); } catch {}
            this.ws = null;
        }
        this.wsUrl = '';
        for (const [, waiter] of this.pending) {
            clearTimeout(waiter.timer);
            waiter.reject(new Error('CDP client closed'));
        }
        this.pending.clear();
    }
}

function normalizeHttpUrl(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed === 'about:blank') return 'about:blank';
    const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
        const parsed = new URL(candidate);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

const SPECIAL_KEY_MAP: Record<string, { windowsVirtualKeyCode: number; code: string; text?: string }> = {
    Enter: { windowsVirtualKeyCode: 13, code: 'Enter', text: '\r' },
    Backspace: { windowsVirtualKeyCode: 8, code: 'Backspace' },
    Tab: { windowsVirtualKeyCode: 9, code: 'Tab' },
    Escape: { windowsVirtualKeyCode: 27, code: 'Escape' },
    Delete: { windowsVirtualKeyCode: 46, code: 'Delete' },
    ArrowLeft: { windowsVirtualKeyCode: 37, code: 'ArrowLeft' },
    ArrowUp: { windowsVirtualKeyCode: 38, code: 'ArrowUp' },
    ArrowRight: { windowsVirtualKeyCode: 39, code: 'ArrowRight' },
    ArrowDown: { windowsVirtualKeyCode: 40, code: 'ArrowDown' },
    Home: { windowsVirtualKeyCode: 36, code: 'Home' },
    End: { windowsVirtualKeyCode: 35, code: 'End' },
    PageUp: { windowsVirtualKeyCode: 33, code: 'PageUp' },
    PageDown: { windowsVirtualKeyCode: 34, code: 'PageDown' },
    ' ': { windowsVirtualKeyCode: 32, code: 'Space', text: ' ' },
};

/**
 * Interactive Remote Browser Handoff controller bound to a single account's
 * isolated persistent Chrome instance. Streams viewport screenshots and forwards
 * mouse/keyboard input directly to CDP without ever logging credentials or
 * placing passwords into chat history or LLM context.
 */
export class WorkspaceBrowserHandoffManager {
    private cdp = new LightweightCdpClient();
    private instance: IsolatedBrowserInstance | null = null;
    private activeTargetId: string | null = null;
    private activeMeta: ActiveBrowserHandoffMeta | null = null;
    private waiters: Array<{ resolve: (receipt: BrowserHandoffReceipt) => void }> = [];
    private consoleEvents: BrowserConsoleDiagnostic[] = [];
    private networkRecords: BrowserNetworkDiagnostic[] = [];
    private inflightRequests = new Map<string, { method: string; url: string; resourceType?: string; startedAt: number }>();

    constructor(
        private readonly getAccountId: () => string,
        private readonly options: {
            lmcHomeDir?: string;
            onUpdate?: (meta: ActiveBrowserHandoffMeta | null) => void;
            getCookieSyncAuth?: () => BrowserCookieSyncAuth | null;
        } = {},
    ) {
        this.cdp.setEventListener((method, params) => this.handleCdpEvent(method, params));
        this.cdp.setCloseListener(() => { this.initializedWsUrl = ''; });
    }

    private pushConsoleDiagnostic(entry: BrowserConsoleDiagnostic): void {
        this.consoleEvents.push(entry);
        if (this.consoleEvents.length > 100) {
            this.consoleEvents.splice(0, this.consoleEvents.length - 100);
        }
    }

    private pushNetworkDiagnostic(entry: BrowserNetworkDiagnostic): void {
        this.networkRecords.push(entry);
        if (this.networkRecords.length > 150) {
            this.networkRecords.splice(0, this.networkRecords.length - 150);
        }
    }

    private handleCdpEvent(method: string, params: Record<string, any>): void {
        const now = Date.now();
        if (method === 'Runtime.consoleAPICalled') {
            const type = String(params.type ?? '');
            if (type !== 'error' && type !== 'warning') return;
            const args = Array.isArray(params.args) ? params.args : [];
            const text = args
                .map((a: any) => {
                    if (typeof a?.value === 'string') return a.value;
                    if (a?.value !== undefined) return String(a.value);
                    return typeof a?.description === 'string' ? a.description : '';
                })
                .filter(Boolean)
                .join(' ')
                .slice(0, 500);
            if (!text) return;
            const frame = params.stackTrace?.callFrames?.[0];
            this.pushConsoleDiagnostic({
                level: type === 'error' ? 'error' : 'warning',
                text,
                ...(typeof frame?.url === 'string' && frame.url ? { source: sanitizeDiagnosticUrl(frame.url) } : {}),
                ...(typeof frame?.lineNumber === 'number' ? { line: frame.lineNumber + 1 } : {}),
                timestamp: now,
            });
            return;
        }
        if (method === 'Runtime.exceptionThrown') {
            const details = params.exceptionDetails ?? {};
            const desc = String(details.exception?.description || details.text || 'Uncaught exception').slice(0, 500);
            this.pushConsoleDiagnostic({
                level: 'error',
                text: desc,
                ...(typeof details.url === 'string' && details.url ? { source: sanitizeDiagnosticUrl(details.url) } : {}),
                ...(typeof details.lineNumber === 'number' ? { line: details.lineNumber + 1 } : {}),
                timestamp: now,
            });
            return;
        }
        if (method === 'Log.entryAdded') {
            const entry = params.entry ?? {};
            const level = String(entry.level ?? '');
            if (level !== 'error' && level !== 'warning') return;
            const text = String(entry.text ?? '').slice(0, 500);
            if (!text) return;
            this.pushConsoleDiagnostic({
                level: level === 'error' ? 'error' : 'warning',
                text,
                ...(typeof entry.url === 'string' && entry.url ? { source: sanitizeDiagnosticUrl(entry.url) } : {}),
                ...(typeof entry.lineNumber === 'number' ? { line: entry.lineNumber } : {}),
                timestamp: now,
            });
            return;
        }
        if (method === 'Network.requestWillBeSent') {
            const reqId = typeof params.requestId === 'string' ? params.requestId : '';
            const reqUrl = sanitizeDiagnosticUrl(params.request?.url);
            if (!reqId || !reqUrl || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) return;
            if (this.inflightRequests.size > 200) {
                const oldest = this.inflightRequests.keys().next().value;
                if (oldest) this.inflightRequests.delete(oldest);
            }
            this.inflightRequests.set(reqId, {
                method: String(params.request?.method || 'GET').toUpperCase(),
                url: reqUrl,
                ...(typeof params.type === 'string' ? { resourceType: params.type } : {}),
                startedAt: now,
            });
            return;
        }
        if (method === 'Network.responseReceived') {
            const reqId = typeof params.requestId === 'string' ? params.requestId : '';
            const inflight = reqId ? this.inflightRequests.get(reqId) : undefined;
            if (reqId) this.inflightRequests.delete(reqId);
            const resp = params.response ?? {};
            const url = inflight?.url || sanitizeDiagnosticUrl(resp.url);
            if (!url || url.startsWith('data:') || url.startsWith('blob:')) return;
            const status = typeof resp.status === 'number' ? resp.status : null;
            this.pushNetworkDiagnostic({
                method: inflight?.method ?? 'GET',
                url,
                status,
                ...(typeof resp.statusText === 'string' && resp.statusText ? { statusText: resp.statusText.slice(0, 80) } : {}),
                ...(inflight?.resourceType ? { resourceType: inflight.resourceType } : {}),
                durationMs: inflight ? Math.max(0, now - inflight.startedAt) : null,
                failed: status !== null && status >= 400,
                timestamp: now,
            });
            return;
        }
        if (method === 'Network.loadingFailed') {
            const reqId = typeof params.requestId === 'string' ? params.requestId : '';
            const inflight = reqId ? this.inflightRequests.get(reqId) : undefined;
            if (reqId) this.inflightRequests.delete(reqId);
            if (!inflight || params.canceled === true) return;
            this.pushNetworkDiagnostic({
                method: inflight.method,
                url: inflight.url,
                status: null,
                ...(inflight.resourceType ? { resourceType: inflight.resourceType } : {}),
                durationMs: Math.max(0, now - inflight.startedAt),
                failed: true,
                errorText: String(params.errorText || 'Network loading failed').slice(0, 200),
                timestamp: now,
            });
        }
    }

    getMeta(): ActiveBrowserHandoffMeta | null {
        return this.activeMeta ? { ...this.activeMeta } : null;
    }

    private emitMeta(next: ActiveBrowserHandoffMeta | null): void {
        this.activeMeta = next;
        this.options.onUpdate?.(next ? { ...next } : null);
    }

    private handoffLockedAccountId: string | null = null;
    private initializedWsUrl = '';
    private cachedTargets: CdpTarget[] = [];
    private cachedTargetsAt = 0;
    private instanceCheckedAt = 0;
    private inputQueue: Promise<void> = Promise.resolve();

    private static readonly INSTANCE_CACHE_TTL_MS = 10_000;
    private static readonly TARGETS_CACHE_TTL_MS = 1_500;

    private resetConnectionCache(): void {
        this.initializedWsUrl = '';
        this.cachedTargets = [];
        this.cachedTargetsAt = 0;
        this.instanceCheckedAt = 0;
    }

    private async syncCookiesNow(): Promise<void> {
        const auth = this.options.getCookieSyncAuth?.();
        if (!auth) return;
        const accountId = this.getAccountId();
        const inst = this.instance;
        if (!inst || inst.accountId !== accountId || !inst.wsEndpoint) return;
        const { statePath } = getIsolatedBrowserPaths(accountId, this.options.lmcHomeDir);
        await pushBrowserCookiesToServer({
            accountId,
            wsEndpoint: inst.wsEndpoint,
            statePath,
            auth,
        }).catch(() => {});
    }

    private setHandoffLock(active: boolean): void {
        const leaseOpts = { lmcHomeDir: this.options.lmcHomeDir };
        if (active) {
            const accountId = this.getAccountId();
            if (this.handoffLockedAccountId && this.handoffLockedAccountId !== accountId) {
                setIsolatedBrowserHandoffActive(this.handoffLockedAccountId, false, leaseOpts);
            }
            this.handoffLockedAccountId = accountId;
            setIsolatedBrowserHandoffActive(accountId, true, leaseOpts);
        } else if (this.handoffLockedAccountId) {
            setIsolatedBrowserHandoffActive(this.handoffLockedAccountId, false, leaseOpts);
            this.handoffLockedAccountId = null;
            void this.syncCookiesNow();
        }
    }

    private async ensureInstance(force = false): Promise<IsolatedBrowserInstance> {
        const accountId = this.getAccountId();
        const now = Date.now();
        if (
            !force
            && this.instance
            && this.instance.accountId === accountId
            && this.cdp.isOpen()
            && (now - this.instanceCheckedAt) < WorkspaceBrowserHandoffManager.INSTANCE_CACHE_TTL_MS
        ) {
            touchIsolatedBrowser(accountId, {
                lmcHomeDir: this.options.lmcHomeDir,
                renewHandoff: this.handoffLockedAccountId === accountId,
            });
            return this.instance;
        }
        this.instance = await ensureIsolatedBrowser(accountId, {
            lmcHomeDir: this.options.lmcHomeDir,
            cookieSyncAuth: this.options.getCookieSyncAuth?.() ?? undefined,
        });
        this.instanceCheckedAt = now;
        touchIsolatedBrowser(accountId, {
            lmcHomeDir: this.options.lmcHomeDir,
            renewHandoff: this.handoffLockedAccountId === accountId,
        });
        return this.instance;
    }

    private async listPageTargets(browserUrl: string): Promise<CdpTarget[]> {
        const raw = await httpRequestJson(`${browserUrl}/json/list`, 'GET', 4000);
        if (!Array.isArray(raw)) return [];
        const targets = raw.filter(
            (t): t is CdpTarget => Boolean(t && typeof t === 'object' && (t as CdpTarget).type === 'page' && typeof (t as CdpTarget).id === 'string'),
        );
        this.cachedTargets = targets;
        this.cachedTargetsAt = Date.now();
        return targets;
    }

    private async attachTarget(
        preferredId?: string,
        opts: { refreshTargets?: boolean; forceInstance?: boolean } = {},
    ): Promise<{ target: CdpTarget; targets: CdpTarget[] }> {
        // Fast path: CDP WebSocket is already open and initialized for the active target.
        // Skips redundant /json/version, /json/list, and Emulation.setDeviceMetricsOverride
        // (which otherwise triggers a full Chrome re-layout & repaint on every single frame).
        const accountId = this.getAccountId();
        if (
            !preferredId
            && !opts.refreshTargets
            && !opts.forceInstance
            && this.cdp.isOpen()
            && this.initializedWsUrl
            && this.initializedWsUrl === this.cdp.currentUrl()
            && this.activeTargetId
            && this.instance
            && this.instance.accountId === accountId
            && this.cachedTargets.length > 0
        ) {
            const cachedActive = this.cachedTargets.find((t) => t.id === this.activeTargetId);
            if (cachedActive) {
                touchIsolatedBrowser(accountId, {
                    lmcHomeDir: this.options.lmcHomeDir,
                    renewHandoff: this.handoffLockedAccountId === accountId,
                });
                return { target: cachedActive, targets: this.cachedTargets };
            }
        }

        const inst = await this.ensureInstance(opts.forceInstance === true);
        let targets = await this.listPageTargets(inst.browserUrl);
        if (targets.length === 0) {
            await httpRequestJson(`${inst.browserUrl}/json/new?about:blank`, 'PUT', 4000);
            targets = await this.listPageTargets(inst.browserUrl);
        }
        const target = (preferredId ? targets.find((t) => t.id === preferredId) : null)
            ?? (this.activeTargetId ? targets.find((t) => t.id === this.activeTargetId) : null)
            ?? targets[0];
        if (!target || !target.webSocketDebuggerUrl) {
            throw new Error('无法连接到隔离浏览器标签页');
        }
        this.activeTargetId = target.id;
        const alreadyOpenOnTarget = this.cdp.isOpen() && this.cdp.currentUrl() === target.webSocketDebuggerUrl;
        if (!alreadyOpenOnTarget) {
            this.initializedWsUrl = '';
            await this.cdp.connect(target.webSocketDebuggerUrl);
        }
        if (this.initializedWsUrl !== target.webSocketDebuggerUrl) {
            // Enable CDP domains and lock viewport ONCE per attached target in parallel.
            const initResults = await Promise.allSettled([
                this.cdp.send('Page.enable'),
                this.cdp.send('Runtime.enable'),
                this.cdp.send('Log.enable'),
                this.cdp.send('Network.enable'),
                this.cdp.send('Emulation.setDeviceMetricsOverride', {
                    width: VIEWPORT_WIDTH,
                    height: VIEWPORT_HEIGHT,
                    deviceScaleFactor: 1,
                    mobile: false,
                }),
            ]);
            const pageOk = initResults[0].status === 'fulfilled';
            const viewportOk = initResults[4].status === 'fulfilled';
            if (pageOk && viewportOk && this.cdp.isOpen() && this.cdp.currentUrl() === target.webSocketDebuggerUrl) {
                this.initializedWsUrl = target.webSocketDebuggerUrl;
            }
        }
        return { target, targets };
    }

    private toTabSummaries(targets: CdpTarget[]): BrowserTabSummary[] {
        return targets.map((t) => ({
            id: t.id,
            title: t.title || t.url || 'New Tab',
            url: t.url || '',
            active: t.id === this.activeTargetId,
        }));
    }

    async start(opts: {
        url?: string;
        reason?: string;
        waitForHandoff?: boolean;
        includeInitialFrame?: boolean;
        format?: 'jpeg' | 'webp';
        quality?: number;
    } = {}): Promise<{
        ok: boolean;
        meta?: ActiveBrowserHandoffMeta;
        tabs?: BrowserTabSummary[];
        frame?: {
            imageBase64: string;
            mimeType: string;
            frameHash: string;
            width: number;
            height: number;
        };
        error?: string;
    }> {
        const runStart = async (forceInstance: boolean) => {
            let { target, targets } = await this.attachTarget(undefined, { refreshTargets: true, forceInstance });
            if (opts.url) {
                const safeUrl = normalizeHttpUrl(opts.url);
                if (!safeUrl) {
                    return { ok: false as const, error: '仅支持 http/https 网址导航' };
                }
                await this.cdp.send('Page.navigate', { url: safeUrl });
                await new Promise((r) => setTimeout(r, 350));
                const inst = await this.ensureInstance();
                targets = await this.listPageTargets(inst.browserUrl);
                target = targets.find((t) => t.id === this.activeTargetId) ?? target;
            }
            const meta: ActiveBrowserHandoffMeta = {
                id: this.activeMeta?.id ?? `browser-${randomUUID().slice(0, 8)}`,
                status: opts.waitForHandoff ? 'awaiting_handoff' : 'active',
                url: target.url || opts.url || 'about:blank',
                title: target.title || 'Remote Browser',
                ...(opts.reason?.trim() ? { reason: opts.reason.trim().slice(0, 300) } : {}),
                viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
                tabCount: targets.length,
                updatedAt: Date.now(),
            };
            let initialFrame: { imageBase64: string; mimeType: string; frameHash: string; width: number; height: number } | undefined;
            if (opts.includeInitialFrame) {
                const format = opts.format === 'jpeg' ? 'jpeg' : 'webp';
                const quality = typeof opts.quality === 'number' ? Math.max(30, Math.min(92, Math.round(opts.quality))) : 64;
                const shot = await this.cdp.send('Page.captureScreenshot', {
                    format,
                    quality,
                    optimizeForSpeed: true,
                }).catch(() => null);
                if (typeof shot?.data === 'string' && shot.data.length > 0) {
                    initialFrame = {
                        imageBase64: shot.data,
                        mimeType: format === 'webp' ? 'image/webp' : 'image/jpeg',
                        frameHash: createHash('sha1').update(shot.data).digest('hex').slice(0, 16),
                        width: VIEWPORT_WIDTH,
                        height: VIEWPORT_HEIGHT,
                    };
                }
            }
            this.setHandoffLock(true);
            this.emitMeta(meta);
            return {
                ok: true as const,
                meta,
                tabs: this.toTabSummaries(targets),
                ...(initialFrame ? { frame: initialFrame } : {}),
            };
        };

        try {
            return await runStart(false);
        } catch {
            // Stale CDP socket or restarted Chrome instance — reset cache and reconnect once.
            this.resetConnectionCache();
            this.cdp.close();
            try {
                return await runStart(true);
            } catch (retryError) {
                return { ok: false, error: retryError instanceof Error ? retryError.message : String(retryError) };
            }
        }
    }

    async status(): Promise<{ ok: boolean; meta: ActiveBrowserHandoffMeta | null; tabs: BrowserTabSummary[] }> {
        try {
            const inst = await this.ensureInstance();
            const targets = await this.listPageTargets(inst.browserUrl);
            return { ok: true, meta: this.getMeta(), tabs: this.toTabSummaries(targets) };
        } catch {
            return { ok: true, meta: this.getMeta(), tabs: [] };
        }
    }

    async captureFrame(opts: {
        format?: 'jpeg' | 'webp';
        quality?: number;
        ifNoneMatch?: string;
        forceRefreshTabs?: boolean;
    } = {}): Promise<{
        ok: boolean;
        unchanged?: boolean;
        frameHash?: string;
        imageBase64?: string;
        mimeType?: string;
        width?: number;
        height?: number;
        url?: string;
        title?: string;
        tabs?: BrowserTabSummary[];
        meta?: ActiveBrowserHandoffMeta | null;
        error?: string;
    }> {
        const runOnce = async (forceReconnect: boolean) => {
            const { target, targets } = await this.attachTarget(undefined, {
                refreshTargets: forceReconnect,
                forceInstance: forceReconnect,
            });
            const format = opts.format === 'webp' ? 'webp' : 'jpeg';
            const quality = typeof opts.quality === 'number' ? Math.max(30, Math.min(92, Math.round(opts.quality))) : 64;
            const shouldRefreshTabs = forceReconnect
                || opts.forceRefreshTabs === true
                || (Date.now() - this.cachedTargetsAt) >= WorkspaceBrowserHandoffManager.TARGETS_CACHE_TTL_MS;
            const [shot, latestTargets] = await Promise.all([
                this.cdp.send('Page.captureScreenshot', { format, quality, optimizeForSpeed: true }),
                shouldRefreshTabs && this.instance
                    ? this.listPageTargets(this.instance.browserUrl).catch(() => targets)
                    : Promise.resolve(targets),
            ]);
            const current = latestTargets.find((t) => t.id === this.activeTargetId) ?? target;

            if (this.activeMeta) {
                const changed = this.activeMeta.url !== current.url
                    || this.activeMeta.title !== current.title
                    || this.activeMeta.tabCount !== latestTargets.length;
                if (changed) {
                    this.emitMeta({
                        ...this.activeMeta,
                        url: current.url || this.activeMeta.url,
                        title: current.title || this.activeMeta.title,
                        tabCount: latestTargets.length,
                        updatedAt: Date.now(),
                    });
                }
            }
            const rawBase64 = typeof shot?.data === 'string' ? shot.data : '';
            const frameHash = rawBase64 ? createHash('sha1').update(rawBase64).digest('hex').slice(0, 16) : '';
            const unchanged = Boolean(opts.ifNoneMatch && frameHash && opts.ifNoneMatch === frameHash);
            return {
                ok: true,
                ...(unchanged ? { unchanged: true } : { imageBase64: rawBase64 }),
                frameHash,
                mimeType: format === 'webp' ? 'image/webp' : 'image/jpeg',
                width: VIEWPORT_WIDTH,
                height: VIEWPORT_HEIGHT,
                url: current.url || '',
                title: current.title || '',
                tabs: this.toTabSummaries(latestTargets),
                meta: this.getMeta(),
            };
        };

        try {
            return await runOnce(false);
        } catch {
            // Target may have closed or Chrome restarted; reset connection cache and retry once.
            this.resetConnectionCache();
            this.cdp.close();
            try {
                return await runOnce(true);
            } catch (retryError) {
                return { ok: false, error: retryError instanceof Error ? retryError.message : String(retryError) };
            }
        }
    }

    async dispatchInput(action: BrowserHandoffInputAction): Promise<{
        ok: boolean;
        url?: string;
        title?: string;
        tabs?: BrowserTabSummary[];
        error?: string;
    }> {
        // Serialize input operations strictly FIFO so rapid mousedown -> mousemove -> mouseup
        // sequences never overtake each other across overlapping RPC calls.
        let release!: () => void;
        const prev = this.inputQueue;
        this.inputQueue = new Promise<void>((resolve) => {
            release = resolve;
        });
        await prev;
        try {
            return await this.dispatchInputSerialized(action);
        } finally {
            release();
        }
    }

    private async dispatchInputSerialized(action: BrowserHandoffInputAction): Promise<{
        ok: boolean;
        url?: string;
        title?: string;
        tabs?: BrowserTabSummary[];
        error?: string;
    }> {
        try {
            if (action.type === 'switchTab') {
                const inst = await this.ensureInstance();
                this.cachedTargetsAt = 0;
                const { target, targets } = await this.attachTarget(action.targetId, { refreshTargets: true });
                await httpRequestJson(`${inst.browserUrl}/json/activate/${encodeURIComponent(target.id)}`, 'GET', 3000).catch(() => {});
                return { ok: true, url: target.url, title: target.title, tabs: this.toTabSummaries(targets) };
            }
            if (action.type === 'newTab') {
                const inst = await this.ensureInstance();
                const safeUrl = action.url ? normalizeHttpUrl(action.url) : 'about:blank';
                const created = await httpRequestJson(
                    `${inst.browserUrl}/json/new?${encodeURIComponent(safeUrl || 'about:blank')}`,
                    'PUT',
                    4000,
                ) as CdpTarget | null;
                this.cachedTargetsAt = 0;
                const { target, targets } = await this.attachTarget(created?.id, { refreshTargets: true });
                return { ok: true, url: target.url, title: target.title, tabs: this.toTabSummaries(targets) };
            }
            if (action.type === 'closeTab') {
                const inst = await this.ensureInstance();
                await httpRequestJson(`${inst.browserUrl}/json/close/${encodeURIComponent(action.targetId)}`, 'GET', 3000).catch(() => {});
                if (this.activeTargetId === action.targetId) {
                    this.activeTargetId = null;
                    this.initializedWsUrl = '';
                    this.cdp.close();
                }
                this.cachedTargetsAt = 0;
                const { target, targets } = await this.attachTarget(undefined, { refreshTargets: true });
                return { ok: true, url: target.url, title: target.title, tabs: this.toTabSummaries(targets) };
            }

            const attached = await this.attachTarget();
            if (action.type === 'navigate') {
                const safeUrl = normalizeHttpUrl(action.url);
                if (!safeUrl) return { ok: false, error: '仅支持 http/https 网址导航' };
                await this.cdp.send('Page.navigate', { url: safeUrl });
            } else if (action.type === 'reload') {
                await this.cdp.send('Page.reload', { ignoreCache: false });
            } else if (action.type === 'back' || action.type === 'forward') {
                const hist = await this.cdp.send('Page.getNavigationHistory');
                const idx = typeof hist?.currentIndex === 'number' ? hist.currentIndex : -1;
                const entries = Array.isArray(hist?.entries) ? hist.entries : [];
                const nextIdx = action.type === 'back' ? idx - 1 : idx + 1;
                if (nextIdx >= 0 && nextIdx < entries.length && typeof entries[nextIdx]?.id === 'number') {
                    await this.cdp.send('Page.navigateToHistoryEntry', { entryId: entries[nextIdx].id });
                }
            } else if (
                action.type === 'click'
                || action.type === 'dblclick'
                || action.type === 'mousedown'
                || action.type === 'mouseup'
                || action.type === 'mousemove'
            ) {
                const events = buildCdpMouseEvents(action);
                for (const evt of events) {
                    await this.cdp.send('Input.dispatchMouseEvent', evt);
                }
            } else if (action.type === 'wheel') {
                const x = Math.max(0, Math.min(VIEWPORT_WIDTH, Math.round(action.x)));
                const y = Math.max(0, Math.min(VIEWPORT_HEIGHT, Math.round(action.y)));
                await this.cdp.send('Input.dispatchMouseEvent', {
                    type: 'mouseWheel',
                    x,
                    y,
                    deltaX: Math.round(action.deltaX || 0),
                    deltaY: Math.round(action.deltaY || 0),
                });
            } else if (action.type === 'text') {
                // Intentionally never logged so passwords/2FA codes never hit disk or transcripts.
                if (action.text.length > 0 && action.text.length <= 4096) {
                    await this.cdp.send('Input.insertText', { text: action.text });
                }
            } else if (action.type === 'key') {
                const spec = SPECIAL_KEY_MAP[action.key];
                const modifiers = typeof action.modifiers === 'number' ? action.modifiers : 0;
                const keyCode = action.keyCode ?? spec?.windowsVirtualKeyCode ?? (action.key.length === 1 ? action.key.toUpperCase().charCodeAt(0) : 0);
                const code = action.code ?? spec?.code ?? (action.key.length === 1 ? `Key${action.key.toUpperCase()}` : action.key);
                await this.cdp.send('Input.dispatchKeyEvent', {
                    type: 'rawKeyDown',
                    key: action.key,
                    code,
                    windowsVirtualKeyCode: keyCode,
                    nativeVirtualKeyCode: keyCode,
                    modifiers,
                    ...(spec?.text ? { text: spec.text, unmodifiedText: spec.text } : {}),
                });
                if (spec?.text && modifiers === 0) {
                    await this.cdp.send('Input.dispatchKeyEvent', {
                        type: 'char',
                        key: action.key,
                        code,
                        text: spec.text,
                        unmodifiedText: spec.text,
                    });
                }
                await this.cdp.send('Input.dispatchKeyEvent', {
                    type: 'keyUp',
                    key: action.key,
                    code,
                    windowsVirtualKeyCode: keyCode,
                    nativeVirtualKeyCode: keyCode,
                    modifiers,
                });
            }

            const needsTabRefresh = action.type === 'navigate'
                || action.type === 'reload'
                || action.type === 'back'
                || action.type === 'forward';
            if (needsTabRefresh) {
                this.cachedTargetsAt = 0;
                const targets = this.instance
                    ? await this.listPageTargets(this.instance.browserUrl).catch(() => attached.targets)
                    : attached.targets;
                const current = targets.find((t) => t.id === this.activeTargetId) ?? targets[0];
                return {
                    ok: true,
                    url: current?.url ?? '',
                    title: current?.title ?? '',
                    tabs: this.toTabSummaries(targets),
                };
            }
            const current = attached.target;
            return {
                ok: true,
                url: current?.url ?? '',
                title: current?.title ?? '',
                tabs: this.toTabSummaries(attached.targets),
            };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    }

    async inspectElementAtPoint(x: number, y: number): Promise<BrowserHandoffInspectResult> {
        try {
            const { target } = await this.attachTarget();
            const expression = buildElementInspectorExpression(x, y);
            const evaluated = await this.cdp.send('Runtime.evaluate', {
                expression,
                returnByValue: true,
            });
            const element = (evaluated?.result?.value ?? null) as InspectedBrowserElement | null;
            return {
                ok: true,
                element,
                url: sanitizeDiagnosticUrl(target.url),
                title: String(target.title || '').slice(0, 200),
                viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
            };
        } catch (error) {
            return {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
            };
        }
    }

    waitForHandoff(timeoutSeconds = 600): Promise<BrowserHandoffReceipt | null> {
        const clampedMs = Math.max(15, Math.min(900, timeoutSeconds)) * 1000;
        return new Promise((resolveWait) => {
            const entry = {
                resolve: (receipt: BrowserHandoffReceipt) => {
                    clearTimeout(timer);
                    resolveWait(receipt);
                },
            };
            const timer = setTimeout(() => {
                const idx = this.waiters.indexOf(entry);
                if (idx >= 0) this.waiters.splice(idx, 1);
                resolveWait(null);
            }, clampedMs);
            this.waiters.push(entry);
        });
    }

    async completeHandoff(note?: string): Promise<{ ok: boolean; receipt?: BrowserHandoffReceipt }> {
        let url = this.activeMeta?.url ?? '';
        let title = this.activeMeta?.title ?? '';
        try {
            const inst = await this.ensureInstance();
            const targets = await this.listPageTargets(inst.browserUrl);
            const current = targets.find((t) => t.id === this.activeTargetId) ?? targets[0];
            if (current) {
                url = current.url || url;
                title = current.title || title;
            }
        } catch {}

        // Immediately push newly authenticated cookies (including session cookies) to the encrypted vault.
        await this.syncCookiesNow();

        const receipt: BrowserHandoffReceipt = {
            handoffId: this.activeMeta?.id ?? 'browser-main',
            url,
            title,
            ...(note?.trim() ? { note: note.trim().slice(0, 500) } : {}),
            completedAt: Date.now(),
        };
        if (this.activeMeta) {
            this.emitMeta({
                ...this.activeMeta,
                status: 'completed',
                url,
                title,
                updatedAt: Date.now(),
            });
        }
        this.setHandoffLock(false);
        const pending = this.waiters.splice(0, this.waiters.length);
        for (const w of pending) w.resolve(receipt);
        return { ok: true, receipt };
    }

    async inspectDiagnostics(opts: {
        url?: string;
        waitMs?: number;
        slowThresholdMs?: number;
        includePassedRequests?: boolean;
        clear?: boolean;
    } = {}): Promise<BrowserDiagnosticsReport> {
        const slowThresholdMs = Math.max(100, Math.min(60_000, opts.slowThresholdMs ?? 1500));
        try {
            const { target } = await this.attachTarget();
            let navigated = false;
            if (opts.url) {
                const normalized = normalizeHttpUrl(opts.url);
                if (!normalized) {
                    return {
                        ok: false,
                        pageUrl: sanitizeDiagnosticUrl(target.url),
                        pageTitle: target.title,
                        passed: false,
                        consoleErrorCount: 0,
                        consoleWarningCount: 0,
                        failedRequestCount: 0,
                        slowRequestCount: 0,
                        totalObservedRequests: 0,
                        slowThresholdMs,
                        consoleErrors: [],
                        consoleWarnings: [],
                        failedRequests: [],
                        slowRequests: [],
                        error: 'Invalid URL (only http:// and https:// are supported).',
                    };
                }
                await this.cdp.send('Page.navigate', { url: normalized });
                navigated = true;
            }
            const settleMs = Math.max(0, Math.min(15_000, opts.waitMs ?? (navigated ? 1500 : 250)));
            if (settleMs > 0) {
                await new Promise((r) => setTimeout(r, settleMs));
            }

            // Merge PerformanceResourceTiming entries (captures resources fetched prior to CDP attach)
            const perfSnap = await this.cdp.send('Runtime.evaluate', {
                expression: `(() => {
                    const items = (performance.getEntriesByType?.('resource') || []).slice(-100).map((e) => ({
                        url: String(e.name || ''),
                        durationMs: Math.round(Number(e.duration || 0)),
                        status: typeof e.responseStatus === 'number' && e.responseStatus > 0 ? e.responseStatus : null,
                        resourceType: String(e.initiatorType || ''),
                    }));
                    return {
                        url: String(location.href || ''),
                        title: String(document.title || ''),
                        resources: items,
                    };
                })()`,
                returnByValue: true,
            }).catch(() => null);
            const snapVal = perfSnap?.result?.value as {
                url?: string;
                title?: string;
                resources?: Array<{ url: string; durationMs: number; status: number | null; resourceType: string }>;
            } | undefined;

            const cdpSeenKeys = new Set(this.networkRecords.map((r) => `${r.url}|${r.status ?? ''}`));
            const mergedNetwork: BrowserNetworkDiagnostic[] = [...this.networkRecords];
            if (Array.isArray(snapVal?.resources)) {
                const now = Date.now();
                for (const res of snapVal.resources) {
                    const cleanUrl = sanitizeDiagnosticUrl(res.url);
                    if (!cleanUrl || cleanUrl.startsWith('data:') || cleanUrl.startsWith('blob:')) continue;
                    const key = `${cleanUrl}|${res.status ?? ''}`;
                    if (cdpSeenKeys.has(key)) continue;
                    cdpSeenKeys.add(key);
                    mergedNetwork.push({
                        method: 'GET',
                        url: cleanUrl,
                        status: res.status,
                        ...(res.resourceType ? { resourceType: res.resourceType } : {}),
                        durationMs: res.durationMs,
                        failed: res.status !== null && res.status >= 400,
                        timestamp: now,
                    });
                }
            }

            const consoleErrors = this.consoleEvents.filter((c) => c.level === 'error').slice(-50);
            const consoleWarnings = this.consoleEvents.filter((c) => c.level === 'warning').slice(-30);
            const failedRequests = mergedNetwork.filter((n) => n.failed).slice(-50);
            const slowRequests = mergedNetwork
                .filter((n) => typeof n.durationMs === 'number' && n.durationMs >= slowThresholdMs)
                .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
                .slice(0, 30);
            const passedRequests = opts.includePassedRequests
                ? mergedNetwork.filter((n) => !n.failed).slice(-50)
                : undefined;

            const report: BrowserDiagnosticsReport = {
                ok: true,
                pageUrl: sanitizeDiagnosticUrl(snapVal?.url || target.url),
                pageTitle: String(snapVal?.title || target.title || '').slice(0, 200),
                passed: consoleErrors.length === 0 && failedRequests.length === 0,
                consoleErrorCount: consoleErrors.length,
                consoleWarningCount: consoleWarnings.length,
                failedRequestCount: failedRequests.length,
                slowRequestCount: slowRequests.length,
                totalObservedRequests: mergedNetwork.length,
                slowThresholdMs,
                consoleErrors,
                consoleWarnings,
                failedRequests,
                slowRequests,
                ...(passedRequests ? { passedRequests } : {}),
            };

            if (opts.clear) {
                this.consoleEvents.length = 0;
                this.networkRecords.length = 0;
                this.inflightRequests.clear();
            }
            return report;
        } catch (error) {
            return {
                ok: false,
                pageUrl: sanitizeDiagnosticUrl(this.activeMeta?.url),
                pageTitle: this.activeMeta?.title ?? '',
                passed: false,
                consoleErrorCount: 0,
                consoleWarningCount: 0,
                failedRequestCount: 0,
                slowRequestCount: 0,
                totalObservedRequests: 0,
                slowThresholdMs,
                consoleErrors: [],
                consoleWarnings: [],
                failedRequests: [],
                slowRequests: [],
                error: error instanceof Error ? error.message : String(error),
            };
        }
    }

    close(): { ok: boolean } {
        this.setHandoffLock(false);
        this.resetConnectionCache();
        this.cdp.close();
        this.consoleEvents.length = 0;
        this.networkRecords.length = 0;
        this.inflightRequests.clear();
        this.emitMeta(null);
        return { ok: true };
    }

    dispose(): void {
        this.setHandoffLock(false);
        this.resetConnectionCache();
        this.cdp.close();
        this.consoleEvents.length = 0;
        this.networkRecords.length = 0;
        this.inflightRequests.clear();
        this.waiters.length = 0;
    }
}
