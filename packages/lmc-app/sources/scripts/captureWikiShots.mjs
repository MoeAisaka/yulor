/**
 * Takes the pictures in assets/images/wiki from the real app, filled with made-up data.
 *
 *   npx expo start --web --port 8099 --offline    (in packages/lmc-app)
 *   node sources/scripts/captureWikiShots.mjs [name …] [--out <folder>]
 *
 * Needs Chrome (or CHROME=<path>) and Python with Pillow, which reduces the colours. The page never
 * reaches a server: every request is answered below, and sockets are off.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = process.env.APP_URL ?? 'http://localhost:8099';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** Runs in the page before the app does. Keep every name, path and number here invented. */
function fakeBackend() {
    const HOUR = 3600e3;
    const now = Date.now();
    const real = window.fetch.bind(window);
    const fake = window.__fake = {};
    const requests = window.__requests = [];
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href);
        const p = url.pathname;
        if (url.origin === location.origin && /\.bundle|^\/assets|^\/_expo|\.(ttf|png|svg|css|js|wasm|map)$|^\/packages\/|^\/node_modules|symbolicate|^\/@/.test(p)) return real(input, init);
        const answer = fake[p];
        if (answer !== undefined) return reply(typeof answer === 'function' ? answer(init) : answer);
        requests.push(`${init?.method ?? 'GET'} ${p}`);
        return reply({ error: 'demo' }, 404);
    };
    window.WebSocket = class { constructor() { this.readyState = 0; } close() {} send() {} addEventListener() {} removeEventListener() {} };
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        return open.call(this, method, /\.bundle|\/assets/.test(String(url)) ? url : '/__blocked__', ...rest);
    };
    if (navigator.serviceWorker) navigator.serviceWorker.register = async () => { throw new Error('off'); };

    const me = { id: 'demo-admin', username: 'demo', displayName: '示例用户', role: 'admin', enabled: true, approvalPending: false, effectivePolicy: null };
    const names = ['林一', '陈小满', '周子墨', '许知夏', '沈亦舟', '唐予安'];
    const accounts = [me, ...names.map((displayName, i) => ({ id: `demo-${i}`, username: `member${i + 1}`, displayName, role: i === 0 ? 'co_admin' : 'member', enabled: true }))];
    Object.assign(fake, {
        '/v1/lmc/session': { token: 'demo-token', secret: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc' },
        '/v1/lmc/setup/status': { needsSetup: false },
        '/v1/account/profile': { id: 'demo-admin', timestamp: 1, firstName: '示例', lastName: '用户', avatar: null, github: null, connectedServices: [] },
        '/v1/lmc/accounts/me': { account: me, capabilities: {} },
        '/v1/lmc/accounts/directory': { accounts },
        '/v1/lmc/accounts': { accounts },
        '/v1/lmc/ssh/profile': { profile: { accountId: 'demo-admin', version: 1, updatedAt: '2026-01-01T00:00:00Z', publicKey: '', fingerprint: '', syncedHostIds: [], devices: [{ alias: 'my-pc', host: 'my-pc', username: 'you', port: 22, os: 'macos', verifiedAt: '2026-01-01T00:00:00Z', lastTestStatus: 'ok' }] } },
        '/v1/account/settings': { settings: null, settingsVersion: 0 },
        '/v1/sessions': { sessions: [] }, '/v2/sessions': { sessions: [] }, '/v1/machines': [], '/v1/artifacts': [], '/v1/friends': { friends: [] },
    });

    const item = (id, name, description, patch = {}) => ({ id, kind: 'mcp', scope: 'builtin', name, nameEn: name, description, descriptionEn: description, category: 'docs', icon: 'cube-outline', policy: 'optional', coreLocked: false, enabled: false, locked: false, lockReason: null, managedByAdmin: false, configured: true, missingRequiredFields: [], fields: [], mcp: { serverName: id, transport: 'stdio', command: 'demo', args: [], fields: [] }, updatedAt: null, ...patch });
    const aimed = (patch) => ({ audience: { mode: 'targeted', deptIds: [], accountIds: [], excludeAccountIds: [], ...patch }, audienceMatched: true });
    fake['/v1/lmc/marketplace/revisions'] = { revision: 1, hotRevision: 'a', mcpRevision: 'a' };
    fake['/v1/lmc/marketplace'] = {
        revision: 1, isAdmin: true, managedSecrets: [],
        summary: { mcpActive: 3, mcpTotal: 6, skillActive: 0, skillTotal: 0, workflowActive: 0, workflowTotal: 0, contextActive: 0, contextTotal: 0, managedSecretCount: 0 },
        items: [
            item('image-gen', '图片素材创作', '生成活动首图与产品概念图', { ...aimed({ deptIds: ['design'], accountIds: ['demo-0'], excludeAccountIds: [] }), icon: 'image-outline', enabled: true }),
            item('fetch', '网页抓取', '抓取公开网页并转为 Markdown', { enabled: true, policy: 'default_on', icon: 'cloud-download-outline' }),
            item('e2e', '浏览器自动化测试', '跨页面端到端断言与多视口验证', { ...aimed({ deptIds: ['dev', 'qa'] }), icon: 'flask-outline', enabled: true }),
            item('docs', '开发文档查询', '拉取开源框架最新文档与示例', { icon: 'library-outline' }),
        ],
    };
    fake['/v1/lmc/marketplace/admin/audience-options'] = {
        departments: [['prod', '产品技术中心', null, 5], ['dev', '研发部', 'prod', 2], ['design', '设计部', 'prod', 2], ['qa', '质量部', 'prod', 1], ['ops', '运营中心', null, 1]]
            .map(([deptId, name, parentId, memberCount]) => ({ corpId: 'demo', deptId, name, parentId, memberCount })),
        members: accounts.slice(1).map((account, i) => ({ ...account, deptIds: [['dev'], ['design'], ['dev'], ['design'], ['qa'], ['ops']][i], deptPath: ['研发部', '设计部', '研发部', '设计部', '质量部', '运营中心'][i], topDeptName: null })),
    };

    const mission = {
        id: 'mission-demo', accountId: 'demo-admin', sessionId: 's1', title: '修复偶发失败的结算测试', goal: '修复偶发失败的结算测试，连续 20 次全部通过', status: 'awaiting_approval', autonomyLevel: 'balanced', isolationTier: 'tier_b_process_env', engine: 'codex', workspaceMode: 'current_session', machineId: 'm1', lease: null, lastLeaseEpoch: 1,
        budget: { maxTurns: 30, maxTotalTokens: 2e6, maxActiveWallMinutes: 120, usedTurns: 12, usedTotalTokens: 640000, usedActiveWallMs: 41 * 60e3 },
        pacing: { minTurnDelaySec: 25, maxTurnDelaySec: 90, cooldownAfterTurns: 8, cooldownMinSec: 180, cooldownMaxSec: 420 }, schedule: { kind: 'none', webhookEnabled: false }, journal: [], handoffSnapshots: [], modifiedTestFiles: [], requireCrossModelReview: false, createdByChannel: 'session', createdAt: now - HOUR, updatedAt: now,
        pendingApproval: { approvalId: 'approval-demo', missionId: 'mission-demo', toolName: 'Bash', gateTier: 'red', reason: '推送到远端分支', actionDigest: 'a'.repeat(64), displaySummary: 'git push origin fix/checkout-timer', displayArgs: { command: 'git push origin fix/checkout-timer' }, executionMode: 'tool_grant', grantState: 'pending', createdAt: now, expiresAt: now + HOUR },
    };
    fake['/v1/lmc/missions'] = { ok: true, missions: [mission] };
    fake['/v1/lmc/missions/by-session/s1'] = { ok: true, mission };

    const day = 24 * HOUR;
    const tokens = (n) => ({ input: Math.round(n * 0.3), output: Math.round(n * 0.12), cacheRead: Math.round(n * 0.53), cacheWrite: Math.round(n * 0.05) });
    const models = [['codex', 'gpt-6.1-sol'], ['claude', 'claude-opus-5-5'], ['agy', 'gemini-4-neon'], ['claude', 'claude-sonnet-5-5']];
    const records = Array.from({ length: 420 }, (_, i) => {
        const [engine, model] = models[(i * 7) % 11 < 5 ? 0 : (i * 5) % 7 < 3 ? 1 : i % 3 === 0 ? 2 : 3];
        const daysAgo = i % 7;
        return { key: `u2:demo-${i}`, sessionId: `s${(i % 6) + 1}`, engine, model, machineId: i % 3 ? 'm1' : 'm2', occurredAt: now - daysAgo * day - ((i * 37) % 9) * HOUR - 60e3, tokens: tokens(90000 + ((i * 7919) % 61) * 5200 - daysAgo * 7000), channel: i % 5 === 0 ? 'dingtalk_dm' : 'yulor_web' };
    });
    fake['/v2/usage/query'] = { records, nextCursor: null, snapshotAt: now, collectedSince: now - 30 * day, sessionAccounts: {} };
    fake['/v2/usage/overview-metrics'] = { scope: 'team', range: { start: now - 7 * day, end: now }, concurrency: { running: 4, activeSessions: 9, totalSessions: 42, onlineSessions: 9 }, memory: { liveBytes: 5.4e9 }, traffic: { aiUpBytes: 3.1e8, aiDownBytes: 9.4e8, aiTotalBytes: 12.5e8, syncBytes: 8.8e7, measuredAiHours: [] }, generatedAt: now };

    const load = (file) => {
        for (const [id, module] of __r.getModules()) if ((module.verboseName ?? '').endsWith(file)) return __r(id);
        throw new Error(`not loaded: ${file}`);
    };
    window.__load = load;
    window.__seed = () => {
        const store = load('sources/sync/storage.ts').storage.getState();
        const machine = (id, displayName, platform) => ({ id, seq: 1, createdAt: now - 90 * day, updatedAt: now, active: true, activeAt: now, metadataVersion: 1, daemonState: null, daemonStateVersion: 1, metadata: { host: displayName, displayName, platform, homeDir: '/Users/you', happyHomeDir: '/Users/you/.app', lmcHomeDir: '/Users/you/.app', happyCliVersion: '1.0.0', lmcCliVersion: '1.0.0', cliAvailability: { claude: true, codex: true, agy: true, gemini: false, openclaw: false, detectedAt: now } } });
        store.applyMachines([machine('m1', '工作站', 'darwin'), machine('m2', '构建服务器', 'linux')], true);
        const sessions = [['s1', '修复偶发失败的结算测试', 'codex', 'web-shop', 0], ['s2', '商品详情页改版', 'claude', 'web-shop', 1], ['s3', '整理接口文档', 'agy', 'web-shop', 3], ['s4', '订单导出性能优化', 'codex', 'order-service', 5], ['s5', '补充退款流程用例', 'claude', 'order-service', 8], ['s6', '本周进展汇总', 'agy', 'notes', 26]];
        store.applySessions(sessions.map(([id, title, flavor, folder, ago]) => ({ id, seq: 10, createdAt: now - (ago + 30) * HOUR, updatedAt: now - ago * HOUR, active: true, activeAt: now, presence: 'online', metadataVersion: 1, agentStateVersion: 1, agentState: { controlledByUser: false, requests: {}, completedRequests: {} }, thinking: false, thinkingAt: now, lastMessageSentAt: now - ago * HOUR, metadata: { path: `/Users/you/projects/${folder}`, host: '工作站', homeDir: '/Users/you', machineId: 'm1', version: '1.0.0', flavor, summary: { text: title, updatedAt: now - ago * HOUR }, lifecycleState: 'running' } })));
        store.applySettingsLocal({
            preferredLanguage: 'zh-Hans', sessionListViewMode: 'projects',
            pinnedProjects: [['p1', '商城前端', 'web-shop'], ['p2', '订单服务', 'order-service']].map(([id, name, folder], i) => ({ id, name, kind: 'host', machineId: 'm1', path: `/Users/you/projects/${folder}`, createdAt: now - i, updatedAt: now })),
        });
        store.applyMessages('s1', [
            { id: 'a', role: 'user', content: { type: 'text', text: '结算测试偶尔会失败，帮我找到原因并修好，连续跑 20 次都要通过。' } },
            { id: 'b', role: 'agent', content: [{ type: 'text', uuid: 'b', parentUUID: null, text: '原因找到了：倒计时用了真实时钟，机器繁忙时会晚一拍。我已改成可控时钟，并补了两条用例。\n\n- 连续 20 次运行全部通过\n- 其余 312 条测试不受影响\n\n接下来需要把分支推送到远端。' }] },
        ].map((message, i) => ({ localId: null, createdAt: now - (3 - i) * 60e3, isSidechain: false, serverSeq: i + 1, ...message })));
        store.applyMessages('s2', [
            { id: 's2-a', role: 'user', content: { type: 'text', text: '把商品详情页的规格选择区整理成紧凑双列布局，移动端自动折成单列。' } },
            { id: 's2-b', role: 'agent', content: [{ type: 'text', uuid: 's2-b', parentUUID: null, text: '已完成 `ProductSpecSelector.tsx` 布局调整，并通过桌面端与移动端视口检查：\n\n- 宽屏采用等宽双列网格，标签切换无宽度抖动\n- 窄屏自动折叠为单列并保留底部固定操作栏\n- 相关 18 条样式与交互单测全部通过' }] },
        ].map((message, i) => ({ localId: null, createdAt: now - (5 - i) * 60e3, isSidechain: false, serverSeq: i + 1, ...message })));
        store.applyLoaded();
        store.applyReady();
        for (const [id] of sessions) store.applyMessagesLoaded(id);
        return 'ok';
    };
}

