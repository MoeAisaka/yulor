// Real-browser Playwright verification for the exported "Notifications on this device"
// settings section. Serves an exported web build locally, mocks /v1/push/web/*
// endpoints and browser Push/SW APIs, and checks 360px and 1280px viewports in
// light and dark themes across en and zh-Hans.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.LMC_PLAYWRIGHT_MODULE || 'playwright-core');

const root = path.resolve(process.argv[2] || '/tmp/lmc-web-push-export');
const out = process.env.LMC_SMOKE_OUT
    ? path.resolve(process.env.LMC_SMOKE_OUT)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'lmc-web-push-smoke-'));
fs.mkdirSync(out, { recursive: true });
console.log('Artifacts: ' + out);

// Verify the exported index.html and yulor-sw.js directly before launching Chrome.
const originalHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.match(originalHtml, /<link[^>]+rel="manifest"[^>]+href="\/yulor\.webmanifest"/i, 'exported index.html must link /yulor.webmanifest');
assert.match(originalHtml, /<meta[^>]+name="apple-mobile-web-app-capable"[^>]+content="yes"/i, 'exported index.html must include apple-mobile-web-app-capable');
assert.match(originalHtml, /<link[^>]+rel="apple-touch-icon"[^>]+href="\/yulor-apple-touch-icon\.png"/i, 'exported index.html must include apple-touch-icon');
const exportedSw = fs.readFileSync(path.join(root, 'yulor-sw.js'), 'utf8');
assert.equal(/addEventListener\(\s*['"]fetch['"]/.test(exportedSw), false, 'exported yulor-sw.js must not register a fetch handler');
assert.equal(/caches/i.test(exportedSw), false, 'exported yulor-sw.js must not reference Cache API');

// Deterministic valid 65-byte uncompressed P-256 VAPID public key for tests.
const vapidBytes = Buffer.alloc(65);
vapidBytes[0] = 0x04;
for (let i = 1; i < 65; i += 1) vapidBytes[i] = (0x20 + i) & 0xff;
const VAPID_PUBLIC_KEY = vapidBytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const CURRENT_ENDPOINT = 'https://push.smoke.invalid/device/current';
const CURRENT_ENDPOINT_HASH = crypto.createHash('sha256').update(CURRENT_ENDPOINT, 'utf8').digest('hex');
const OTHER_ENDPOINT_HASH = crypto.createHash('sha256').update('https://push.smoke.invalid/device/mac', 'utf8').digest('hex');

const scripts = [...originalHtml.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
const main = scripts.at(-1);

const capture = `window.modules = new Map(); const define = window.__d;
window.__d = (factory,id,deps) => { window.modules.set(id,{factory,deps}); define(factory,id,deps); };
window.moduleExport = name => {
 const re = new RegExp('\\\\.'+name+'\\\\s*=(?!=)');
 for (const [id,m] of window.modules) if (re.test(m.factory.toString()) || m.factory.toString().includes(JSON.stringify(name))) { const e=window.__r(id); if(e[name]) return e; }
 throw new Error('Module export not found: '+name);
};`;

const fixture = `
for (const id of window.__entryRequires.slice(0,-1)) __r(id);
const init = modules.get(window.__entryRequires.at(-1)); __r(init.deps[0]); __r(init.deps[1]);
const React = moduleExport('useState'), h = React.createElement, { createRoot } = moduleExport('createRoot');
const { AuthProvider } = moduleExport('AuthProvider');
const { ModalProvider } = moduleExport('ModalProvider');
const { SafeAreaProvider } = moduleExport('SafeAreaProvider');
const { GestureHandlerRootView } = moduleExport('GestureHandlerRootView');
const { LmcSettingsDialog } = moduleExport('LmcSettingsDialog');
const { UnistylesRuntime } = moduleExport('UnistylesRuntime');
const { storage } = moduleExport('storage');
const { sync } = moduleExport('sync');

const params = new URLSearchParams(location.search);
const lang = params.get('lang') || 'en';
const theme = params.get('theme') || 'light';

sync.getCredentials = () => ({ token: 'smoke-token', secret: 'smoke-secret' });
sync.applySettings = (delta) => storage.getState().applySettingsLocal(delta);
storage.setState({ isDataReady: true, profile: { id: 'smoke', firstName: 'Smoke' }, machines: {}, sessions: {} });
storage.getState().applySettingsLocal({ preferredLanguage: lang, themePreference: theme });
UnistylesRuntime.setAdaptiveThemes(false);
UnistylesRuntime.setTheme(theme);
document.body.style.background = theme === 'dark' ? '#141414' : '#efeff2';

function App() {
  const [size, setSize] = React.useState({ w: innerWidth, h: innerHeight });
  React.useEffect(() => {
    const onResize = () => setSize({ w: innerWidth, h: innerHeight });
    addEventListener('resize', onResize);
    return () => removeEventListener('resize', onResize);
  }, []);
  return h(
    SafeAreaProvider,
    { initialMetrics: { frame: { x: 0, y: 0, width: size.w, height: size.h }, insets: { top: 0, bottom: 0, left: 0, right: 0 } } },
    h(
      AuthProvider,
      { initialCredentials: { token: 'smoke-token', secret: 'smoke-secret' } },
      h(
        ModalProvider,
        null,
        h(
          GestureHandlerRootView,
          { style: { width: size.w, height: size.h, alignItems: 'center', justifyContent: 'center', backgroundColor: theme === 'dark' ? '#141414' : '#efeff2' } },
          h(LmcSettingsDialog, { section: 'general' })
        )
      )
    )
  );
}

(async () => {
  await moduleExport('ensureLanguageLoaded').ensureLanguageLoaded(lang);
  createRoot(document.getElementById('root')).render(h(App));
})();
`;

const fonts = fs
    .readdirSync(path.join(root, 'assets/sources/assets/fonts'))
    .filter((f) => f.startsWith('IBMPlexSans-'))
    .map((f) => `@font-face{font-family:'${f.split('.')[0]}';src:url('/assets/sources/assets/fonts/${f}')}`)
    .join('');
const styles = [...originalHtml.matchAll(/<style[^>]*>[\s\S]*?<\/style>|<link[^>]+rel="stylesheet"[^>]*>/g)]
    .map((m) => m[0])
    .join('');
const html = `<!doctype html>${styles}<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${fonts}body{margin:0;font-family:IBMPlexSans-Regular,Arial,sans-serif}</style><div id="root"></div>${scripts.map((s) => `<script src="${s}"></script>`).join('')}<script src="/fixture.js"></script>`;

let serverState = {
    available: true,
    subscriptions: [],
    testResult: 'sent',
    registerCount: 0,
    deleteIds: [],
    testIds: [],
};

function resetServerState(mode) {
    const now = Date.now();
    serverState = {
        available: true,
        subscriptions: mode === 'on'
            ? [
                {
                    id: 'sub-current',
                    endpointHash: CURRENT_ENDPOINT_HASH,
                    label: 'iPhone · Safari',
                    createdAt: now - 86400000,
                    lastSuccessAt: now - 3600000,
                },
                {
                    id: 'sub-mac',
                    endpointHash: OTHER_ENDPOINT_HASH,
                    label: 'Mac · Chrome',
                    createdAt: now - 172800000,
                    lastSuccessAt: null,
                },
            ]
            : [
                {
                    id: 'sub-mac',
                    endpointHash: OTHER_ENDPOINT_HASH,
                    label: 'Mac · Chrome',
                    createdAt: now - 172800000,
                    lastSuccessAt: null,
                },
            ],
        testResult: 'sent',
        registerCount: 0,
        deleteIds: [],
        testIds: [],
    };
}

function readJsonBody(req) {
    return new Promise((resolve) => {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
            try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
        });
    });
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/v1/push/web/config' && req.method === 'GET') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ available: serverState.available, publicKey: serverState.available ? VAPID_PUBLIC_KEY : null }));
        return;
    }
    if (pathname === '/v1/push/web/subscriptions' && req.method === 'GET') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ subscriptions: serverState.subscriptions }));
        return;
    }
    if (pathname === '/v1/push/web/subscriptions' && req.method === 'POST') {
        const body = await readJsonBody(req);
        serverState.registerCount += 1;
        const endpointHash = crypto.createHash('sha256').update(String(body.endpoint || ''), 'utf8').digest('hex');
        const created = {
            id: 'sub-current',
            endpointHash,
            label: body.label || 'Web browser',
            createdAt: Date.now(),
            lastSuccessAt: null,
        };
        serverState.subscriptions = [created, ...serverState.subscriptions.filter((s) => s.endpointHash !== endpointHash)];
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(created));
        return;
    }
    const testMatch = pathname.match(/^\/v1\/push\/web\/subscriptions\/([^/]+)\/test$/);
    if (testMatch && req.method === 'POST') {
        const id = decodeURIComponent(testMatch[1]);
        serverState.testIds.push(id);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ result: serverState.testResult }));
        return;
    }
    const delMatch = pathname.match(/^\/v1\/push\/web\/subscriptions\/([^/]+)$/);
    if (delMatch && req.method === 'DELETE') {
        const id = decodeURIComponent(delMatch[1]);
        serverState.deleteIds.push(id);
        const before = serverState.subscriptions.length;
        serverState.subscriptions = serverState.subscriptions.filter((s) => s.id !== id);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ deleted: serverState.subscriptions.length < before }));
        return;
    }

    let content;
    let type = 'text/javascript';
    if (pathname === '/') {
        content = html;
        type = 'text/html';
    } else if (pathname === '/fixture.js') {
        content = fixture;
    } else {
        const file = path.resolve(root, '.' + pathname);
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(404);
            res.end();
            return;
        }
        content = fs.readFileSync(file);
        if (pathname === main) {
            let text = content.toString();
            const entry = [...text.matchAll(/\n__r\((\d+)\);/g)].map((m) => Number(m[1]));
            text = text.replace(/(\n__r\(\d+\);)+\s*$/, '');
            const firstDefine = text.indexOf('\n__d(');
            if (firstDefine < 0 || !entry.length) throw new Error('Unexpected bundle layout');
            content = text.slice(0, firstDefine) + '\n' + capture + text.slice(firstDefine) + '\nwindow.__entryRequires=' + JSON.stringify(entry) + ';';
        }
        if (pathname.endsWith('.ttf')) type = 'font/ttf';
        if (pathname.endsWith('.png')) type = 'image/png';
        if (pathname.endsWith('.css')) type = 'text/css';
        if (pathname.endsWith('.webmanifest')) type = 'application/manifest+json';
    }
    res.setHeader('Content-Type', type);
    res.end(content);
});