export async function openApp({ width, height, scale = 1, dark = false, mobile = false, userAgent, platform }) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-shots-'));
    const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    process.once('exit', () => chrome.kill());
    const address = await new Promise((resolve) => { let text = ''; chrome.stderr.on('data', (data) => { text += data; const match = text.match(/ws:\/\/\S+/); if (match) resolve(match[0]); }); });
    const socket = new WebSocket(address);
    await new Promise((resolve) => { socket.onopen = resolve; });
    const waiting = new Map();
    const errors = [];
    let last = 0;
    socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
        if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
        const entry = waiting.get(message.id);
        if (!entry) return;
        waiting.delete(message.id);
        if (message.error) entry.reject(new Error(message.error.message)); else entry.resolve(message.result);
    };
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { waiting.set(++last, { resolve, reject }); socket.send(JSON.stringify({ id: last, method, params, sessionId })); });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const page = (method, params) => send(method, params, sessionId);
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const evaluate = async (expression) => {
        const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
    };
    const until = async (expression, ms = 8000) => {
        for (const end = Date.now() + ms; Date.now() < end; await pause(100)) if (await evaluate(expression)) return;
        throw new Error(`never happened: ${expression}`);
    };
    await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
    if (mobile) await page('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
    await page('Network.setUserAgentOverride', { userAgent: userAgent ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', platform, acceptLanguage: 'zh-CN' });
    await page('Page.enable');
    await page('Runtime.enable');
    await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${fakeBackend})()` });
    await page('Page.navigate', { url: APP });
    await until('document.querySelector("#root")?.innerText.length > 5', 60_000);
    await until('(() => { try { return __seed() === "ok"; } catch { return false; } })()');
    await pause(1200);
    const press = async (testID) => {
        const point = await evaluate(`(() => { const node = [...document.querySelectorAll('[data-testid="${testID}"]')].find((n) => n.offsetWidth); if (!node) return null; node.scrollIntoView({ block: 'nearest' }); const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        if (!point) throw new Error(`nothing to press: ${testID}`);
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await page('Input.dispatchMouseEvent', { type, ...point, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
        await pause(500);
    };
    const shoot = async (file, clip) => {
        const { data } = await page('Page.captureScreenshot', clip ? { clip: { ...clip, scale: 1 } } : {});
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
    };
    const close = async () => {
        // Chrome may be gone before it answers.
        await Promise.race([new Promise((resolve) => chrome.once('exit', resolve)), send('Browser.close').then(() => pause(3000)).catch(() => {})]);
        socket.close();
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    };
    return { page, evaluate, until, press, shoot, pause, close, errors };
}

const go = (route) => (app) => app.evaluate(`__load('expo-router/build/imperative-api.js').router.navigate('${route}'), 1`);

/** All 16:10, full-bleed crisp 2x captures with zero half-sliced crops or 8-bit banding. */
const SCENES = {
    'capability-tier': { width: 1280, height: 800, run: (app) => app.evaluate(`__load('components/lmc/YulorTierDialog.tsx').openYulorTierDialog(), 1`) },
    'new-session': { width: 1360, height: 850, run: async (app) => {
        await app.evaluate(`[...document.querySelectorAll('[role=button]')].find((node) => /Medium/.test(node.innerText) && node.offsetHeight < 40 && node.getBoundingClientRect().left > 360).click(), 1`);
    } },
    projects: { width: 1280, height: 800, run: go('/session/s2') },
    autopilot: { width: 1360, height: 850, run: go('/session/s1') },
    'marketplace-policy': { width: 1280, height: 800, run: async (app) => {
        await app.evaluate(`__load('settings/LmcSettingsDialog.tsx').openLmcSettings('marketplace'), 1`);
        await app.pause(1500);
        await app.press('marketplace-admin-mode-toggle');
        await app.press('marketplace-audience-image-gen');
    } },
    'team-usage': { width: 1360, height: 850, run: async (app) => {
        await app.evaluate(`__load('components/lmc/UsageDialog.tsx').openUsage(), 1`);
        await app.pause(1500);
        await app.press('usage-scope-team');
        await app.press('usage-period-7days');
    } },
};

async function main() {
    const args = process.argv.slice(2);
    const at = args.indexOf('--out');
    const out = at >= 0 ? path.resolve(args.splice(at, 2)[1]) : fileURLToPath(new URL('../assets/images/wiki', import.meta.url));
    fs.mkdirSync(out, { recursive: true });
    const jobs = (args.length ? args : Object.keys(SCENES)).flatMap((name) => [false, true].map((dark) => ({ name, dark })));
    const worker = async () => {
        for (let job = jobs.shift(); job; job = jobs.shift()) {
            const { name, dark } = job;
            const { width, height, run, clip, scale = 2 } = SCENES[name];
            const app = await openApp({ width, height, scale, dark });
            const rawFile = path.join(out, `${name}-${dark ? 'dark' : 'light'}.raw.png`);
            const file = path.join(out, `${name}-${dark ? 'dark' : 'light'}.webp`);
            try {
                await run(app);
                await app.pause(1500);
                // The development server's own error badge is not part of the app.
                await app.evaluate('document.activeElement?.blur(), document.querySelector("#error-overlay, #error-toast")?.remove(), 1');
                await app.page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
                await app.pause(500);
                await app.shoot(rawFile, clip);
                // True-color 24-bit RGB downsampled from crisp 2x Retina to 1600x1000 WebP (quality 92, zero 8-bit banding).
                execFileSync('python3', ['-c', 'import sys; from PIL import Image; src, dst = sys.argv[1], sys.argv[2]; im = Image.open(src).convert("RGB"); im.thumbnail((1600, 1000), Image.Resampling.LANCZOS); im.save(dst, "WEBP", quality=92, method=6)', rawFile, file]);
                fs.rmSync(rawFile, { force: true });
                console.log(`${path.basename(file)} ${Math.round(fs.statSync(file).size / 1024)} KB`);
            } catch (error) {
                fs.rmSync(rawFile, { force: true });
                await app.shoot(file.replace('.webp', '.failed.png'));
                console.error(`${path.basename(file)}: ${error.message}`);
                process.exitCode = 1;
            } finally {
                await app.close();
            }
        }
    };
    await Promise.all([worker(), worker(), worker()]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