function buildBrowserPushShim(mode) {
    return ({ mode, endpoint, vapidKeyBytes }) => {
        const keyBytes = new Uint8Array(vapidKeyBytes);
        let currentPermission = mode === 'on' ? 'granted' : mode === 'denied' ? 'denied' : 'default';
        let currentSub = mode === 'on'
            ? {
                endpoint,
                options: { applicationServerKey: keyBytes.buffer },
                toJSON: () => ({ endpoint, keys: { p256dh: 'mock-p256dh-key', auth: 'mock-auth-key' } }),
                unsubscribe: async () => { currentSub = null; return true; },
            }
            : null;

        if (mode === 'needs-install') {
            Object.defineProperty(navigator, 'userAgent', {
                configurable: true,
                value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
            });
            Object.defineProperty(navigator, 'standalone', { configurable: true, value: false });
        }

        const registration = {
            active: { state: 'activated' },
            scope: '/',
            pushManager: {
                getSubscription: async () => currentSub,
                subscribe: async (opts) => {
                    currentSub = {
                        endpoint,
                        options: { applicationServerKey: opts.applicationServerKey.buffer },
                        toJSON: () => ({ endpoint, keys: { p256dh: 'mock-p256dh-key', auth: 'mock-auth-key' } }),
                        unsubscribe: async () => { currentSub = null; return true; },
                    };
                    return currentSub;
                },
            },
        };

        const swMock = {
            getRegistration: async () => (mode === 'on' || currentSub ? registration : undefined),
            getRegistrations: async () => (mode === 'on' || currentSub ? [registration] : []),
            register: async () => registration,
            ready: Promise.resolve(registration),
            addEventListener: () => {},
            removeEventListener: () => {},
        };

        Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: swMock });
        if (mode !== 'needs-install') {
            window.PushManager = function PushManager() {};
            const NotificationShim = function Notification() {};
            Object.defineProperty(NotificationShim, 'permission', {
                configurable: true,
                get: () => currentPermission,
            });
            NotificationShim.requestPermission = async () => {
                currentPermission = 'granted';
                return 'granted';
            };
            window.Notification = NotificationShim;
        }
    };
}

async function assertNoOverflow(page, label) {
    const check = await page.evaluate(() => {
        const pane = document.querySelector('[data-testid="settings-pane"]');
        const section = document.querySelector('[data-testid="web-push-section"]');
        const paneBox = pane ? pane.getBoundingClientRect() : null;
        const overflowing = [];
        if (pane && paneBox && section) {
            for (const el of section.querySelectorAll('*')) {
                const style = getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                if (style.display !== 'none' && rect.width > 0 && (rect.left < paneBox.left - 1 || rect.right > paneBox.right + 1)) {
                    overflowing.push({ text: (el.textContent || '').trim().slice(0, 60), left: Math.round(rect.left), right: Math.round(rect.right), paneRight: Math.round(paneBox.right) });
                }
            }
        }
        return {
            docOverflowX: document.documentElement.scrollWidth > window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            overflowing,
        };
    });
    assert.equal(check.docOverflowX, false, `horizontal document overflow at ${label}: ${JSON.stringify(check)}`);
    assert.deepEqual(check.overflowing, [], `section overflow at ${label}: ${JSON.stringify(check)}`);
}

(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({
        headless: true,
        executablePath: process.env.LMC_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        args: ['--disk-cache-size=0', '--renderer-process-limit=4', '--disable-extensions'],
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const errors = [];
    const screenshots = [];

    try {
        // Matrix: 360px & 1280px x light & dark x en & zh-Hans (on state + test notification)
        for (const lang of ['en', 'zh-Hans']) {
            for (const [width, height] of [[360, 780], [1280, 820]]) {
                for (const theme of ['light', 'dark']) {
                    resetServerState('on');
                    const context = await browser.newContext({
                        viewport: { width, height },
                        deviceScaleFactor: 2,
                        hasTouch: width < 768,
                        locale: lang === 'zh-Hans' ? 'zh-CN' : 'en-US',
                    });
                    await context.addInitScript(
                        (l) => localStorage.setItem(['lmc-signed-out', 'settings'].join(String.fromCharCode(92)), JSON.stringify({ settings: { preferredLanguage: l }, version: 1 })),
                        lang,
                    );
                    await context.addInitScript(buildBrowserPushShim('on'), {
                        mode: 'on',
                        endpoint: CURRENT_ENDPOINT,
                        vapidKeyBytes: Array.from(vapidBytes),
                    });
                    await context.route('**/*', (route) => (
                        route.request().url().startsWith(origin) || route.request().url().startsWith('data:')
                            ? route.continue()
                            : route.abort()
                    ));
                    const page = await context.newPage();
                    page.on('pageerror', (e) => { errors.push(e.message); console.error(e.message); });

                    await page.goto(`${origin}/?lang=${lang}&theme=${theme}`);
                    const section = page.getByTestId('web-push-section');
                    await section.waitFor({ timeout: 15000 });
                    await section.scrollIntoViewIfNeeded();

                    const sentence = page.getByTestId('web-push-state-sentence');
                    const primary = page.getByTestId('web-push-primary-action');
                    const testBtn = page.getByTestId('web-push-test-action');
                    await sentence.waitFor({ state: 'visible' });
                    await primary.waitFor({ state: 'visible' });
                    await testBtn.waitFor({ state: 'visible' });

                    const primaryBox = await primary.boundingBox();
                    const testBox = await testBtn.boundingBox();
                    assert.ok(primaryBox && primaryBox.height >= 44, `primary touch target >= 44px (${lang} ${width} ${theme}): ${JSON.stringify(primaryBox)}`);
                    assert.ok(testBox && testBox.height >= 44, `test button touch target >= 44px (${lang} ${width} ${theme}): ${JSON.stringify(testBox)}`);

                    const removeBtn = page.getByTestId('web-push-remove-sub-mac');
                    await removeBtn.scrollIntoViewIfNeeded();
                    const removeBox = await removeBtn.boundingBox();
                    assert.ok(removeBox && removeBox.height >= 44, `remove button touch target >= 44px (${lang} ${width} ${theme}): ${JSON.stringify(removeBox)}`);

                    await assertNoOverflow(page, `${lang}-${width}-${theme}-on`);

                    // Exercise test notification inline feedback (zero blocking alert dialogs)
                    await testBtn.click();
                    await page.getByTestId('web-push-feedback').waitFor({ state: 'visible', timeout: 5000 });
                    assert.deepEqual(serverState.testIds, ['sub-current']);

                    const shotPath = path.join(out, `web-push-on-${lang}-${width}-${theme}.png`);
                    await page.screenshot({ path: shotPath });
                    screenshots.push(shotPath);
                    await context.close();
                }
            }
        }

        // Additional states on narrow 360px phone viewport: off -> enable flow, needs-install, denied
        for (const mode of ['off', 'needs-install', 'denied']) {
            resetServerState(mode);
            const context = await browser.newContext({
                viewport: { width: 360, height: 780 },
                deviceScaleFactor: 2,
                hasTouch: true,
                locale: 'en-US',
            });
            await context.addInitScript(
                () => localStorage.setItem(['lmc-signed-out', 'settings'].join(String.fromCharCode(92)), JSON.stringify({ settings: { preferredLanguage: 'en' }, version: 1 })),
            );
            await context.addInitScript(buildBrowserPushShim(mode), {
                mode,
                endpoint: CURRENT_ENDPOINT,
                vapidKeyBytes: Array.from(vapidBytes),
            });
            await context.route('**/*', (route) => (
                route.request().url().startsWith(origin) || route.request().url().startsWith('data:')
                    ? route.continue()
                    : route.abort()
            ));
            const page = await context.newPage();
            page.on('pageerror', (e) => { errors.push(e.message); console.error(e.message); });

            await page.goto(`${origin}/?lang=en&theme=light`);
            const section = page.getByTestId('web-push-section');
            await section.waitFor({ timeout: 15000 });
            await section.scrollIntoViewIfNeeded();
            await page.getByTestId('web-push-state-sentence').waitFor({ state: 'visible' });
            await page.getByTestId('web-push-primary-action').waitFor({ state: 'visible' });

            if (mode === 'needs-install') {
                await page.getByTestId('web-push-install-steps').waitFor({ state: 'visible' });
            } else if (mode === 'denied') {
                await page.getByTestId('web-push-denied-help').waitFor({ state: 'visible' });
            }

            await assertNoOverflow(page, `en-360-light-${mode}`);
            const shotPath = path.join(out, `web-push-${mode}-en-360-light.png`);
            await page.screenshot({ path: shotPath });
            screenshots.push(shotPath);

            if (mode === 'off') {
                // Verify clicking primary action enables Web Push and switches to 'on'
                await page.getByTestId('web-push-primary-action').click();
                await page.getByTestId('web-push-test-action').waitFor({ state: 'visible', timeout: 5000 });
                assert.equal(serverState.registerCount, 1);
            }
            await context.close();
        }

        assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
        console.log('Screenshots: ' + JSON.stringify(screenshots));
        console.log('PASS ' + out);
    } finally {
        await browser.close();
        server.close();
    }
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
